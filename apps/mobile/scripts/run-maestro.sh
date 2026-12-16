#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

if command -v maestro >/dev/null 2>&1; then
  MAESTRO=maestro
elif [ -x "$HOME/.maestro/bin/maestro" ]; then
  MAESTRO="$HOME/.maestro/bin/maestro"
else
  echo "Maestro CLI is required: https://docs.maestro.dev/getting-started/installing-maestro" >&2
  exit 1
fi

DEVICE_ID="${1:-$(xcrun simctl list devices booted --json | node -e 'let input=""; process.stdin.on("data", (chunk) => input += chunk); process.stdin.on("end", () => { const devices = Object.values(JSON.parse(input).devices).flat().filter((device) => device.state === "Booted"); if (devices.length !== 1) { console.error("Expected exactly one booted simulator"); process.exit(1); } process.stdout.write(devices[0].udid); });')}"
export MAESTRO_CLI_NO_ANALYTICS=1
export MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED=true

curl --fail --silent http://localhost:8787/healthz >/dev/null
curl --fail --silent http://localhost:8789/healthz >/dev/null
curl --fail --silent http://localhost:8081/status >/dev/null

run_flow() {
  "$MAESTRO" test --udid "$DEVICE_ID" --test-output-dir "../../tmp/maestro-results/$1" ".maestro/$1.yaml"
}

run_flow launch-policy

open_and_run() {
  xcrun simctl terminate "$DEVICE_ID" ng.marketruns.app >/dev/null 2>&1 || true
  xcrun simctl openurl "$DEVICE_ID" "$1"
  run_flow "$2"
}

open_and_run "marketruns://signin?mode=sign-up&onboarding=1" credential-validation
open_and_run "marketruns://signin?mode=sign-up&onboarding=1" account-creation
open_and_run "marketruns://signin?mode=sign-up&onboarding=1" buyer-onboarding
open_and_run "marketruns://signin?mode=sign-up&onboarding=1" seller-onboarding
open_and_run "marketruns://onboarding/kyc?role=buyer" kyc-credential-gate
open_and_run "marketruns://onboarding/face?role=buyer" enrollment-proof-gate
open_and_run "marketruns://consumer-policy" policy-credential-gate
open_and_run "marketruns://runner/trips" runner-auth-gate
open_and_run "marketruns://buyer/fulfillment" buyer-auth-gate
open_and_run "marketruns://seller/packaging" seller-auth-gate

provision_and_run() {
  if [ "${MAESTRO_SYNTHETIC_AUTH:-}" != "1" ]; then
    echo "Authenticated error flows require MAESTRO_SYNTHETIC_AUTH=1 and a disposable simulator." >&2
    exit 2
  fi
  node scripts/provision-maestro-session.mjs "$1" "$DEVICE_ID"
  open_and_run "$2" "$3"
}

provision_and_run buyer "marketruns://buyer/fulfillment?groupId=e2e-missing-group" buyer-fulfillment-error
provision_and_run seller "marketruns://seller/packaging?productId=e2e-missing-product" seller-packaging-error
provision_and_run runner "marketruns://runner/trips" runner-proposals-error
