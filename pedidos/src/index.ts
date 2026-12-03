import express, {Request, Response} from "express";
import {randomUUID} from "node:crypto";
import {contarPrimos} from "./calculo";
import {Worker} from "node:worker_threads";
import path from "node:path"
import { llamar, aHttp } from "./inventario-grpc";

const PORT= Number(process.env.PORT?? 3000);
const INVENTARIO_URL= process.env.INVENTARIO_URL ?? "http://localhost:3001";
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS ?? 2000);
const REPORTE_N =Number(process.env.REPORTE_N?? 8_000_000)

interface Pedido {
    id: string;
    claveIdempotencia: string;
    sku: string;
    cantidad: number;
    creadoEn: string;
}

interface Reserva {
    sku: string;
    reservado: number;
    restante: number;
    reutilizada: boolean;
}

interface Trabajo {
    sku: string;
    cantidad: number;
    promesa: Promise<{ pedido: Pedido; reutilizada: boolean }>;
}

const pedidos: Pedido []=[];
const pedidosPorClave = new Map<string, Pedido>();
const trabajosEnCurso = new Map<string, Trabajo>();
const app= express();
app.use(express.json());

app.get ("/health",(_req: Request, res: Response) =>{

    res.json({status:"ok",servicio: "pedidos"});
});

app.get("/pedidos",(_req: Request, res: Response) =>{

    res.json(pedidos);

});

async function reservarPedido(clave: string, sku: string, cantidad: number) {
    const reserva = await llamar<Reserva>("Reservar", { sku, cantidad, clave_idempotencia: clave });
    const pedido: Pedido = {
        id: randomUUID(),
        claveIdempotencia: clave,
        sku,
        cantidad,
        creadoEn: new Date().toISOString(),
    };
    pedidos.push(pedido);
    pedidosPorClave.set(clave, pedido);
    return { pedido, reutilizada: reserva.reutilizada };
}

app.post("/pedidos",async(req: Request, res: Response )=>{
const {sku, cantidad}= req.body??{};
if (typeof sku !== "string" || typeof cantidad !== "number" || cantidad <=0){
     res.status(400).json ({error: " tipos de datos incorrectos o cantidad negativa"});
     return;

}
const clave = String(req.header("Idempotency-Key") ?? "").trim() || randomUUID();
const anterior = pedidosPorClave.get(clave);
if (anterior) {
    if (anterior.sku !== sku || anterior.cantidad !== cantidad) {
        res.status(409).json({ error: "CLAVE_IDEMPOTENCIA_REUTILIZADA", motivo: "la clave ya se uso con otro sku o cantidad" });
        return;
    }
    res.status(200).set("Idempotent-Replayed", "true").json(anterior);
    return;
}

let trabajo = trabajosEnCurso.get(clave);
if (trabajo && (trabajo.sku !== sku || trabajo.cantidad !== cantidad)) {
    res.status(409).json({ error: "CLAVE_IDEMPOTENCIA_REUTILIZADA", motivo: "la clave ya se uso con otro sku o cantidad" });
    return;
}
if (!trabajo) {
    trabajo = { sku, cantidad, promesa: reservarPedido(clave, sku, cantidad) };
    trabajosEnCurso.set(clave, trabajo);
}

const inicio = performance.now();

try {
  const { pedido, reutilizada } = await trabajo.promesa;
  if (reutilizada) res.set("Idempotent-Replayed", "true");
  res.status(201).json(pedido);
} catch (error) {
  const duracionMs = Math.round(performance.now() - inicio);
  const { status, cuerpo } = aHttp(error);
  console.error("[pedidos] " + cuerpo.error + ": " + cuerpo.motivo);
  res.status(status).json({ ...cuerpo, duracionMs });
} finally {
  trabajosEnCurso.delete(clave);
}
});

    function leerN(req: Request):number{
        const n = Number(req.query.n ?? REPORTE_N);
        return Number.isInteger(n) && n>0 && n<=50_000_000 ? n : REPORTE_N;
    };

app.get("/reporte/bloqueante",(req: Request, res: Response )=>{
    const n= leerN(req);
    const inicio= performance.now();
    const primos= contarPrimos(n);
    const duracionMs=Math.round(performance.now()-inicio);
    res.json({modo:"bloqueando",n, primos, duracionMs});
});

function contarPrimosenWorker(n:number): Promise<number>{

    return new Promise (( resolve,reject)=>{
            const archivo = path.join (__dirname, "worker-reporte.js");
            const w= new Worker(archivo, {workerData:{n}});
        w.once("message",(primos: number) => resolve(primos) );
        w.once("error",reject);

        });

};

app.get("/reporte/worker", async (req: Request, res: Response )=>{
 const n= leerN(req);
    const inicio= performance.now();
    const primos= await contarPrimosenWorker(n);
    const duracionMs=Math.round(performance.now()-inicio);
    res.json({modo:"worker",n, primos, duracionMs});

});

app.listen(PORT,()=>{

console.log("servivio de pedidos escuchando en el puerto: "+PORT+ " inventario: "+INVENTARIO_URL+ " timeout: "+TIMEOUT_MS+"ms");

});

