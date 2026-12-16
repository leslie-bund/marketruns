# Maestro device flows

The 14 original flows are an initial smoke harness for launch, credentials, gates, and error rendering. They do not establish a stateful logistics or money journey.

Prerequisites: the native development build installed on a disposable booted iOS simulator, Metro running, and the local Docker-backed edge/identity services healthy with `FACE_VERIFIER=stub`. Flows never clear app or Keychain state. Authenticated error flows explicitly provision synthetic Participant sessions and overwrite the simulator's active Participant/session storage.

| Flow | Coverage |
|---|---|
| `launch-policy.yaml` | Native launch, auth pre-flight, local edge health, and consumer-policy navigation |
| `account-creation.yaml` | Real local email sign-up, credential resolution, and Runner onboarding |
| `buyer-onboarding.yaml` / `seller-onboarding.yaml` | Real Buyer/Seller account creation, role selection, profile entry, and KYC gate |
| `credential-validation.yaml` | Invalid email and short-password feedback without account creation |
| `kyc-credential-gate.yaml` / `enrollment-proof-gate.yaml` | KYC and face routes reject missing credential/proof state |
| `policy-credential-gate.yaml` | Credential-only users cannot record an authenticated policy acknowledgement |
| `buyer-fulfillment-error.yaml` | Invalid group ids fail closed, hide charges/destination, and support retry |
| `seller-packaging-error.yaml` | Invalid Product ids expose no seller packaging data and support retry |
| `runner-proposals-error.yaml` | Authenticated First/Second/Last-Mile proposal failures remain independent, expose no pickup details, and support retry |
| `runner-auth-gate.yaml` | Runner logistics stays inaccessible before verified Participant onboarding |
| `buyer-auth-gate.yaml` | Buyer fulfillment stays inaccessible before verified Participant onboarding |
| `seller-auth-gate.yaml` | Seller packaging stays inaccessible before verified Participant onboarding |

Run from `apps/mobile` with Maestro CLI on `PATH`:

```sh
MAESTRO_SYNTHETIC_AUTH=1 pnpm test:device
```

`account-creation.yaml` generates a unique synthetic `@example.com` account on every run. `scripts/provision-maestro-session.mjs` creates additional synthetic verified roles through the local stub identity service for the three authenticated error flows. Keep real identity documents, payment credentials, pre-existing simulator accounts, and live vendors out of these local flows.

## Stateful journey

`pnpm test:e2e:stateful` from the repository root runs the seeded two-Market scenarios in `e2e/stateful/` as resource-bounded batches: Ops, commerce, paid-fixture setup, Runner, Muster, and Buyer tracking. Each batch starts only its required services, preflights every required port before starting any process, and stops its services afterward. Downstream batches reuse the saved scenario ids. Run one batch with, for example, `pnpm test:e2e:stateful:batch ops`.

The scenarios drive Seller packaging, paid Buyer checkout, Runner assignment, Muster custody, and Buyer tracking with server/SQL assertions after each implemented transition. API-only fixtures and local auth workarounds are annotated and do not count as UI passes. Missing product controls, reproduced product failures, and vendor-dependent paths are reported separately. Results are written to `tmp/stateful-e2e/results-<batch>.json`. Required environment: `STATEFUL_DATABASE_URL` for an isolated `market_runs_rehearsal_*` database, `STATEFUL_DEVICE_ID` for a disposable simulator, and `STATEFUL_SYNTHETIC_DEVICE=1`.
