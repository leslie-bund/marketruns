# Runbook — staging provisioning, deployment, go/no-go, and rollback

> **Legacy staging architecture only.** The wizard, migration journal, OSRM fallback, paid harness, and checks below predate ADR-0039–0043. A GO result does not approve the replacement and must not authorize its cutover. The overhaul requires clean replacement provisioning with no production-data migration, domain-bundled migrations, local OSRM/no-quote behavior, the Muster BFF app, and the separate target rehearsal in [logistics-overhaul-local-rehearsal.md](logistics-overhaul-local-rehearsal.md). Do not run this legacy procedure against production to migrate old marketplace data.

Verified deployment records: [16 November 2026](2026-11-16-staging-redeployment.md) (media retention and versioned consumer-policy acceptance).

This is the followable-cold procedure for a repeatable **staging** deployment. The default rehearsal posture is real Flutterwave **test-mode** payments plus hybrid identity: Smile ID **sandbox**, an externally deployed private biometrics service, and private identity-capture R2. The wizard applies the exact current migration journal through `0034_shop_item_dictionary`, including the ADR-0033–0037 foundation, policy-audit, assignment-integrity, canonical expired-Settlement schema, durable server-issued Runner Referral Codes, admin-only biometric diagnostic metadata, and the global Shop Item dictionary. It provisions the archive/payment/notification queues and DLQs, archive and identity-capture R2, and one shared Hyperdrive configuration, then deploys in the archive-first order required by ADR-0029. The Muster operator BFF is a separate Next.js app deployed to Vercel from `apps/muster` (§9); identity and edge staging configuration includes the participant-auth and Muster seams it consumes.

**OSRM remains out of scope:** staging edge leaves `OSRM_BASE_URL` unset so checkout uses static floor-rate estimates. `stub` payment/identity mode is available only for explicitly infrastructure-only validation. It is not approval for a real paid/hybrid rehearsal.

Before applying `0031_identity_submission_integrity`, review any existing participants with multiple pending face jobs. The migration adds a partial unique index and does not automatically delete or rewrite those jobs; resolve such history deliberately before deployment.

**ADR-0033–0037 are implemented in the current code, but this runbook does not claim that the aligned build is deployed or live-verified.** Rehearse pending-first enrollment, capability/Runner admission, self-only server-issued Runner Referral Codes and write-once Seller attribution, auctions/top-ups/expiry, telemetry gates and risk alerts, Store revisions/Reserved Goods, Muster custody/measurement, and pool/manual-payable handling through `first-live-test.md` S1 and S7–S10. The legacy four-phase paid harness below does not establish those workflows. The handoff rehearsal uses evidence-gated pickup auto-confirm only; delivery always requires explicit buyer/designated-receiver confirmation, and Muster Receipt/Buyer Collection never auto-confirm.

## 1. Required human inputs

Collect these before starting. The wizard opens the relevant service dashboards and explains where each value belongs.

| Input | Required form / destination |
| --- | --- |
| Cloudflare access | Wrangler login with permission to manage Workers, Queues, R2, Hyperdrive, secrets, and deployments in the staging account |
| Public Worker routes | Five **distinct**, non-local HTTPS Worker origins, with no URL paths: edge, archive, identity, payments, notifications, plus a separate reachable `OPS_DASHBOARD_URL` and a distinct `MUSTER_PUBLIC_URL` origin for the Vercel Muster app. Use `https://ops.marketruns.org` once its Cloudflare Custom Domain is active; until then use `https://market-runs-ops-staging.leslie-bund.workers.dev` so admin magic links remain reachable. Edge is also `OPS_BASE_URL`; the dashboard origin is embedded in admin magic links. |
| Launch market | Exact market name. `Balogun` and `Computer Village` have built-in geography; any other name also needs center latitude, center longitude, and a positive integer radius in meters. |
| Neon | **Staging** pooled Postgres connection string. Used directly for migrations/CLI and by Hyperdrive at runtime. Never use the production database. |
| Ops and document auth | `OPS_AUTH_SECRET` (at least 32 characters) and `ID_DOCUMENT_HMAC_SECRET` |
| Shared service auth | Independent random values for `ARCHIVE_INTERNAL_TOKEN`, `NOTIFICATION_INTERNAL_TOKEN`, `PAYMENTS_INTERNAL_TOKEN`, `IDENTITY_SESSION_SECRET`, `IDENTITY_INTERNAL_TOKEN`, `CUSTODY_CHALLENGE_SECRET`, `MUSTER_INTERNAL_TOKEN`, `RECOMMERCE_INTERNAL_TOKEN`, and `PARTICIPANT_AUTH_SECRET`; identity `PARTICIPANT_AUTH_EMAIL_WEBHOOK_TOKEN` reuses `NOTIFICATION_INTERNAL_TOKEN` |
| Muster Vercel app | A logged-in Vercel CLI/project and public HTTPS `MUSTER_PUBLIC_URL` for `apps/muster`. Production env vars: `IDENTITY_URL=$IDENTITY_PUBLIC_URL`, `EDGE_API_URL=$EDGE_PUBLIC_URL` (edge origin only, no path), `MUSTER_PUBLIC_URL`, and `MUSTER_EDGE_SHARED_SECRET` **exactly matching** edge `MUSTER_INTERNAL_TOKEN`. Participant credential + magic-link auth is enabled; Google/Apple OAuth credentials remain unset until available. |
| Identity encryption | `IDENTITY_ENCRYPTION_KEY`, base64 encoding exactly 32 random bytes |
| Smile ID sandbox | `SMILEID_PARTNER_ID` and `SMILEID_API_KEY` from the sandbox environment; the wizard fixes `SMILEID_ENV=sandbox` and `SMILE_ID_ENV_MODE=sandbox`, then derives `SMILEID_CALLBACK_URL=$EDGE_PUBLIC_URL/callbacks/smileid`. The explicit fixture mode binds Smile ID's recognized Clearwater identity at the provider token only, so arbitrary test names/emails do not cause an unknown-test-identity rejection. Rehearsals still use synthetic document numbers and test contact details, never real BVN/NIN data |
| Published privacy notice | Real, publicly reachable, non-local HTTPS `SMILEID_PRIVACY_NOTICE_URL`; no `example.com`, placeholder, or unpublished draft. Complete legal/owner review before collection. |
| External private biometrics | Non-local HTTPS `BIOMETRICS_SERVICE_URL`; real ArcFace and MiniFASNet model artifacts; `BIOMETRICS_SERVICE_TOKEN` of at least 32 characters. The service is a prerequisite, not something this wizard deploys. |
| Flutterwave | `FLUTTERWAVE_SECRET_KEY` must be `FLWSECK_TEST-…` for paid staging; `FLUTTERWAVE_WEBHOOK_SECRET_HASH`; mobile also needs a `FLWPUBK_TEST-…` public key. Fund the NGN **test payout balance** for every settlement leg plus fees; test collections do not settle into that balance. |
| Resend | `RESEND_API_KEY` and a verified `RESEND_FROM_EMAIL` sender |
| Mobile/EAS | Staging `EXPO_PUBLIC_EDGE_URL`, `EXPO_PUBLIC_FLW_PUBLIC_KEY`, and `GOOGLE_MAPS_API_KEY`; use an Android-restricted staging Maps key |
| First ops admin | Email and a temporary password of at least 12 characters. A password change is required at first login. |

The wizard keeps rerunnable state in `infra/.staging/.dev.vars`. That basename is gitignored at any depth, and the wizard creates the file with mode `0600`. It contains secrets: do not commit, upload, print, or share it. Public staging values and resource IDs are written to the five `infra/wrangler.*.toml` files **only after confirmation**. Skipping that gate preserves all existing placeholders and stops before secret/deployment stages.

## 2. Provision with the wizard

From the repository root:

```bash
bash infra/staging-setup.sh
```

Do not pipe the wizard's input or run it unattended. Its 16 stages are:

1. Preflight and Wrangler authentication.
2. Launch market/geofence, five distinct public Worker routes, the dedicated ops dashboard origin, and the Muster app origin.
3. `stub` infrastructure-only or `flutterwave` paid-test posture. Paid mode selects `FACE_VERIFIER=hybrid`; stub selects payment and identity stubs.
4. Smile ID sandbox callback/privacy configuration, hybrid public values and secrets, biometrics health, and explicit model/token/HTTPS confirmation.
5. Neon and Hyperdrive.
6. Queues/DLQs, archive R2, and—only for hybrid—the private identity-capture R2 bucket.
7. Confirmed public staging TOML updates, including participant-auth/Muster URLs.
8. Edge/identity auth secrets, including the three hybrid identity secrets when selected; edge also receives `CUSTODY_CHALLENGE_SECRET`, `MUSTER_INTERNAL_TOKEN`, and `RECOMMERCE_INTERNAL_TOKEN`; identity receives `PARTICIPANT_AUTH_SECRET`.
9. Archive/notifications/payments shared service auth; identity receives `PARTICIPANT_AUTH_EMAIL_WEBHOOK_TOKEN` from the notifications token.
10. Flutterwave and Resend secrets.
11. The exact current migration journal through `0034` and launch-market seed.
12. One-time first ops admin bootstrap.
13. Paid mobile/EAS and webhook configuration.
14. Archive-first Worker deployment; external biometrics must already be running.
15. Muster Vercel app deployment guidance and reachability check (manual Vercel CLI step).
16. Strict executable go/no-go and reconciliation.

Existing resources are reused by name/id. Secret entry is hidden. Secret values are piped to `wrangler secret put`; they are never written to tracked TOML. On a re-run, Enter keeps an existing state-file value. To rotate a value, paste a replacement rather than accepting the current one.

### Resource names

| Resource | Staging name |
| --- | --- |
| Archive queue / DLQ | `archive-snapshots-staging` / `archive-snapshots-dlq-staging` |
| Payment queue / DLQ | `payment-dispatch-staging` / `payment-dispatch-dlq-staging` |
| Notification queue / DLQ | `notification-events-staging` / `notification-events-dlq-staging` |
| Marketplace evidence R2 | `market-runs-archive-staging` |
| Identity captures R2 / binding | `market-runs-identity-captures-staging` / `IDENTITY_CAPTURES` on identity only |
| Hyperdrive / binding | `market-runs-staging` / `HYPERDRIVE` on all five Workers |

Never attach a public bucket domain or public read route to identity captures. The bucket stores pending and enrolled normalized selfies under opaque identity-owned keys.

## 3. Public URL and variable matrix

The generator validates these values before changing TOML and checks them again during go/no-go. All five Worker origins plus the dedicated ops dashboard and Muster app origins must be distinct, non-local HTTPS origins without paths or credentials. No staging `example.com` or `set-with-wrangler` placeholder may remain.

| Value | Destination / required relationship |
| --- | --- |
| `EDGE_PUBLIC_URL` | edge `OPS_BASE_URL`; notifications `EDGE_URL`; hybrid identity `EDGE_URL`; base of the Smile ID callback and native participant-auth callback |
| `ARCHIVE_PUBLIC_URL` | edge `OPS_ARCHIVE_URL` |
| `IDENTITY_PUBLIC_URL` | edge `IDENTITY_URL`; Muster `IDENTITY_URL` |
| `PAYMENTS_PUBLIC_URL` | edge `PAYMENTS_URL` |
| `NOTIFICATIONS_PUBLIC_URL` | edge `NOTIFICATIONS_URL`; base of `PARTICIPANT_AUTH_EMAIL_WEBHOOK_URL` |
| `MUSTER_PUBLIC_URL` | Muster app origin; identity `PARTICIPANT_AUTH_BASE_URL` and `PARTICIPANT_AUTH_TRUSTED_ORIGINS`; Muster `MUSTER_PUBLIC_URL`; used to build magic-link, invitation, and callback URLs |
| `PARTICIPANT_AUTH_ENABLED` | identity; `true` in staging |
| `PARTICIPANT_AUTH_EMAIL_WEBHOOK_URL` | identity; exactly `$NOTIFICATIONS_PUBLIC_URL/internal/participant-auth/email` |
| `PARTICIPANT_AUTH_NATIVE_CALLBACK_BASE_URL` | identity; exactly `$EDGE_PUBLIC_URL/participant-auth/native/callback` |
| `PARTICIPANT_AUTH_NATIVE_REDIRECT_URIS` | identity; `marketruns://auth/callback` |
| `SMILEID_CALLBACK_URL` | identity; exactly `$EDGE_PUBLIC_URL/callbacks/smileid` |
| `SMILEID_PRIVACY_NOTICE_URL` | identity; real public HTTPS notice, paths allowed, no local/example host |
| `BIOMETRICS_SERVICE_URL` | identity; non-local HTTPS **origin only**, no path, credentials, query, or fragment |
| `SMILEID_ENV` | identity; exactly `sandbox` in hybrid staging |
| `SMILE_ID_ENV_MODE` | identity; exactly `sandbox` in hybrid staging; provider-token-only Clearwater fixture, forbidden in production |
| `BIOMETRICS_LOG_SCORES` | identity and external biometrics; exactly `true` for staging threshold diagnostics, forbidden in production |
| `BIOMETRICS_DIAGNOSTICS` | identity and external biometrics; exactly `true` for admin-only staging Biometric Diagnostic Sessions, forbidden in production |
| `BIOMETRICS_ENV` | external biometrics; exactly `staging` on Render; permits numeric score logging only with the explicit switch above |
| `IDENTITY_ENV` | identity; exactly `staging` |
| `FACE_VERIFIER` | identity; `hybrid` for a real rehearsal, `stub` only for infrastructure-only mode |
| `PAYMENTS_REQUIRED` | edge; `true` with Flutterwave paid staging, `false` only with infrastructure stub |
| `PAYMENT_DISPATCHER` | payments; `flutterwave` or infrastructure-only `stub` |

Identity uses its `EDGE_URL` for KYC reconciliation back into edge. Smile ID calls the **edge** callback; edge proxies the raw body and signature headers to identity, which remains responsible for callback authentication. Muster calls the edge origin for `/operator/logistics/*` with `MUSTER_EDGE_SHARED_SECRET` (matching edge `MUSTER_INTERNAL_TOKEN`) and never exposes that credential to the browser. Staging enables participant email/password and magic-link auth; `PARTICIPANT_AUTH_GOOGLE_CLIENT_ID/SECRET` and `PARTICIPANT_AUTH_APPLE_CLIENT_ID/SECRET` stay unset until the OAuth credentials are available.

## 4. Secret and token matrix

The wizard applies this matrix with `--env staging`. Shared values must match exactly on each listed Worker; no secret value appears in the runbook or tracked config.

| Worker/service | Secrets or tokens |
| --- | --- |
| edge | `OPS_AUTH_SECRET`, `ID_DOCUMENT_HMAC_SECRET`, `ARCHIVE_INTERNAL_TOKEN`, `NOTIFICATION_INTERNAL_TOKEN`, `PAYMENTS_INTERNAL_TOKEN`, `IDENTITY_SESSION_SECRET`, `IDENTITY_INTERNAL_TOKEN`, `RESEND_API_KEY`, `CUSTODY_CHALLENGE_SECRET`, `MUSTER_INTERNAL_TOKEN`, `RECOMMERCE_INTERNAL_TOKEN` |
| archive | `ARCHIVE_INTERNAL_TOKEN` |
| identity | `IDENTITY_ENCRYPTION_KEY`, `IDENTITY_SESSION_SECRET`, `IDENTITY_INTERNAL_TOKEN`, `PARTICIPANT_AUTH_SECRET`, `PARTICIPANT_AUTH_EMAIL_WEBHOOK_TOKEN`; hybrid adds `SMILEID_PARTNER_ID`, `SMILEID_API_KEY`, `BIOMETRICS_SERVICE_TOKEN` |
| payments | `PAYMENTS_INTERNAL_TOKEN`, `FLUTTERWAVE_SECRET_KEY`, `FLUTTERWAVE_WEBHOOK_SECRET_HASH` |
| notifications | `NOTIFICATION_INTERNAL_TOKEN`, `RESEND_API_KEY` |
| Muster (Vercel) | `MUSTER_EDGE_SHARED_SECRET` **exactly the same value** as edge `MUSTER_INTERNAL_TOKEN`; configured in Vercel production env, never as a Worker secret or `NEXT_PUBLIC_*` variable |
| external biometrics service | `BIOMETRICS_INTERNAL_TOKEN` must be **exactly the same value** as identity `BIOMETRICS_SERVICE_TOKEN` |

Identity's `PARTICIPANT_AUTH_EMAIL_WEBHOOK_TOKEN` must equal notifications' (and edge's) `NOTIFICATION_INTERNAL_TOKEN`; identity calls `POST $NOTIFICATIONS_PUBLIC_URL/internal/participant-auth/email` with `Authorization: Bearer <token>`.

`RESEND_FROM_EMAIL` is public Worker configuration on edge and notifications, not a secret. Edge uses it only for existing-admin magic links; notifications uses it for participant delivery. `OPS_TOKEN` and `ALLOW_HEADER_AUTH=true` are local-development mechanisms and must not be enabled in staging. The biometrics token never belongs on edge, payments, notifications, or the mobile app.

For a manual repair, use the matching config and let Wrangler prompt without echoing the value:

```bash
npx wrangler secret put OPS_AUTH_SECRET --config infra/wrangler.edge.toml --env staging
npx wrangler secret list --config infra/wrangler.identity.toml --env staging --format json
```

`secret list` verifies names only. It cannot prove that shared values match or that a vendor credential is correct. Do not paste secret values into shell history, issue descriptions, logs, or command output.

## 5. Hybrid identity prerequisites

### 5.1 External biometrics and models

Deploy `apps/biometrics` separately before identity. The wizard deliberately does **not** build, deploy, expose, or provision this service or its models.

Required service posture:

- `FACE_MODEL_PATH` points to a readable ArcFace `w600k_r50.onnx` artifact (112×112 RGB input, 512-value embedding).
- `LIVENESS_MODEL_PATH` points to a readable MiniFASNet ONNX artifact (80×80 BGR, three-class output with class 1 = live). It is required for `/v1/face/analyze` and routine local login/recovery, not enrollment-only `/embed`.
- Model artifacts are appropriately licensed and mounted as read-only runtime assets; they are not included in this repository.
- `LIVENESS_THRESHOLD` is deliberately selected and benchmarked before launch; the engineering default is not an accuracy claim.
- `BIOMETRICS_INTERNAL_TOKEN` exactly matches identity `BIOMETRICS_SERVICE_TOKEN` and has at least 32 characters.
- Identity can reach the non-local HTTPS origin. Do not add a mobile route, admin route, identification endpoint, or persistent capture store to this service.

`GET /healthz` is intentionally unauthenticated, loads every configured ONNX model, and returns `200` with the service and model version only after loading succeeds; loading failure returns `503`. Identity preflights this route to activate and warm the service before inference. `POST /v1/face/embed` and `/v1/face/analyze` require bearer auth. The wizard and strict checker require healthy service/model-version output; the checker also confirms an invalid bearer token receives `401`.

### 5.2 Smile ID sandbox, privacy, and captures

1. In the Smile ID portal, select **sandbox** and configure the callback/webhook URL as `$EDGE_PUBLIC_URL/callbacks/smileid`. Portal labels can vary; do not register a local or identity-only callback.
2. Publish the legally/owner-approved privacy notice at `SMILEID_PRIVACY_NOTICE_URL`. Complete every owner/legal placeholder in the source notice before publication, approve biometric consent and retention language, and record the accepted notice version in the enrollment flow.
3. Keep `SMILEID_ENV=sandbox` and `SMILE_ID_ENV_MODE=sandbox`; never point a staging rehearsal at Smile ID production. The latter binds the recognized Clearwater fixture only inside the provider token and discards the returned fixture legal name. Do not use real identity/contact inputs under fixture mode.
4. Provision/reuse `market-runs-identity-captures-staging` and bind it as `IDENTITY_CAPTURES` only on identity. Keep it private with no public domain, signed-URL read path, Ops read path, or mobile read path.
5. Confirm the external biometrics service has real ArcFace/MiniFASNet models, a matching token, and reachable HTTPS. The wizard requires this explicit confirmation in addition to its HTTP health check.
6. For one-attempt biometric diagnostics, apply migration `0032` before enabling `BIOMETRICS_DIAGNOSTICS`. In Ops **Administration → Biometric diagnostics**, copy the participant ID from **Participants**, enter it manually, record the consent attestation, and start the session before the next sign-in/recovery attempt. Source/model-input images expire after ten minutes; numeric/status metadata expires after seven days. Cleanup never deletes the original retained enrollment object (ADR-0038).

Hybrid staging requires `SMILEID_PARTNER_ID`, `SMILEID_API_KEY`, `BIOMETRICS_SERVICE_TOKEN`, all public hybrid variables, Hyperdrive, and the capture binding. Missing configuration is a no-go, not permission to fall back silently to stub.

## 6. Database migrations and launch market

The wizard runs the equivalent of:

```bash
(
  cd infra/drizzle
  DATABASE_URL="$DATABASE_URL" npx drizzle-kit migrate
)
```

This connects directly to Neon; Hyperdrive is not the migration path. Migration is idempotent. The checker requires the local journal to run consecutively from `0000` through `0034_shop_item_dictionary`, computes every migration file's SHA-256, and requires exactly one matching `created_at` and hash in `drizzle.__drizzle_migrations` for every entry. It also requires the earlier refund/archive/media/policy tables and the ADR foundation tables for capabilities, Rider Associations/applications, pools and Pool Settlement Accounts, Store revisions, Reserved Goods, Trip Auctions, Muster custody/measurement/evidence, calibrated scales, and Platform Delivery Payables. It checks the additive `0027` policy-audit columns, `0028` assignment integrity, and the `0029` Settlement-mode constraint that permits `expired`. For `0030`, it requires `runner_referral_codes`, its `code`/`runner_id`/`issued_at` columns, primary-key and code-format constraints, and unique indexes on both `code` and `runner_id`. A database that stops before the complete current journal, has a different local journal tip, a hash mismatch, or any required schema gap is NO-GO; this is not a migration-count check.

Migration `0030` preserves every existing `seller_referral_attributions` row and does not backfill codes for historical attributions. Do not manufacture codes or rewrite those rows to make a rehearsal pass. New referral attribution must use a code actually issued to the named Runner; historical attribution preservation is not evidence that the new flow works.

Market seed uses the real ops CLI:

```bash
DATABASE_URL="$DATABASE_URL" \
OPS_AUTH_SECRET="$OPS_AUTH_SECRET" \
OPS_BASE_URL="$EDGE_PUBLIC_URL" \
npx pnpm@9.15.4 --filter @market-runs/edge ops:seed-markets -- \
  "$LAUNCH_MARKET" --latitude "$LAT" --longitude "$LNG" --radius-meters "$RADIUS"
```

For `Balogun` or `Computer Village`, omit all three geofence flags to use the built-in geography. For any custom market, supply all three. Re-running repairs registry geography without replacing runtime MarketDO configuration.

For Computer Village, also seed its five global Shop Item dictionary entries for Seller quick search. This is idempotent and creates no Store or Market vocabulary link by itself:

```bash
DATABASE_URL="$DATABASE_URL" node infra/seed-computer-village.mjs
```

The entries are USB-C Fast Charger, Power Bank (20000mAh), Bluetooth Earphones, Screen Protector, and Memory Card (128GB). A Seller must link each entry to a Store before Buyers can select it in Computer Village.

After the first administrator exists, operators can instead onboard additional markets in the dedicated ops app: choose **Onboard market**, click the map or drag the marker to set the center, and set the radius with the numeric field or slider. Latitude/longitude inputs are the keyboard and tile-outage fallback. This calls the same audited `POST /ops/api/markets` route, applies the 08:00–18:00 registry hours plus existing launch rate/settlement defaults, and starts exchange and muster points empty. The Leaflet map loads public OpenStreetMap tiles and must retain the visible OpenStreetMap attribution; tile access requires external network connectivity. Use a simulated/intercepted response for UI tests so rehearsal testing does not create unintended registry entries.

The market CLI above is launch-market bootstrap only, not Runner-supply seeding. After signing in to the deployed Ops app, use **Runner pools → Rider Associations** to create or edit a contracted association, **Internal Applications** to review a submitted evidence-bearing application, and **Pools** to manage an approved active pool and its members. An admin selects the pool and uses **Pool Settlement Account → Resolve account**, verifies the provider-returned account name, then chooses **Save account**. These controls use the deployed edge's authenticated, audited routes through the same-origin Ops proxy. Association/application/pool writes require an operator or admin; account resolve/save requires admin and a reachable, correctly authenticated payments worker. Do not insert these records directly into Neon. Completing these controls is operational evidence, not a replacement for the staging schema, paid-flow, or end-to-end go/no-go checks below.

## 7. First ops admin

Run only when no operator exists; bootstrap closes permanently after the first user is created:

```bash
DATABASE_URL="$DATABASE_URL" \
OPS_AUTH_SECRET="$OPS_AUTH_SECRET" \
OPS_BASE_URL="$EDGE_PUBLIC_URL" \
OPS_REQUIRE_PASSWORD_CHANGE=true \
npx pnpm@9.15.4 --filter @market-runs/edge ops:bootstrap-admin -- \
  --email "$OPS_ADMIN_EMAIL" --password "$OPS_ADMIN_PASSWORD"
```

Use a temporary password of at least 12 characters and enter it through the wizard's hidden prompt rather than placing it in shell history. After deployment, open the dedicated ops app at `https://ops.marketruns.org` (or `https://market-runs-ops-staging.leslie-bund.workers.dev`), sign in, and complete the required password change. The embedded edge fallback no longer exists. Existing admins can instead choose **Email me a sign-in link**: edge sends a ten-minute single-use link through Resend only for an existing admin address, with no self-registration or non-admin delivery. The current staging administrator is `founder@marketruns.org`; its password and Resend key are held only in staging secrets. If an existing admin has no `account` credential row (for example after an interrupted bootstrap), repair only that admin's credential and revoke their sessions with `ops:repair-admin-credential` using the same environment variables and `--email` plus `--password` or the preferred `OPS_ADMIN_PASSWORD` environment variable (so the package runner does not echo the secret); the command refuses non-admin users and records an append-only `ops_audit` entry. The go/no-go also requires at least one database user with role `admin` and verifies that anonymous `/ops/api/overview` access is rejected.

## 8. Paid staging and mobile/EAS configuration

For `PAYMENT_DISPATCHER=flutterwave`, the public TOML update sets:

- edge `PAYMENTS_REQUIRED="true"`;
- payments `PAYMENT_DISPATCHER="flutterwave"`;
- identity `FACE_VERIFIER="hybrid"`, `SMILEID_ENV="sandbox"`, `SMILE_ID_ENV_MODE="sandbox"`, and all required hybrid URLs;
- edge `OPS_BASE_URL` and identity `EDGE_URL` to the edge origin.

The operator must also:

1. In Flutterwave **test mode**, set Settings → Webhooks → transfer webhook URL to `$EDGE_PUBLIC_URL/webhooks/transfers`, using exactly `FLUTTERWAVE_WEBHOOK_SECRET_HASH` as the secret hash.
2. In Flutterwave **test mode**, open Balance → Fund balance and fund the NGN payout balance for all expected transfer legs plus fees. Test collections are mocked and do not settle into the available payout balance. If a leg fails for insufficient funds, fund that balance and replay only the existing failed leg from Ops after fixing the cause; replay retries that same failed Flutterwave transfer id rather than creating a replacement. Never create a replacement settlement or buyer charge.
3. Configure these as EAS project environment variables for the **Preview** environment, which is the environment selected by the `staging` build profile:

   | EAS name | Value |
   | --- | --- |
   | `EXPO_PUBLIC_EDGE_URL` | `$EDGE_PUBLIC_URL` |
   | `EXPO_PUBLIC_FLW_PUBLIC_KEY` | Captured `FLWPUBK_TEST-…` key |
   | `GOOGLE_MAPS_API_KEY` | Captured Android-restricted staging Maps key |

4. Rebuild the staging binary after changing EAS values; existing binaries do not acquire new build-time configuration. Optional Runner background GPS/geofence, heartbeat, and battery telemetry requires a native development or production build and separately granted background permission; Expo Go/web is not evidence that background tasks work. Denial must leave foreground Presence usable while the app is open. Fresh in-Market GPS, heartbeat, and a battery reading of at least 50% gate new work, while stale/missing signals and mid-Run crossings alert without automatic reassignment or Settlement changes. Telemetry is best-effort, consent-gated, and never a reachability or delivery guarantee.
5. For internal iOS distribution, connect an Apple Developer team with `cd apps/mobile && npx eas-cli device:create`, register each tester device, then run `npx eas-cli build --profile staging --platform ios`. Only devices in the ad-hoc provisioning profile can install the resulting IPA.
6. Use only Flutterwave test cards and test bank accounts. Never set `FLUTTERWAVE_TEST_MODE` in staging; that accelerator is local-development-only.

For the repeatable real-session paid/hybrid rehearsal, first copy the inherited, approved aligned sandbox image to `tmp/staging-paid-rehearsal/aligned-crop.png`. Then run each phase from the repository root, preserving `tmp/staging-paid-rehearsal/state.json` between invocations:

```bash
node infra/staging-paid-rehearsal.mjs --fresh --phase=setup
node infra/staging-paid-rehearsal.mjs --phase=trade
node infra/staging-paid-rehearsal.mjs --phase=handoffs
node infra/staging-paid-rehearsal.mjs --phase=settle
```

A fresh run enrolls buyer, seller, and runner with the official sandbox fixture. Set `STAGING_EXISTING_BUYER` only when deliberately reusing an already enrolled buyer. The harness uses real Bearer sessions and a real Flutterwave **TEST** charge, requires `RECONCILE_PROVIDER_SINCE`, and stores sessions only in the ignored mode-`0600` state file. It does not replay failed payment legs automatically. Its four phases do not rehearse buyer-judged auctions/top-ups/expiry, internal/gig admission, Runner Referral Codes or Seller attribution, Reserved Goods or 120-hour revisions, Muster custody/measurement, manual payables, or the Gig Muster switch. Run those separately using `first-live-test.md` S1 and S7–S10 and record each as not tested until its own expected server and Ops evidence is observed.

### Self-only Runner Referral Code and Seller attribution rehearsal

Use synthetic staging Participants only after migration `0030` and the aligned edge/mobile builds are deployed. This is the operator procedure, not a claim that it has already passed on staging:

1. Complete `first-live-test.md` S1 steps 1–7 so the referring Participant is verified and has an admitted, unsuspended Internal Runner capability with approved active pool membership in the Seller's Market. In Ops **Participants**, copy that Runner's Participant id. Do not use a Gig Runner or a Participant whose Internal admission is still pending.
2. On the Runner's own signed-in phone, open **Account → Manage capabilities → Runner Referral Code → View code**. Leave and reopen **Manage capabilities**, then choose **View code** again. Both responses must show the same server-issued `MR-` plus 20-character code. Use **Copy code** or **Share code**; Ops does not issue or retrieve the code for the Runner.
3. On the Seller's own signed-in phone, open **Account → Manage capabilities**, select **Seller**, and enter the code plus a deliberately wrong **Referring Runner id**. Choose **Save referral** (or **Open Seller** for a new Seller): the server must return `invalid-referral` and store no attribution. Correct the id to the code owner's Participant id and save again. Both fields are required together; leaving both empty keeps referral attribution optional.
4. In Ops **Participants**, open the Seller and verify **Seller referral** shows the Seller id, referring Internal Runner id, code, and attribution time. Repeating exactly the same save is idempotent; a different valid attribution is `referral-already-attributed` and cannot replace the stored row.
5. Keep access-control negatives distinct from this happy path. Another Participant cannot issue/read the Runner's code (`403 forbidden`); self-referral is `409 self-referral`; unissued or wrong-owner pairs are `400 invalid-referral`; and Gig, suspended, or pool-ineligible Runners fail eligibility. Local implementation tests cover these rules. Mark a deployed negative check passed only if it was actually exercised with separate synthetic authenticated Participants—never share sessions or impersonate through Ops.
6. Record the code-issuance, invalid-referrer, valid-attribution, idempotent-replay, and Ops-read results separately. No referral may create a reward, Settlement leg, Seller-eligibility change, or Seller-data access. If the aligned build or migration is absent, mark the workflow not tested rather than inserting Neon rows or manufacturing a code.

`stub` mode sets `PAYMENTS_REQUIRED="false"`, uses the payment and identity stubs, removes hybrid-only public identity variables, and moves no money. `bash infra/staging-check.sh --allow-stub` returns only an **infrastructure-only** result, even when its checks pass; it never approves a paid/hybrid rehearsal.

## 9. Deployment order

Complete external biometrics deployment and its health/model/token confirmation first. After resources, bindings, migrations, secrets, provider callbacks, and privacy publication are ready, deploy Workers in this order:

```bash
npx wrangler deploy --config infra/wrangler.archive.toml --env staging
npx wrangler deploy --config infra/wrangler.notifications.toml --env staging
npx wrangler deploy --config infra/wrangler.identity.toml --env staging
npx wrangler deploy --config infra/wrangler.payments.toml --env staging
npx wrangler deploy --config infra/wrangler.edge.toml --env staging
```

The archive deploys its canonical payment producer **before** edge. During a mixed-version rollout, temporary dual emission is idempotent. Reversing this order can create a payment-emission gap (ADR-0029). Notifications deploys before identity so the participant-auth email webhook is live before identity starts delivering magic links or invitations. Do not remove or rewrite queue messages as part of deployment. Identity deploys after its external biometrics dependency is available; edge deploys last so the public callback/proxy plane lands after its owning Workers.

Edge uses two cron triggers: the every-minute trigger includes finance work at each 15-minute boundary, and the hourly trigger handles retention. This preserves the documented cadence while fitting the Cloudflare Workers Free limit of five total triggers across the account.

**Referral deployment boundary:** apply and verify migration `0030_runner_referral_codes` before deploying edge code that issues or validates Runner Referral Codes. The migration is additive, so the previous edge can continue serving while it lands; deploying referral-capable edge against a pre-`0030` database is not a supported mixed-version state. If edge must be rolled back, leave the additive table, constraints, and indexes in place. Never use rollback to delete historical attributions or codes, and never treat migration success as live referral-flow verification.

Build and deploy the dedicated dashboard after edge:

```bash
npx pnpm@9.15.4 --filter @market-runs/ops build
npx wrangler deploy --config apps/ops/wrangler.toml --env staging
```

`apps/ops/wrangler.toml` declares `ops.marketruns.org` with `custom_domain = true` and retains the `workers.dev` preview. When `marketruns.org` is an active Cloudflare zone in the same account, deployment creates its DNS record and certificate automatically; no manual CNAME is needed. Otherwise add the domain as a Cloudflare zone, change the registrar's nameservers to those assigned by Cloudflare, wait for the zone to become active, then redeploy. The dashboard Worker must be deployed after edge so magic-link verification and API proxying use the new auth contract.

### Muster operator BFF (Vercel)

Muster is a separate Next.js application deployed from `apps/muster` to Vercel; it is not a Cloudflare Worker. The staging project is `market-runs-muster-staging`. Its Vercel root directory is `apps/muster`, with source files outside that root enabled for the pnpm workspace and `packages/proto`. The root `.vercelignore` allowlists only workspace metadata, `apps/muster`, `apps/site`, and `packages/proto`, then excludes generated files, dependencies, local state, and credentials. Keep the framework preset `Next.js` and ensure the production URL is reachable for identity magic links and invitations.

After sourcing the staging state (never echo or paste secret values into tracked files or shell output), configure the Vercel production environment and deploy from the repository root:

```bash
set -a
source infra/.staging/.dev.vars
set +a
vercel project update market-runs-muster-staging --framework nextjs --root-directory apps/muster --source-files-outside-root-directory --install-command "pnpm install --frozen-lockfile"
printf '%s' "$IDENTITY_PUBLIC_URL" | vercel env add IDENTITY_URL production --sensitive --force --project market-runs-muster-staging
printf '%s' "$EDGE_PUBLIC_URL" | vercel env add EDGE_API_URL production --sensitive --force --project market-runs-muster-staging
printf '%s' "$MUSTER_PUBLIC_URL" | vercel env add MUSTER_PUBLIC_URL production --sensitive --force --project market-runs-muster-staging
printf '%s' "$MUSTER_INTERNAL_TOKEN" | vercel env add MUSTER_EDGE_SHARED_SECRET production --sensitive --force --project market-runs-muster-staging
vercel deploy --prod --yes --project market-runs-muster-staging --archive=tgz
```

`EDGE_API_URL` is the edge **origin only**; the BFF appends `/operator/logistics/...` itself. `MUSTER_EDGE_SHARED_SECRET` must be exactly the same value as edge `MUSTER_INTERNAL_TOKEN`. Verify:

```bash
curl -fsS "$MUSTER_PUBLIC_URL/healthz"
curl -fsS "$MUSTER_PUBLIC_URL/api/session"
curl -fsS "$MUSTER_PUBLIC_URL/participant-auth/get-session"
```

Expected: Muster health JSON `{"ok":true,"service":"market-runs-muster"}`, `{"session":null}`, and `null`. Staging participant auth currently supports email/password and magic-link sign-in; Google/Apple OAuth credentials remain unset until available, and their absence must not block deployment or go/no-go.

Muster operators do not type raw Point IDs. An Ops admin creates the Organization owner invitation in **Logistics → Operators & invitations** and may select an optional **Initial Muster Point**; the edge binds that Point to the new Organization after identity provisions it. After the owner accepts the invitation, Muster calls the organization-scoped edge route and offers only the Points mapped to the signed-in Organization. If no Point is mapped, Muster shows an Ops configuration notice instead of a Point-ID field. Additional Points are mapped later in **Logistics → Configuration**; the edge still rejects every Point-scoped command whose Point is not mapped to the caller's Organization.

## 10. Executable go/no-go

Run from the repository root after deployment and ops login/password-change verification:

```bash
bash infra/staging-check.sh
```

Useful variants:

```bash
bash infra/staging-check.sh --skip-live   # config/resources only; not rehearsal approval
bash infra/staging-check.sh --allow-stub # infrastructure-only; never paid/hybrid approval
```

The default strict gate checks:

- required state is present; paid mode uses Flutterwave **test** secret/public keys, `PAYMENTS_REQUIRED=true`, hybrid identity, and Smile ID sandbox;
- all five public Worker origins, the dedicated ops dashboard origin, and the Muster app origin are distinct; callback, privacy, biometrics, identity reconciliation, participant-auth/Muster wiring, and other public values have the required HTTPS relationships;
- staging TOML has no `example.com` or `set-with-wrangler` placeholders, has the expected public values (including identity participant-auth/Muster URLs) and Hyperdrive/capture bindings, and has no deployed header-auth fallback; the generator leaves the top-level identity cleanup cron untouched;
- Cloudflare authentication and all six queues/DLQs, archive R2, hybrid capture R2, and Hyperdrive exist;
- every required secret **name** exists on each staging Worker, including all three hybrid identity secrets, Resend on edge, edge `CUSTODY_CHALLENGE_SECRET`/`MUSTER_INTERNAL_TOKEN`/`RECOMMERCE_INTERNAL_TOKEN`, and identity `PARTICIPANT_AUTH_SECRET`/`PARTICIPANT_AUTH_EMAIL_WEBHOOK_TOKEN`;
- every migration from `0000` through `0034` matches its journal timestamp and exact SQL hash, all required legacy and ADR-foundation tables/columns/constraints exist, `runner_referral_codes` has its required columns, format/primary-key constraints, and code/Runner unique indexes, `biometric_diagnostic_sessions` exists with its finite-retention columns, `shop_item_dictionary` and Shop Item dictionary links exist, the launch market is seeded, and an ops admin exists; an incomplete or divergent journal is NO-GO;
- all five HTTPS health routes succeed, payments reports the selected dispatcher, identity participant auth is enabled (`/participant-auth/get-session` returns `200`, not disabled `503`), notifications' participant-auth email webhook rejects anonymous requests with `401` and accepts the shared `NOTIFICATION_INTERNAL_TOKEN` to reach validation (`400` for an empty body), Muster `/healthz`, `/api/session`, and `/participant-auth/get-session` respond, the dedicated ops dashboard loads, the retired edge login returns `404`, and anonymous ops API access is rejected;
- edge→identity profile reads reject an anonymous synthetic participant id with `401`, and polling a fixed nonexistent synthetic job UUID returns `404`; these read-only negative checks use no real participant/job id, credential, or request body;
- archive internal reads reject anonymous/invalid credentials with `401`, and the valid shared credential reaches routing;
- payments rejects anonymous/invalid bank-directory credentials; paid mode also loads `/payments/banks` through edge, proving the edge→payments service-auth path and provider directory call;
- hybrid Smile ID callbacks through edge reject both missing and invalid signatures with exactly `401`; the privacy URL is reachable; biometrics reports its model version and rejects an invalid bearer token;
- `infra/reconcile.mjs --json --market="$LAUNCH_MARKET"` has no `FAIL` or `WARN`; paid mode also rejects a skipped vendor check.

The checker loads secrets only from the ignored staging state file and never prints them. It does not create, modify, deploy, migrate, or delete anything. **Any failure means NO-GO. Do not start a paid/hybrid human test until the unmodified strict command, without either flag, exits 0 and prints `GO`.** Infrastructure checks passing alone do not replace the session consent, test-data, photo-handoff, and stop-condition requirements in `first-live-test.md`.

### Honest limits of these checks

- Health and `secret list` do not prove shared secret values match, vendor credentials are valid for every operation, or a real enrollment can complete.
- Biometrics `/healthz` and `modelVersion` do not execute inference, benchmark accuracy/liveness, validate threshold choice, or prove `BIOMETRICS_INTERNAL_TOKEN` equals identity `BIOMETRICS_SERVICE_TOKEN`. The operator confirmation and a real sandbox enrollment remain necessary.
- Missing/invalid Smile ID callback tests prove rejection only. They do not prove a valid sandbox callback, job result, consent receipt, capture retention/deletion, or login/recovery succeeds. Synthetic profile/job-poll checks prove only those anonymous/unknown-id negative paths; they do not read a real profile/job or prove that an authorized poll succeeds.
- The paid bank-directory check proves the edge→payments authenticated path and that provider directory request; it does not prove charge confirmation, transfer webhooks, payout completion, refunds, or settlement execution.
- The Muster checks prove the public Vercel app and its participant-auth BFF proxy respond over HTTPS; they do not prove an authenticated operator action succeeds or that Vercel's `MUSTER_EDGE_SHARED_SECRET` matches edge `MUSTER_INTERNAL_TOKEN`. An authenticated operator call through Muster is still required to verify that shared-secret path. Likewise, `secret list` verifies names only, so identity's `PARTICIPANT_AUTH_EMAIL_WEBHOOK_TOKEN` equality with notifications' `NOTIFICATION_INTERNAL_TOKEN` and actual Resend delivery of a magic link or invitation require a deliberate end-to-end auth check. Google/Apple OAuth remain intentionally unconfigured in staging until their credentials exist.
- R2 existence/binding checks do not replace verifying private access and retention behavior with real sandbox artifacts.
- `--skip-live` omits every deployed HTTP assertion and therefore cannot approve a live rehearsal. `--allow-stub` is always infrastructure-only, even if real credentials also happen to be present.

## 11. Reconciliation and recovery

The strict checker runs reconciliation automatically. To inspect it separately with the same staging state:

```bash
set -a
source infra/.staging/.dev.vars
set +a
DATABASE_URL="$DATABASE_URL" FLUTTERWAVE_SECRET_KEY="$FLUTTERWAVE_SECRET_KEY" \
  node infra/reconcile.mjs --market="$LAUNCH_MARKET"
```

Any `FAIL` is a stop condition. The unexplained `WARN` budget is zero. Explain and resolve stale holds, pending dispatches, `refund-manual`, and `refund-review` before proceeding; never hide them by narrowing the market scope.

For an archived settlement with missing payment execution after queues drain, use Ops → Settlements → **Re-drive payments**. This re-enqueues canonical requests with unchanged idempotency keys; it does not assert provider completion. Use per-leg replay only after fixing the recipient/provider cause. Do not create a replacement settlement or issue an ad-hoc transfer. An unpaid Platform Delivery Payable intentionally has no provider request; only Ops → Payments → **Record manual resolution** with write-once external reference and evidence resolves it. Follow `first-live-test.md` incidents I3–I3d for holds, re-drive, ambiguous refunds, and manual refunds.

## 12. Rollback

Rollback is a controlled traffic/code action, not permission to delete evidence.

1. **Stop paid/hybrid tests immediately.** Do not start new checkouts or enrollments. Record affected participant/job ids and affected run, settlement, hold, dispatch, and refund ids.
2. **Roll back edge first** to its previous Wrangler deployment. Keeping the new archive alongside previous edge is safe: temporary dual emission is idempotent under ADR-0029.

   ```bash
   npx wrangler rollback --config infra/wrangler.edge.toml --env staging
   ```

3. **Roll back Muster independently on Vercel** if its BFF is the faulty surface; use Vercel's deployment rollback/promote-previous action or redeploy the last known-good build from `apps/muster`. If `MUSTER_INTERNAL_TOKEN` or identity's participant-auth configuration changed, re-align the Vercel `MUSTER_EDGE_SHARED_SECRET` and identity/Muster public URLs before retrying. Do not delete participant-auth or Organization tables as part of an app rollback.
4. If required, roll back notifications, payments, identity, then archive, in that order, checking health and queue drain between steps. Do not roll archive back while leaving an edge version that depends on the newer archive contract. Keep the external biometrics service compatible with whichever identity version remains active.
5. **Do not automatically reverse database migrations.** Migrations through `0034` are part of the current schema; use a reviewed forward migration for any schema correction. In particular, retain additive `runner_referral_codes` across an edge rollback and preserve historical referral attributions. Never drop Neon tables, queues/DLQs, or R2 evidence/captures to “clean up” an incident.
6. To disable paid checkout without a code rollback, set staging edge `PAYMENTS_REQUIRED="false"` and payments `PAYMENT_DISPATCHER="stub"` through the confirmed public TOML workflow, redeploy payments then edge, and mark paid scenarios not tested. To disable hybrid identity as well, select `FACE_VERIFIER="stub"` through that infrastructure-only workflow and redeploy identity; this removes hybrid-only public vars but is not a data-deletion procedure. Existing holds/refunds and retained captures still require reconciliation and honest completion.
7. Re-run `bash infra/staging-check.sh --allow-stub` for infrastructure recovery, run reconciliation, and keep strict paid/hybrid go/no-go blocked until Flutterwave test configuration, hybrid identity, and all money checks pass again.

If a deployment fails midway, keep the already-deployed archive, do not deploy an older edge over it as a first reflex, and use the failure output plus this rollback order to restore a compatible set. Record every action in the incident/session log.
