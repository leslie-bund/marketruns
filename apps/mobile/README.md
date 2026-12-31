# Market Runs Mobile

Expo React Native single-client app for the Buyer, Seller, and Runner roles. It talks to the real edge worker over the public wire (`src/api/client.ts` → `POST /command` + scoped GETs); there is no fixture backend.

## Quickstart

```bash
# from the repo root — installs all workspaces, including this app
npx pnpm@9.15.4 install

# start the backend (Postgres + migrations + edge :8787 + archive :8788 + demo seed)
npx pnpm@9.15.4 dev:all

# point the app at the backend
cp .env.example .env          # default: http://localhost:8787 (simulator)

cd apps/mobile
npx expo start                # then press i (simulator) or scan the QR in Expo Go
```

`EXPO_PUBLIC_EDGE_URL` is baked into the bundle at startup — **restart Metro after changing `.env`**. The three connection scenarios (simulator / same-Wi-Fi phone / tunnel) are documented in `.env.example`.

## Demoing to friends (two tunnels)

Phones outside your Wi-Fi need a tunnel on **both** sides:

1. Backend: `npx pnpm@9.15.4 dev:all -- --tunnel` — prints a `https://….trycloudflare.com` URL and a guarded ops-console link. Put that URL in `.env` as `EXPO_PUBLIC_EDGE_URL`.
2. App: `npx expo start --tunnel` — needs `@expo/ngrok` (first run offers to install it, or `npx pnpm@9.15.4 add -D @expo/ngrok --filter @market-runs/mobile`). Friends scan the QR with Expo Go.

## Using the app

- **Onboarding (KYC, ADR-0004/0028):** tap "Get started", pick a role, then enter a display name, BVN/NIN, identity-document names, and email. A native Smile ID consent and guided capture produces a sealed `CapturedJob`; the app forwards its SDK headers, encrypted package, nonce/tag, and byte-identical images through Identity without rebuilding the provider request. After signed KYC succeeds, the app registers a device key whose secret lives in expo-secure-store. Smile ID sandbox rehearsals use only the provider's documented synthetic identities and matching test document numbers, never arbitrary real BVN/NIN data. Expo Go cannot run native enrollment.
- **Sign-in:** once onboarded, the launch screen shows a "Welcome back" card whenever there's no live session — sign in with face (`/auth/face/verify`) or with this device's key (`/auth/device-key/authenticate`). The returned session token rides every request as `Authorization: Bearer` alongside the participant headers; a 401 session-expired/session-invalid clears it and the card returns. Lost the device? "Request a device reset" files an ops-reviewed reset (`/auth/device-reset`).
- **Buyer checkout payment (ADR-0025):** set `EXPO_PUBLIC_FLW_PUBLIC_KEY` in `.env` (see `.env.example`) and checkout collects payment first — card / bank transfer / USSD via Flutterwave Standard in a webview — then the edge confirms the charge server-side before the run is created. An authenticated CartDO quote covers goods + the current routed/floor-rate delivery without settlement margins; its id and expiry are reused at checkout to prevent repricing divergence. Cart-scoped payment references and confirmation state survive remounts, ambiguous results recover by server confirmation, and a shortfall collects only a top-up whose hold is included in settlement/refund processing. Unset key = unpaid dev checkout, matching the edge's `PAYMENTS_REQUIRED=off` default.
- **Seller payout account (ADR-0025):** seller join ends with an optional payout-account step — pick a bank, verify the account number, confirm the returned name, save. Seller home shows the masked account with a change path; selling is never blocked without one.
- **Capabilities:** one verified Participant can independently activate Buyer, direct Seller, or Gig Runner access. Seller ↔ Runner switching requires an admitted Internal Runner and approved pool; selecting a capability adopts the newly issued session. Seller referral attribution is optional and write-once. Runner transport selection establishes whether Mobility Verification is required, with current status and revalidation deadline shown without turning vehicle status into an identity badge. Required evidence and revalidation use fresh camera photos and the self-only submission routes; every submission remains pending Ops review.
- **Roles:** Buyers post selection-only Intents and check out paid single-Market Carts into a Delivery Group. Sellers respond with fresh Products and use seller-scoped First-Mile pickup challenges. Runners receive timed First/Second/Last-Mile Trip offers and complete evidence-gated custody; there is no buyer Runner auction. Before onboarding, Explore uses demo identities for scoped reads only; its transport guard rejects transactional writes.
- **Replacement logistics:** checkout offers local Sortation collection, nearest Consolidation collection, or home delivery without exposing internal route mechanics. Buyers see only their own Delivery Group status and charges. Runners see their authorized route, whole-trip payable, stops, and manifests. Sortation/Consolidation receipts and Final Handoff use fresh QR/short-code plus photo evidence; measurement and replanning never reprice a paid Cart.
- **Store governance:** initial Seller Store creation requires an address, GPS pin, and at least one active Shop Item. Sellers add/deactivate items, submit profile revisions with a fresh 120-hour review window, and submit camera-only Reserved Goods clearance/revalidation evidence. The current profile remains active during review.
- **Markets and presence:** role selection goes through the registry-backed Markets screen, which shows live seller counts and opening hours. Authenticated sellers attach their owned market-scoped `storeId` to discovery and sockets; foreground heartbeats refresh presence every 30 seconds. `infra/dev-all.sh` seeds demo stores so the Balogun vocabulary isn't empty on a fresh backend.
- **Notifications:** the signed-in launch screen links to the durable notification centre with an unread badge. Socket opens, reconnects, and app foreground returns refresh the durable list; no Expo Push service is used.
- **Ops dashboard:** run the dedicated Ops app on `http://localhost:7100`; Muster operators use the separate Next.js Muster app.
- **Scripted rehearsal (explicit dev route):** set `EXPO_PUBLIC_DEMO_MODE=true` only for an isolated dev backend, restart Metro in a development build, then open `/demo` (`exp://<metro-host>/demo`). The route drives a full buyer → seller → checkout → runner flow. Without both `__DEV__` and the flag it performs no writes; simulated GPS, fabricated evidence references, and biometric stub buttons use the same gate.

Camera access is requested only where a capture happens (onboarding face, governance evidence, runner handoff evidence). The app never requests photo-library access. Buyer delivery locations are Plus Codes or a Muster Point. Runner Presence requires explicit GPS/heartbeat/battery consent and a fresh battery reading of at least 50% for new work. Optional background location/geofencing requires native background permission and a development/production build; denial leaves foreground mode functional. Telemetry is best-effort, server expiry handles missed signals, and geofence exit detection is never guaranteed. Mid-Run battery/Presence loss alerts the Runner and Ops without automatic reassignment or Settlement changes.

## Staging and production packaging

The app uses `ng.marketruns.app` as its iOS bundle identifier and Android package. `app.config.js` merges `app.json`, keeps iOS on Apple Maps, and injects the Android Google Maps key from `GOOGLE_MAPS_API_KEY`.

Configure `EXPO_PUBLIC_EDGE_URL` and `GOOGLE_MAPS_API_KEY` as EAS project environment variables for the target build environment. Neither value is stored in `app.json`, `eas.json`, or `.env.example`. Staging and production configuration fails fast when either value is missing, so a staged binary cannot silently use the local development backend or an empty maps key. Local Metro and Expo Go do not require either variable.

```bash
# Internal Android APK / iOS staging build
npx eas-cli build --profile staging --platform android
npx eas-cli build --profile staging --platform ios

# Store production build
npx eas-cli build --profile production --platform all
```

For the existing local internal-artifact workflow, do not start a remote EAS build. The build script sources the staging environment once and keeps it active through both Expo prebuild and the Gradle JavaScript bundle. It refuses to copy an APK containing localhost or missing the required staging Edge URL.

```bash
bash scripts/build-staging-apk.sh
# Optional: use a different ignored environment file
bash scripts/build-staging-apk.sh /path/to/staging.env
```

The optional environment file must define `EXPO_PUBLIC_EDGE_URL`, `EXPO_PUBLIC_FLW_PUBLIC_KEY`, and `GOOGLE_MAPS_API_KEY`. The default is `infra/.staging/.dev.vars`.

The current generated Android project uses its debug key for this internal artifact; it is not an upload/production-signed build. Use a separately secured release keystore before changing that posture.

Before the first remote build, link the app to an EAS project and configure Android/iOS signing credentials when prompted. These steps require the project owner's Expo, Google Play, and Apple Developer accounts.

## Checks and device validation

```bash
npx --yes pnpm@9.15.4 --filter @market-runs/mobile typecheck
npx --yes pnpm@9.15.4 --filter @market-runs/mobile test
```

The lightweight tests cover runner queue partitioning, claim-safe selection, ownership gates, native auth, and logistics contracts. The 14 original Maestro flows in `.maestro/` are an initial smoke harness for native launch, local-edge health, consumer-policy navigation, account creation, credential validation, KYC/proof/policy gates, invalid logistics ids, and logistics authorization/error states; they are not a stateful fulfillment suite. With the native build, Metro, and local Docker-backed services running with `FACE_VERIFIER=stub`, execute `MAESTRO_SYNTHETIC_AUTH=1 pnpm test:device` on a disposable simulator. The explicit opt-in provisions synthetic verified role sessions for the authenticated error flows and overwrites that simulator's active Participant/session storage; use a device whose existing app state is disposable. The flows do not clear the iOS Keychain.

Physical-device and live-vendor validation still needs to cover: authenticated seller sockets and seller-count expiry across background/foreground; competing Runner acceptance; QR/photo handoffs and GPS after assignment; OAuth deep links; native maps; and notification deep links plus unread reconciliation after connectivity loss.
