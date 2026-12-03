import path from "node:path";
import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";

const GRPC_PORT = Number(process.env.GRPC_PORT ?? 50051);

const definicion = protoLoader.loadSync(path.join(__dirname, "../proto/inventario.proto"), {
  keepCase: true,
  defaults: true,
});
const paquete = grpc.loadPackageDefinition(definicion) as any;

interface SolicitudStock {
  sku: string;
}

interface Stock {
  sku: string;
  disponible: number;
}

interface SolicitudReserva {
  sku: string;
  cantidad: number;
  clave_idempotencia: string;
}

interface Reserva {
  sku: string;
  reservado: number;
  restante: number;
  reutilizada: boolean;
}

interface ReservaGuardada {
  sku: string;
  cantidad: number;
  respuesta: Reserva;
}

const esperar = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function iniciarGrpc(stock: Map<string, number>, retardoMs: number) {
  const reservas = new Map<string, ReservaGuardada>();

  async function consultarStock(
    call: grpc.ServerUnaryCall<SolicitudStock, Stock>,
    callback: grpc.sendUnaryData<Stock>,
  ) {
    if (retardoMs > 0) await esperar(retardoMs);
    const sku = call.request.sku;
    const disponible = stock.get(sku);
    if (disponible === undefined) {
      callback({ code: grpc.status.NOT_FOUND, details: "sku no encontrado " + sku });
      return;
    }
    callback(null, { sku, disponible });
  }

  async function reservar(
    call: grpc.ServerUnaryCall<SolicitudReserva, Reserva>,
    callback: grpc.sendUnaryData<Reserva>,
  ) {
    if (retardoMs > 0) await esperar(retardoMs);
    const { sku, cantidad } = call.request;
    const clave = (call.request.clave_idempotencia ?? "").trim();
    if (!Number.isInteger(cantidad) || cantidad <= 0) {
      callback({ code: grpc.status.INVALID_ARGUMENT, details: "la cantidad debe ser un entero mayor que 0" });
      return;
    }
    if (clave) {
      const anterior = reservas.get(clave);
      if (anterior) {
        if (anterior.sku !== sku || anterior.cantidad !== cantidad) {
          callback({
            code: grpc.status.INVALID_ARGUMENT,
            details: "la clave de idempotencia ya se uso con otra solicitud",
          });
          return;
        }
        callback(null, { ...anterior.respuesta, reutilizada: true });
        return;
      }
    }
    const disponible = stock.get(sku);
    if (disponible === undefined) {
      callback({ code: grpc.status.NOT_FOUND, details: "sku no encontrado " + sku });
      return;
    }
    if (disponible < cantidad) {
      callback({ code: grpc.status.FAILED_PRECONDITION, details: "stock insuficiente, disponible: " + disponible });
      return;
    }
    const respuesta: Reserva = {
      sku,
      reservado: cantidad,
      restante: disponible - cantidad,
      reutilizada: false,
    };
    stock.set(sku, respuesta.restante);
    if (clave) reservas.set(clave, { sku, cantidad, respuesta });
    console.log("reservadas " + cantidad + " de " + sku + "; quedan " + respuesta.restante);
    callback(null, respuesta);
  }

  const servidor = new grpc.Server();
  servidor.addService(paquete.inventario.Inventario.service, {
    ConsultarStock: consultarStock,
    Reservar: reservar,
  });
  servidor.bindAsync(`0.0.0.0:${GRPC_PORT}`, grpc.ServerCredentials.createInsecure(), (err) => {
    if (err) throw err;
    console.log("gRPC de inventario escuchando en el puerto: " + GRPC_PORT);
  });
}
