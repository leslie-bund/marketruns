#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."

ACTION="${1:-}"
BATCH="${2:-${STATEFUL_BATCH:-}}"
ROOT="$PWD"
RUN_DIR="tmp/stateful-e2e"
PID_FILE="$RUN_DIR/services-${BATCH}.pid"
mkdir -p "$RUN_DIR/logs"

if [ -z "${STATEFUL_DATABASE_URL:-}" ]; then
  DB=$(cat tmp/ui-e2e-database-name)
  export STATEFUL_DATABASE_URL="postgres://postgres:postgres@localhost:54322/$DB"
fi

ports_for_batch() {
  case "$BATCH" in
    ops) printf '%s\n' 8787 8789 8790 7100 ;;
    commerce) printf '%s\n' 8787 8789 8790 8081 5050 ;;
    fixture) printf '%s\n' 8787 8789 8790 5050 ;;
    runner) printf '%s\n' 8787 8789 8081 5050 ;;
    muster) printf '%s\n' 8787 8789 8796 ;;
    tracking) printf '%s\n' 8787 8789 8081 ;;
    all) printf '%s\n' 5050 7100 8081 8787 8789 8790 8796 ;;
    *) echo "Unknown stateful batch: $BATCH" >&2; exit 2 ;;
  esac
}

ensure_free() {
  local port="$1"
  local pids
  pids=$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)
  if [ -n "$pids" ]; then
    echo "Port $port is occupied by PID(s) $(printf '%s' "$pids" | paste -sd, -); stop them before the $BATCH batch." >&2
    exit 1
  fi
}

wait_http() {
  local url="$1"
  for _ in {1..90}; do
    if curl -sf "$url" >/dev/null; then return 0; fi
    sleep 1
  done
  echo "Service did not become ready: $url" >&2
  return 1
}

record() {
  printf '%s:%s:%s\n' "$1" "$2" "$3" >> "$PID_FILE"
}

start_edge() {
  nohup npx wrangler dev --config infra/wrangler.edge.toml --port 8787 \
    --var DATABASE_URL:"$STATEFUL_DATABASE_URL" \
    --var OSRM_BASE_URL:http://127.0.0.1:5050 \
    --var PAYMENTS_URL:http://127.0.0.1:8790 \
    --var ALLOW_HEADER_AUTH:true \
    --var OPS_LEGACY_DEV:true \
    --var OPS_LOCAL_DEV:true \
    --var OPS_AUTH_SECRET:market-runs-local-ops-auth-secret-32chars \
    --var OPS_BASE_URL:http://localhost:8787 \
    --var PAYMENTS_REQUIRED:off \
    --var PAYMENTS_INTERNAL_TOKEN:market-runs-dev-payments-internal \
    --var NOTIFICATION_INTERNAL_TOKEN:market-runs-dev-notification-internal \
    --var MUSTER_INTERNAL_TOKEN:"${STATEFUL_MUSTER_BEARER:-market-runs-dev-muster-internal-32chars}" \
    --var CUSTODY_CHALLENGE_SECRET:market-runs-dev-custody-secret-32chars \
    > "$RUN_DIR/logs/edge-$BATCH.log" 2>&1 &
  record edge "$!" 8787
  wait_http http://localhost:8787/healthz
}

start_identity() {
  nohup npx wrangler dev --config infra/wrangler.identity.toml --port 8789 \
    --var DATABASE_URL:"$STATEFUL_DATABASE_URL" \
    --var PARTICIPANT_AUTH_ENABLED:true \
    --var PARTICIPANT_AUTH_BASE_URL:http://localhost:8789 \
    --var PARTICIPANT_AUTH_SECRET:market-runs-local-participant-auth-secret-32chars \
    --var PARTICIPANT_AUTH_TRUSTED_ORIGINS:http://localhost:8796 \
    --var FACE_VERIFIER:stub \
    > "$RUN_DIR/logs/identity-$BATCH.log" 2>&1 &
  record identity "$!" 8789
  wait_http http://localhost:8789/healthz
}

start_payments() {
  nohup npx wrangler dev --config infra/wrangler.payments.toml --port 8790 \
    --var DATABASE_URL:"$STATEFUL_DATABASE_URL" \
    --var ALLOW_HEADER_AUTH:true \
    --var PAYMENTS_INTERNAL_TOKEN:market-runs-dev-payments-internal \
    --var PAYMENT_DISPATCHER:stub \
    > "$RUN_DIR/logs/payments-$BATCH.log" 2>&1 &
  record payments "$!" 8790
  wait_http http://localhost:8790/healthz
}

start_metro() {
  nohup env EXPO_PUBLIC_FLW_PUBLIC_KEY=FLWPUBK_TEST-stateful-synthetic \
    pnpm --filter @market-runs/mobile exec expo start --host localhost \
    > "$RUN_DIR/logs/metro-$BATCH.log" 2>&1 &
  record metro "$!" 8081
  wait_http http://localhost:8081/status
}

stop_services() {
  [ -f "$PID_FILE" ] || return 0
  while IFS=: read -r _ pid _; do
    kill -TERM "$pid" 2>/dev/null || true
  done < "$PID_FILE"
  sleep 2
  while IFS=: read -r _ _ port; do
    pids=$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)
    if [ -n "$pids" ]; then
      kill -TERM $pids 2>/dev/null || true
    fi
  done < "$PID_FILE"
  sleep 2
  while IFS=: read -r _ _ port; do
    pids=$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)
    if [ -n "$pids" ]; then
      kill -KILL $pids 2>/dev/null || true
    fi
  done < "$PID_FILE"
  rm -f "$PID_FILE"
}

case "$ACTION" in
  stop)
    stop_services
    ;;
  start)
    [ -n "$BATCH" ] || { echo "Batch is required" >&2; exit 2; }
    [ ! -f "$PID_FILE" ] || { echo "Batch services already recorded at $PID_FILE" >&2; exit 1; }
    while IFS= read -r port; do ensure_free "$port"; done < <(ports_for_batch)
    if ! docker ps --format '{{.Names}}' | grep -qx market-runs-postgres; then
      ensure_free 54322
      docker start market-runs-postgres >/dev/null
    fi
    : > "$PID_FILE"
    trap stop_services EXIT
    start_edge
    start_identity
    case "$BATCH" in ops|commerce|fixture|all) start_payments ;; esac
    case "$BATCH" in commerce|runner|tracking|all) start_metro ;; esac
    trap - EXIT
    echo "Stateful $BATCH services ready"
    ;;
  *) echo "Usage: bash e2e/stateful/services.sh <start|stop> <batch>" >&2; exit 2 ;;
esac
