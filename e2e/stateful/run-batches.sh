#!/bin/bash
set -uo pipefail
cd "$(dirname "$0")/../.."

status=0
batches=("$@")
if [ "${#batches[@]}" -eq 0 ]; then
  batches=(ops commerce fixture runner muster tracking)
fi
for batch in "${batches[@]}"; do
  echo "=== Stateful batch: $batch ==="
  if bash e2e/stateful/run-batch.sh "$batch"; then
    echo "=== $batch PASS ==="
  else
    code=$?
    echo "=== $batch FAIL ($code) ==="
    status=1
  fi
done
exit "$status"
