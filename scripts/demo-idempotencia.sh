#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

API=http://localhost:3000
INVENTARIO=http://localhost:3001

esperar_servicio() {
  local url=$1
  for _ in $(seq 1 40); do
    if curl -fsS -m 1 "$url" >/dev/null 2>&1; then return 0; fi
    sleep 0.5
  done
  echo "no respondio $url"
  exit 1
}

reiniciar() {
  if ! docker compose restart >/dev/null 2>&1; then
    echo "no se pudo reiniciar docker compose"
    exit 1
  fi
  esperar_servicio "$API/health"
  esperar_servicio "$INVENTARIO/health"
  sleep 1
}

stock() {
  curl -s "$INVENTARIO/stock/MOUSE-USB"
  echo
}

pedidos() {
  curl -s "$API/pedidos" | jq -c 'map({id, claveIdempotencia, sku, cantidad})'
  echo
}

pedir() {
  local clave=${1:-}
  local cabeceras
  cabeceras=$(mktemp)
  local args=(-s -m 10 -D "$cabeceras" -w '\nHTTP %{http_code} en %{time_total}s\n'
    -X POST "$API/pedidos"
    -H 'Content-Type: application/json'
    -d '{"sku":"MOUSE-USB","cantidad":5}')
  if [ -n "$clave" ]; then args+=(-H "Idempotency-Key: $clave"); fi
  curl "${args[@]}"
  grep -i '^Idempotent-Replayed' "$cabeceras" || true
  rm -f "$cabeceras"
}

perder_peticion() {
  local clave=${1:-}
  local respuesta
  respuesta=$(mktemp)
  if [ -n "$clave" ]; then
    pedir "$clave" > "$respuesta" 2>&1 &
  else
    pedir > "$respuesta" 2>&1 &
  fi
  local pid=$!
  sleep 0.4
  docker compose pause inventario >/dev/null
  wait "$pid"
  cat "$respuesta"
  rm -f "$respuesta"
  docker compose unpause inventario >/dev/null
  sleep 2.5
}

escenario_a() {
  echo "== Escenario A: reintento sin clave =="
  reiniciar
  echo "stock inicial:"
  stock
  echo "pedido en vuelo, inventario se pausa durante el procesamiento:"
  perder_peticion
  echo "stock despues del 504:"
  stock
  echo "pedidos registrados despues del 504:"
  pedidos
  echo "reintento identico sin Idempotency-Key:"
  pedir
  echo "stock despues del reintento:"
  stock
  echo "pedidos registrados despues del reintento:"
  pedidos
}

escenario_b() {
  echo "== Escenario B: reintento con la misma clave =="
  reiniciar
  echo "stock inicial:"
  stock
  echo "pedido con Idempotency-Key: demo-clase-001, inventario se pausa:"
  perder_peticion demo-clase-001
  echo "stock despues del 504:"
  stock
  echo "pedidos registrados despues del 504:"
  pedidos
  echo "reintento con la misma clave:"
  pedir demo-clase-001
  echo "stock despues del reintento:"
  stock
  echo "pedidos registrados despues del reintento:"
  pedidos
  echo "segundo reintento con la misma clave:"
  pedir demo-clase-001
  echo "stock despues del segundo reintento:"
  stock
  echo "pedidos registrados despues del segundo reintento:"
  pedidos
}

escenario_c() {
  echo "== Escenario C: la misma clave con otro cuerpo =="
  curl -s -m 10 -w '\nHTTP %{http_code} en %{time_total}s\n' \
    -X POST "$API/pedidos" \
    -H 'Content-Type: application/json' \
    -H 'Idempotency-Key: demo-clase-001' \
    -d '{"sku":"MOUSE-USB","cantidad":7}'
}

escenario_d() {
  echo "== Escenario D: cinco solicitudes simultaneas con la misma clave =="
  reiniciar
  echo "stock inicial:"
  stock
  seq 1 5 | xargs -P5 -I{} curl -s -m 10 \
    -X POST "$API/pedidos" \
    -H 'Content-Type: application/json' \
    -H 'Idempotency-Key: simultanea-001' \
    -d '{"sku":"MOUSE-USB","cantidad":3}' | jq -r '.id' | sort | uniq -c
  echo "stock final:"
  stock
  echo "pedidos registrados:"
  pedidos
}

case "${1:-todo}" in
  a) escenario_a ;;
  b) escenario_b ;;
  c) escenario_c ;;
  d) escenario_d ;;
  todo)
    escenario_a
    escenario_b
    echo
    escenario_c
    echo
    escenario_d
    ;;
  *)
    echo "uso: $0 [a|b|c|d|todo]"
    exit 1
    ;;
esac
