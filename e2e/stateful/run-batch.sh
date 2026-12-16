#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."

BATCH="${1:?Usage: bash e2e/stateful/run-batch.sh <ops|commerce|fixture|runner|muster|tracking>}"
export STATEFUL_BATCH="$BATCH"
if [ -z "${STATEFUL_DATABASE_URL:-}" ]; then
  DB=$(cat tmp/ui-e2e-database-name)
  export STATEFUL_DATABASE_URL="postgres://postgres:postgres@localhost:54322/$DB"
fi
if [ -z "${STATEFUL_DEVICE_ID:-}" ] && [ -f tmp/ui-e2e-device-id ]; then
  STATEFUL_DEVICE_ID=$(cat tmp/ui-e2e-device-id)
  export STATEFUL_DEVICE_ID
fi
: "${STATEFUL_DEVICE_ID:?STATEFUL_DEVICE_ID is required for a disposable simulator}"
: "${STATEFUL_SYNTHETIC_DEVICE:?Set STATEFUL_SYNTHETIC_DEVICE=1 for the disposable simulator}"

if [ "$BATCH" = "muster" ] && [ -z "${STATEFUL_MUSTER_BEARER:-}" ]; then
  STATEFUL_MUSTER_BEARER=$(node -e "process.stdout.write(JSON.parse(require('fs').readFileSync('tmp/stateful-e2e/scenario.json','utf8')).buyer.session.token)")
  export STATEFUL_MUSTER_BEARER
fi

bash e2e/stateful/services.sh start "$BATCH"
cleanup() { bash e2e/stateful/services.sh stop "$BATCH"; }
trap cleanup EXIT

pnpm exec playwright test --config playwright.stateful.config.ts
