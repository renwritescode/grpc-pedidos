# Pedidos e Inventario por gRPC

Pedidos expone HTTP en el puerto 3000 y reserva stock llamando por gRPC a Inventario, que escucha en el 50051 y mantiene el stock en memoria. La reserva descuenta existencias antes de responder; por eso una respuesta perdida no revierte el descuento.

## Ejecución

```bash
docker compose up --build -d
```

Prueba base:

```bash
curl -X POST http://localhost:3000/pedidos \
  -H 'Content-Type: application/json' \
  -d '{"sku":"MOUSE-USB","cantidad":5}'
```

`MOUSE-USB` inicia con 40 unidades y `MONITOR-24` con 0.

Para detener los servicios:

```bash
docker compose down
```

## Idempotencia

`POST /pedidos` acepta la cabecera `Idempotency-Key`. La misma clave con el mismo `sku` y la misma `cantidad` devuelve el pedido original sin volver a descontar stock. Si la clave se reutiliza con otro cuerpo, responde 409.

La clave viaja en el campo `clave_idempotencia` de `SolicitudReserva`. Inventario guarda el resultado por clave y responde `reutilizada = true` cuando la solicitud ya se había aplicado. Pedidos conserva además el pedido por clave y comparte la misma promesa entre solicitudes simultáneas.

Sin cabecera, Pedidos genera una clave nueva para cada intento; un reintento sin clave vuelve a reservar.

## Demostración del fallo

```bash
./scripts/demo-idempotencia.sh a   # reintento sin clave
./scripts/demo-idempotencia.sh b   # reintento con la misma clave
./scripts/demo-idempotencia.sh d   # cinco solicitudes simultáneas
```

Cada escenario reinicia los contenedores, envía un pedido, pausa Inventario 400 ms después para que la petición quede en vuelo, espera el 504 y reanuda el contenedor. El escenario `c` comprueba el rechazo de una clave reutilizada con otro cuerpo y requiere haber ejecutado `b` antes.
