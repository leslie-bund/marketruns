# Runbook — First Live Test (session day)

> **Legacy implementation only.** This session rehearses the auction/Muster Point architecture that predates ADR-0039–0043. It is not a replacement-overhaul acceptance test and must not be used to claim Seller Listing, Buyer Delivery Group, three-leg logistics, new auth, custody, pricing, or finance behavior. For the target local gate use [logistics-overhaul-local-rehearsal.md](logistics-overhaul-local-rehearsal.md); the replacement has no production-data migration and is not claimed deployed.

The first real-human test: 2–4 untrained friends on their own phones (native
development builds, over tunnels), the owner playing **runner + ops** from the laptop, with the ops
dashboard as the session console. Money-in runs through Flutterwave **test
mode**. Enrollment KYC runs through the Smile ID **sandbox** when sandbox keys
are available, while routine sign-in/recovery uses the private local liveness
and participant-specific 1:1 verifier. Otherwise the stub verifier (the default)
is the sanctioned fallback — record that identity ran stubbed. Nothing is real
money; no real identity is verified.

This runbook is written to be followable cold by someone who did not build the
system. Read §0–§2 the morning of the event; keep §5 (incidents) and §6
(STOP conditions) open during the session; do §7 within an hour of the last
tester leaving.

---

## 0. Go / no-go pre-flight checklist

Run every item. Any red box = do not start; fix first or drop the affected
scenarios (see §6 incident scripts for sanctioned fallbacks).

| # | Check | Command / where | Pass looks like |
|---|-------|-----------------|-----------------|
| 1 | Stack boots clean | `npx pnpm@9.15.4 dev:all -- --tunnel` | Postgres ready, migrations applied, edge :8787 / archive :8788 / identity :8789 / payments :8790 all healthy, demo seed no-ops, summary box prints tunnel URL + `EXPO_PUBLIC_EDGE_URL=…` line; the dedicated `apps/ops` dashboard is started separately with `OPS_EDGE_URL` pointing at this edge |
| 2 | Core wire flow passes end-to-end | `npx pnpm@9.15.4 --filter @market-runs/edge exec vitest run test/e2e.test.ts` | All buyer → seller → runner and ops-settlement end-to-end tests pass |
| 3 | Reconcile exits 0 modulo baseline | `node infra/reconcile.mjs` (full stack up so queued dispatches land first) | Exit 0. **If the two known 2026-10-15 baseline settlements are still present**, the only accepted exceptions are their 6 payout legs with no dispatch rows (created before the payments worker existed) — document them once in the session log and never re-litigate them. A fresh/reset dev DB will not have them. **Pre-alias e2e baseline (2026-10-21):** dispatch WARNs whose `payment_dispatches.provider_reference IS NULL` are pre-fix e2e artifacts (12 stub terminal legs + 12 reference-cap/recipient failures) retained as evidence; they are explained and must not be replayed as part of the session. Any WARN row with a non-null `provider_reference`, any *other* FAIL, or any unexplained WARN is no-go. |
| 4 | Buyer collection key | `apps/mobile/.env` → `EXPO_PUBLIC_FLW_PUBLIC_KEY=FLWPUBK_TEST-…` | Set; unset silently degrades checkout to unpaid dev mode |
| 5 | Payout dispatcher | `infra/.dev.vars` → `PAYMENT_DISPATCHER=flutterwave`, `FLUTTERWAVE_SECRET_KEY=FLWSECK_TEST-…`, and `FLUTTERWAVE_TEST_MODE=true` | Payments worker starts without throwing (a missing key throws at startup). `FLUTTERWAVE_TEST_MODE` (ADR-0026) appends the provider's mock-success suffix so mock transfers complete in **~1 min instead of ~10**; reconcile strips the same suffix. The provider reference is the short deterministic alias (`mr_` + 48 hex, ADR-0024 amendment), not the 66+ character local idempotency key, so it fits Flutterwave's 64-character cap. Real test-mode payouts are expected to dispatch; confirm the Payments tab shows `queued`/`sent`/`completed`, not `failed`. |
| 6 | Webhook hash | `infra/.dev.vars` → `FLUTTERWAVE_WEBHOOK_SECRET_HASH=<random 64-hex>`, same value pasted in Flutterwave dashboard → Settings → Webhooks → Secret hash | Unset ⇒ the webhook route 503s; wrong ⇒ 401. (Optional in dev — see §1.3 for the fallback.) |
| 7 | Hybrid face verifier | `infra/.dev.vars` → `FACE_VERIFIER=hybrid`, `SMILEID_PARTNER_ID`, `SMILEID_API_KEY`, `SMILEID_ENV=sandbox`, `BIOMETRICS_SERVICE_URL`, `BIOMETRICS_SERVICE_TOKEN`; private biometrics has `FACE_MODEL_PATH` (+ `LIVENESS_MODEL_PATH` for local login/recovery); identity has the private `IDENTITY_CAPTURES` R2 binding; each phone has a native build containing the Smile ID SDK and platform face provider | Identity and biometrics start without throwing, migrations through `0032` are applied, the capture bucket has no public access, and the Smile ID consent CTA appears before guided capture. Missing Smile ID, private-service, model, R2, or native SDK configuration is a no-go for hybrid KYC. **Without these credentials/resources?** Leave `FACE_VERIFIER` unset (stub default), restart, and record "identity stubbed" — live KYC and production retention are not exercised. Expo Go cannot exercise SDK enrollment. |
| 8 | Paid-flow gate | `infra/.dev.vars` → `PAYMENTS_REQUIRED=true` | Edge requires a confirmed payment hold at checkout. **Only set this when testing the paid flow** — with it unset, checkout is the unpaid dev posture. |
| 9 | Tunnel decision made | See §1.2 | Quick tunnel URL is printed; **named tunnel recommended** |
| 10 | Flutterwave dashboard webhook | Dashboard → Settings → Webhooks | Points at `https://<edge-tunnel>/webhooks/transfers` — **the main edge tunnel** (the edge proxies `/webhooks/*` to the payments worker as a dumb pipe; hash verification stays at the worker). No second tunnel needed. See §1.3. |
| 11 | ADR-0033–0037 implementation tests | `npx pnpm@9.15.4 --filter @market-runs/edge exec vitest run test/participant-capabilities.test.ts test/store-product-governance.test.ts test/run-auction-muster.test.ts test/muster-payable-governance.test.ts` | All pass, including self-only server-issued referral codes, ownership/eligibility checks, and write-once attribution. This is local code verification only, not live staging or native-background verification. |
| 12 | Background telemetry decision | Native development/staging build with foreground and background location permission; optional for the core session | Expo Go/web may rehearse foreground Presence only. If no native build is ready, mark background/geofence delivery not tested; never infer it from a foreground reading. |

Notes on the posture:

- `infra/.dev.vars` sits next to the wrangler configs and is read by **all**
  dev workers; keys a worker does not use are ignored. It is gitignored at any
  depth — never commit it.
- Wrangler does not hot-reload `.dev.vars` edits reliably mid-session: after
  changing any of items 4–8, restart the stack (Ctrl-C, then `dev:all` again).
- Run reconcile (item 3) with the full stack up. A session with unpaid
  checkout or a stopped payments worker produces settlements with missing
  dispatch rows and `dispatch-completeness` FAILs until the queue drains.

---

## 1. Setup, morning of the event

### 1.1 Boot the stack

```bash
npx pnpm@9.15.4 dev:all -- --tunnel
```

Leave this running all session. Ctrl-C stops everything it started (Postgres
data persists in the container).

### 1.2 Tunnel decision — prefer a named tunnel

`--tunnel` starts a **quick** tunnel (`*.trycloudflare.com`). Quick tunnels
**change URL every boot**, which breaks anything registered against the URL —
the Flutterwave webhook, `SMILEID_CALLBACK_URL`, and every friend's
`EXPO_PUBLIC_EDGE_URL`.

Recommended: use a **named tunnel** with a stable hostname, and route:

- `<tunnel-host>` → `http://localhost:8787` (edge — app API/WS and authenticated ops JSON API)

**One backend tunnel suffices.** The edge proxies `/webhooks/*` to the payments worker
(Flutterwave transfer/charge webhooks) and `/callbacks/*` to the identity
worker (the Smile ID callback is `POST /callbacks/smileid`) as dumb pipes —
signature/hash verification stays at the owning worker (ADR-0026). Neither the
payments worker on :8790 nor the identity worker on :8789 needs its own
exposure. If you set `SMILEID_CALLBACK_URL`, point it at
`https://<edge-tunnel>/callbacks/smileid`.

If you stay on quick tunnels, you must re-register the webhook (§1.3) and
update the dedicated dashboard's `OPS_EDGE_URL` every time you restart the
backend tunnel.

### 1.3 Flutterwave webhook

In the Flutterwave dashboard → Settings → Webhooks:

- URL: `https://<edge-tunnel>/webhooks/transfers` — the **edge tunnel**. The
  edge forwards the request (path, query, body, and the `verif-hash` header)
  verbatim to the payments worker on :8790, which verifies the hash; no
  payments-worker tunnel is needed.
- Secret hash: the exact value of `FLUTTERWAVE_WEBHOOK_SECRET_HASH` from
  `infra/.dev.vars`.

If the webhook is unreachable, transfers still converge: they stay
`sent`/`queued` until the webhook lands or until you run the polling fallback
(`POST /dispatches/sync` polls rows stale > 15 min by default). The reconcile
script flags rows pending past `--pending-minutes` (default 30) as WARN —
expect a few of these in a short session and explain them in the session log
rather than treating webhook lag as a failure. With `FLUTTERWAVE_TEST_MODE=true`
(§0 item 5) mock transfers land in ~1 min, so pending WARNs should be rare.

### 1.4 Open the operator surface

The redundant embedded edge console has been retired. Use the dedicated
`apps/ops` application with `OPS_EDGE_URL` pointing at the backend environment,
and sign in with a provisioned operator account. Existing staging admins can
use a Resend-delivered magic link; local legacy `?token=` console links are no
longer an HTML entry point.

Use **Runs** for route and handoff evidence, **Disputes** for evidence review
and admin settlement, **Settlements** and **Ledger** for durable money records,
and **Payments** for dispatches, holds, refunds, and recovery. **Markets**
includes map-based onboarding, operational configuration, activation, and
vocabulary; **Stores & catalog**, **Runner pools**, **Participants**,
**Archive**, **Events & audit**, **Object health**, and **Access recovery**
cover the remaining session workflows. The retired embedded presentation is
not a supported fallback. Do not direct testers to `/ops?token=…`.

### 1.5 Friends' phones

Each friend: install the provided **native development build**, join nothing, sign nothing. On your Mac run
`npx expo start --tunnel` in `apps/mobile` (needs `@expo/ngrok`), and have each
friend scan the QR code. `apps/mobile/.env` must carry
`EXPO_PUBLIC_EDGE_URL=https://<tunnel>` (the backend tunnel) and
`EXPO_PUBLIC_FLW_PUBLIC_KEY=FLWPUBK_TEST-…`. **One phone = one participant** —
identity is per device (see casting, §3). The native build exercises foreground Presence;
optional Runner background GPS/geofence, heartbeat, and battery telemetry needs a
native development or staging build and separate background permission.

Phones on the same Wi-Fi as the Mac can skip the tunnels: set
`EXPO_PUBLIC_EDGE_URL` to the Mac's LAN IP instead (see
`apps/mobile/.env.example`).

---

## 2. Tester briefing script (read aloud, verbatim where marked)

Say this to every tester before they touch the phone:

> **Consent wording — read verbatim:**
>
> "This test captures your face photo and an ID number through test identity
> services. No real identity verification or real-money payment occurs. Use only
> the synthetic ID and test payment details we provide. Captures and test details
> may be processed by the configured local, private, and vendor sandbox services;
> this session does not promise deletion of hosted or vendor data. The owner will
> explain which services are in use and their retention before you decide. Say yes
> to proceed."

Then cover, in your own words but without skipping any:

- **Never type a real BVN or NIN.** Without an explicit fixture override, use Smile ID's documented synthetic identity:
  given names `Amina Fatou`, last name `Clearwater`, email
  `amina.clearwater@example.com`, and the matching test ID number linked from
  [Testing in Sandbox](https://docs.usesmileid.com/developer-resources/essentials/testing-in-sandbox).
  Smile ID normally matches all three contact/name fields. When `SMILE_ID_ENV_MODE=sandbox|test|development`
  is explicitly enabled, the identity Worker substitutes that recognized fixture only in the
  provider-token binding; the participant's original test contact/document hash/display name stay
  unchanged and the fixture legal name is not persisted. Continue using synthetic document and
  contact values, record the enabled mode in the session posture, and never treat fixture completion
  as real identity assurance. The separate stub verifier remains deterministic and non-production.
- **Money is fake.** Test keys, test bank accounts, test cards. Nothing can
  reach a real account.
- **When enabled for a test session, numeric biometric diagnostics are private test logs.**
  `BIOMETRICS_LOG_SCORES=true` records rounded liveness and similarity scores, thresholds,
  score-minus-threshold, decision, model version, operation, and request ID. It never logs
  captures or embeddings, and client responses remain banded. Production forbids this switch.
- **Biometric Diagnostic Sessions require separate participant agreement and an admin attestation.**
  In Ops **Administration → Biometric diagnostics**, enter the participant ID copied from **Participants**,
  confirm the consent wording, and start one session before the next sign-in/recovery attempt.
  Source/model-input images are visible only through the authenticated admin page for ten minutes;
  numeric/status results remain for seven days. Delete images early after inspection. No picker,
  public image URL, image log, or production mode is provided (ADR-0038).
- **Sandbox enrollment verdicts are simulated.** A Smile ID sandbox "pass" does
  not mean your face was matched against a real identity record. Routine sign-in
  and recovery instead use the private local liveness and participant-specific
  1:1 comparison; a wrong face must be rejected. Stub mode is deterministic,
  development-only, and has no biometric security value.
- One phone = one person. If the app asks you to sign in as someone else, hand
  the phone back instead.
- You are not being tested — the app is. Every time you get confused, that is
  a finding, not a failure. Say what you were expecting out loud.

Get an explicit "yes" to the consent wording before onboarding each tester.

Before the Runner enables Presence, read this separate wording and get a separate
explicit "yes":

> "Runner Presence uses precise foreground GPS, heartbeat timestamps, and battery
> level for new-work eligibility and active-Run safety. Fresh in-Market signals and
> at least 50% battery are required for new work. With your separate optional
> background choice and operating-system permission, those signals may be captured
> while the app is backgrounded. Presence or battery loss during an assigned Run can
> alert you and Ops, with authorized contact details for human review; it never
> automatically reassigns the Run or changes Settlement. Telemetry is minimized,
> access-controlled, and best-effort. Missing signals expire, geofence events may be
> missed, and no location, alert, reachability, or delivery guarantee is made. You
> can stop Presence and telemetry; new work then remains unavailable. Say yes to
> proceed."

Muster evidence used in the session is private and retained for 90 days from Muster
Point Receipt, including later Buyer Collection and scale-display images, unless a
documented incident/legal hold pauses deletion. Include that finite period in the
briefing before capturing those images; statutory rights and lawful holds are not
waived.

---

## 3. Casting & test data

### Roles

| Who | Plays | Device |
|-----|-------|--------|
| Owner | **Runner** + **ops console** | Laptop (dashboard) + own phone for the runner role |
| Friend 1 | **Seller** (at least one) | Own phone |
| Friends 2–3(–4) | **Buyers** (at least two) | Own phones |

### Seller and runner payout onboarding (test bank accounts)

When a seller or runner onboards a payout account, use Flutterwave's documented
test accounts — the resolve step returns the canned name the bank "returns":

- Bank: **044 — Access Bank**
- Account numbers: **0690000031**, **0690000032**, **0690000033**

(These are also the fallback recipients for the demo seed's seller stores —
`Amina's Fresh Store`, `Mama Ngozi Provisions`, `Emeka Phones & Accessories` —
plus `runner:internal` and `platform`. Authenticated seller offers carry the
seller's participant id into settlement legs, so payout-account lookup uses that
participant id; store display names remain only legacy development fallbacks.
Real test-mode payouts use the short provider alias from ADR-0024's amendment;
see `infra/README.md` for the alias/mapping details.)

### Buyer test cards

Use Flutterwave test cards in the checkout webview. Rules of the sandbox
modal:

- **Any OTP passes** the modal.
- Entering OTP **`6648`** simulates **insufficient funds** — use it in the
  resilience scenario (S5) and anywhere you want a declined charge.

---

## 4. Scenario scripts

Each script gives: what the tester taps, what they should see, and which
dashboard panels you watch. Run S1–S2 with everyone first; run S3–S10 within the
approved session scope and mark every skipped workflow not tested. Note every
hesitation and every wrong tap — that is the data.

### S1 — Pending-first enrollment, capabilities, Store creation, recipients, and referral attribution

| Step | Actor | Action | Expected screen / result | Watch on dashboard |
|------|-------|--------|--------------------------|--------------------|
| 1 | Each friend | Open the app and sign up with the supplied synthetic 11-digit ID | Participant is saved as `pending`; a narrow participant-bound initial-enrollment proof is returned for hybrid enrollment, not a session or transaction authorization | Event feed: participant registered |
| 2 | Each friend | In a native development/staging build, use the Smile ID consent CTA, complete guided selfie/liveness capture, submit, then poll the enrollment job | The selected original selfie and all liveness frames go to Smile ID; only the selected selfie goes to the private embedding service. Submit → 202 → honest pending polls → complete only after signed hybrid verification **and** core reconciliation; the Participant becomes `verified` and receives the session | Participant profile remains non-transacting until verified |
| 3 | Buyer | Open buyer home after completion | Buyer capability is admitted by default after verification | Participants: Buyer admitted |
| 4 | Seller | Activate Seller directly, join the market, enter a Store name and Pickup Location, and select at least one Shop Item | Seller needs no pool membership; **Register Store** creates and activates the Store immediately before any payout step | Stores & catalog: new Store; capability history |
| 5 | Seller | On **Store registered**, optionally add payout account: bank 044, account 0690000031 | Account-name resolve shows the provider-returned name; confirm saves. **Continue to your store** remains available without adding one | — |
| 6 | Owner (ops) | In **Runner pools → Rider Associations**, choose **Create association** and record the contracted association. Under **Internal Applications**, select the owner's evidence-bearing pending application and choose **Approve**. Under **Pools**, choose **Create pool**, select the Market and that contracted association, enter the pool name, approval evidence reference, and approval note, then choose **Create and approve pool**. Only after the approved active pool appears, select it and choose **Add runner** for the owner. As an admin, open that pool's **Pool Settlement Account**, choose **Resolve account**, verify the provider-returned test account name, then **Save account** | Internal activation remains refused until application, association, and pool admission are complete. Pool creation requires the contracted association plus approval evidence and note before membership. Operator/admin roles can manage associations, applications, pools, and membership; only an admin can resolve/save the Ops-only pool account. No direct API call or database seeding is needed for these edits | Runner pools; Participants; Events & audit |
| 7 | Owner (runner) | Activate the Internal Runner capability, then enable Presence with fresh in-Market GPS, heartbeat, and battery ≥50% | Seller ↔ Runner switching works only for the active Internal Pool member. No personal Internal Runner payout account is requested; the Ops-only pool recipient is snapshotted at assignment and never returned to participant views | Participants and Runner pools show admission, never full pool banking |
| 8 | Owner (runner) | On your own signed-in phone, open **Account → Manage capabilities → Runner Referral Code → View code**. Leave and reopen **Manage capabilities**, then choose **View code** again. Use **Copy code** or **Share code**; in Ops **Participants**, copy the owner's Participant id and give the Seller both the code and that id | The server returns a code matching `MR-` plus 20 characters and returns the same code on the second view. Issue/read is self-only: Ops can copy the Participant id but cannot mint or retrieve the Runner's code on their behalf | Participants: eligible active Internal Runner; no referral is attached to the Runner merely by issuing a code |
| 9 | Friend 1 (seller) | On your own phone, open **Account → Manage capabilities**, select **Seller**, enter the code with a deliberately wrong **Referring Runner id**, and choose **Save referral**. Then correct the id to the owner's Participant id and save again | The wrong-referrer attempt is `invalid-referral` and stores no attribution. The corrected pair succeeds, even though Seller was already activated in step 4 | Participants → Seller: **Seller referral** appears only after the valid save |
| 10 | Owner (ops) | In **Participants**, open the Seller and inspect **Seller referral**; have the Seller repeat the exact save | Seller, Internal Runner, code, and attribution time match. Exact replay is idempotent. Once attributed, a different valid code/Runner pair is `referral-already-attributed`; do not edit the database to test this | Participants: one write-once attribution, with no Seller private data newly exposed to the Runner |

The referral steps require migration `0030_runner_referral_codes` on the local database.
If it is absent, stop that scenario and apply the normal complete Drizzle journal before
retrying; never invent a code, accept an unissued code, or insert attribution rows manually.
The code is attribution only: no reward, Settlement leg, Seller-eligibility decision, or
Seller-data access. Self-referral is invalid, and a Gig, suspended, or pool-ineligible Runner
cannot issue/read a code or be used as a currently eligible referrer. Local tests cover those
negative paths; do not claim a live-session pass unless the corresponding behavior was observed.

Store creation does not depend on adding a seller payout account. The seller account
is optional during onboarding but must be resolved and saved before a provider
payout. A Gig Runner instead needs a personal resolve-then-save Payout Account
before the first offer; an Internal Runner uses only the pool's Ops-managed account.

Sandbox enrollment face verdicts are simulated. Pending, rejected, expired, failed,
and merely `preverified` production Participants cannot transact. If Smile ID is
down or unconfigured, the stub verifier is the sanctioned development fallback
(§6, incident I2); note "identity stubbed" and do not claim biometric assurance.

### S2 — Happy-path paid buyer-location Run with auction and photo handshakes

| Step | Actor | Action | Expected screen | Watch on dashboard |
|------|-------|--------|-----------------|--------------------|
| 1 | Buyer | Post an intent from the market vocabulary | Intent live with 30-min TTL | Market overview: intent appears |
| 2 | Seller | See the matching intent; create an offer (Product) | Offer sent to buyer | Market overview |
| 3 | Buyer | Accept the offer | Item lands in cart; cart deadline starts (30 min from first acceptance) | Market overview (buyer picker): cart |
| 4 | Buyer | Checkout at **My location**, keep the Floor Rate as the proposed delivery price, and pay the exact quote in the Flutterwave test webview | Charge collected, then "payment confirmed"; an unassigned buyer-location Run and Trip Auction are created. The auction expires after ten minutes or at Market close, whichever is earlier | **Payments**: confirmed hold; **Runs**: live unassigned Run; no automatic winner |
| 5 | Owner (runner) | Enable fresh Presence, then accept the proposed price or make one binding counteroffer | Offer is private to buyer and Runner and expires two minutes after creation or at auction close, whichever is earlier. There is no withdrawal or replacement; exact replay is idempotent | Run auction read shows operational status but no pool/personal bank details |
| 6 | Buyer | Compare price, Mobility Verification, Reputation, completed Runs, and workload; tap **Select this Runner** before offer expiry | Only explicit buyer selection assigns. Lowest price and the standing Internal Floor Rate option never win automatically | Run becomes assigned to exactly one Runner with the assignment recipient/pool snapshot |
| 7 | Owner (runner) | Open the assigned Run and start the trip | Run detail with stops | Run detail |
| 8 | Owner + seller | Pickup handoff: seller shows QR, runner scans, **takes handoff photo** | Pickup confirmed | Run detail: `scannedAt` then photo confirm |
| 9 | Owner + buyer/receiver | Delivery handoff: verify the buyer's six-digit code, runner takes a **fresh photo**, then the buyer/receiver explicitly taps **Confirm I received the delivery**; runner taps **Final delivery** | Delivered only after explicit receipt and final delivery; dispute window opens (30 min). Delivery **never auto-confirms**, even with code and photo | Run detail; event feed |
| 10 | Owner | Let the dispute window lapse (or ops-settle early to keep the session moving) | Canonical Settlement releases | **Settlements**: new record; **Ledger**: balanced entries; **Payments**: provider legs go to the seller and Internal Runner's snapshotted Pool Settlement Account |

Remind everyone before step 8: a handoff **never confirms without a photo**.
Pickup silence can auto-confirm after three minutes only when photo evidence and
any required valid location exist. Delivery is different: code verification and a
fresh photo never replace the selected buyer's or designated receiver's explicit
confirmation. This is doctrine, not a bug.

### S3 — Dispute at delivery → ops settle from the dashboard

| Step | Actor | Action | Expected screen | Watch on dashboard |
|------|-------|--------|-----------------|--------------------|
| 1–8 | As S2 steps 1–8 | Explicit auction selection, assignment, and photo-confirmed pickup | — | — |
| 9 | Buyer | At delivery, **file a dispute** instead of confirming | Dispute recorded on the run | Run detail shows dispute; **Disputes tab** — known limitation L2: the row materializes at run retirement (doctrine, ADR-0026) |
| 10 | Owner (ops) | In run detail, **review the evidence first** (handoff photo links, scan/confirm timestamps, the dispute block's reason + merged refs), then use **ops settle**: pick a mode, enter a reason | Settlement released per the chosen mode; run retires | **Settlements tab** (new settlement), **Ledger tab** (balanced), **Payments tab** (legs + refund row if the mode refunds the buyer), **Disputes tab** (`resolved`, reason + evidence preserved, settlement id, resolution time, ambiguity, absorbed loss) |

Every kobo still comes out of the settlement function — ops settle picks the
mode and supplies the reason; it never moves money directly.

### S4 — Ops-recorded abort → partial-refund rail

| Step | Actor | Action | Expected screen | Watch on dashboard |
|------|-------|--------|-----------------|--------------------|
| 1–7 | As S2 steps 1–7 | Funded Run explicitly selected, assigned, and started | — | Payments tab: hold `held` |
| 8 | Owner (runner) | Simulate a breakdown and stop the trip; report it to Ops | There is **no Runner abort button or abort workflow in the mobile UI**. Do not ask the tester to find one | Run remains live until Ops acts |
| 9 | Owner (ops) | Open the live run, review its state/evidence, then choose **ops settle** → mode `aborted` and enter the breakdown reason | Abort settlement computed and run retired as aborted | Run detail; **Settlements tab** |
| 10 | Owner (ops) | Observe payment execution | **Aborts never refund fully**: runner and platform settle partially; buyer gets a partial refund | **Payments tab**: refund row on the refund rail — card charges refund via the provider; non-card methods land in terminal `refund-manual` (ops must act — reconcile reports these as WARN, not FAIL) |

### S5 — Resilience games

Run these one at a time, inside an otherwise happy-path run. After each,
confirm recovery before moving on.

| # | Game | How | Expected behavior | Watch on dashboard |
|---|------|-----|-------------------|--------------------|
| a | Seller airplane mode during pickup | Seller goes airplane-mode while a pickup challenge is open; runner attaches the handoff photo | The three-minute pickup auto-confirm may fire **only because photo evidence is attached** and any required location is valid — seller silence = consent for pickup only | Run detail: pickup confirm lands after its deadline |
| b | Delivery silence | Verify the delivery code and attach a fresh photo, but have the buyer/receiver wait past three minutes without tapping **Confirm I received the delivery** | Delivery stays pending. It **never auto-confirms**, regardless of elapsed time, code, or photo | Run detail: no delivery confirm until explicit receipt |
| c | Photoless pickup confirm attempt | Runner scans a pickup QR but "forgets" the photo | Pickup stays **pending** and re-arms — no auto-confirm, ever, without a photo | Run detail: `scannedAt` set, no confirm |
| d | App kill mid-run | Buyer force-quits the native app mid-run, reopens | State restored from the server (cart/run ids are edge-authoritative — the client re-reads them) | Event feed: reconnect |
| e | Double-tap Pay | Buyer mashes Pay at checkout | One charge. `txRef` is unique; a confirmed hold is reusable — a retry shows "payment confirmed" instead of charging again | **Payments tab**: exactly one hold for the cart |
| f | Wrong-face local 1:1 | On Friend B's phone choose **Recover existing account**, enter Friend A's participant id, then capture Friend B's face with fresh frames | `401 face-mismatch`; recovery fails and no replacement session/credential is issued. Smile ID sandbox is not involved in this local check. In stub mode this is only a deterministic negative test, not biometric assurance | Event feed; Friend A's existing access remains unchanged |
| g | Current second-device recovery | Friend A chooses **Recover existing account** on a second phone, enters their participant id, consents, and takes one fresh face photo | Successful single-frame local liveness + 1:1 recovery revokes old device keys and sessions, registers the replacement device key, and signs in the new phone. No `FIDO_UPSERT_ENABLED`, Ops request, approval, or email link is part of this self-service path | Old phone's session/key no longer works; new phone can load the participant |

### S6 — Ops actions (owner, between tester scenarios)

| # | Action | How | Expected | Watch |
|---|--------|-----|----------|-------|
| a | Vocabulary rename | **Markets** → market inspector → **Market item vocabulary** → rename an item | Market vocabulary updates; buyers see the new term | Market inspector and **Events & audit** |
| b | Market config tune | **Markets** → **Edit operational configuration** (e.g. adjust the close buffer or floor rate) | Live MarketDO config updates | Market inspector and **Overview** expansion gate |

### S7 — Trip Auction top-ups, offer expiry, and canonical no-work expiry

Use separate buyer-location Carts for these games; never reuse a settled or expired
Run. Keep `PAYMENTS_REQUIRED=true` for money assertions.

| Game | Actor/action | Expected result and evidence |
|------|--------------|------------------------------|
| Higher offer | Runner offers above the initial delivery hold; buyer selects it | 409 `payment-top-up-required`, selection remains pending, and no Runner is assigned. Pay only the exact confirmed top-up while the offer remains valid, then retry selection. An over-large top-up is refused with `payment-top-up-exact-required`; never clamp it or create another initial charge. |
| Lower offer | On another Cart, Runner offers below the initial delivery hold; buyer selects it | Assignment succeeds without a top-up. The excess hold is not a new payment decision: canonical completed Settlement returns it through the buyer refund rail, and reconcile ties it to the actual hold. |
| Offer expiry | Let one binding offer pass two minutes, or its earlier auction-close cap, before selection | The offer reads `expired` and selection is refused. There is no withdrawal/replacement command and no automatic winner. |
| Auction expiry | Let an otherwise untouched auction reach ten minutes after checkout or its earlier Market-close cutoff | Exactly one `run.expired`, retirement, and canonical Settlement with mode `expired`: unassigned/no Handoffs/no final delivery, zero Seller/Runner/platform proceeds, and buyer refund equal to the **entire actual hold**. Payments executes that refund; reconcile shows no payout legs or second Settlement. |
| Close cutoff | Create an auction inside ten minutes of Market close | `auctionExpiresAt` is the Market-close cutoff, and both offers and selection honor it. |

No-work expiry is not an abort: ADR-0008's partial split applies only once work has
started. Neither path limits statutory consumer rights or later lawful complaints.

### S8 — Internal/Gig admission, Presence, battery, and mid-Run risk

| Step | Actor/action | Expected result and evidence |
|------|--------------|------------------------------|
| 1 | Activate a verified Participant as a **Gig Runner** with walking transport; do not create an association or pool | Gig admission succeeds without either. Walking is `not-required` for Mobility Verification unless Ops classifies otherwise. Save the Gig Runner's personal test Payout Account before the first offer. |
| 2 | Set motorcycle to require Mobility Verification; switch the Gig Runner to motorcycle before and after an Ops evidence review | Work is refused while verification is pending/expired and allowed only with current approval. Check 30/7/1-day and overdue alert records where the scheduler has run; vehicle evidence remains Ops-only. Gig Runners never gain Seller ↔ Runner switching. |
| 3 | Attempt direct Internal Runner activation before S1's reviewed application/association/pool prerequisites, then complete them | `internal-runner-admission-required` until every prerequisite exists. Seller ↔ Runner switching works only with the exact active pool and never exposes or reuses pool banking. |
| 4 | Report fresh in-Market GPS/heartbeat with battery 49%, retry at exactly 50%, then try stale/missing GPS, heartbeat, or battery evidence | Below 50% and absent/stale required evidence block new offers and Muster acceptance; exactly 50% is allowed. Failure does not suspend capability, market/pool membership, or an existing assignment. One Runner can hold only one active Run. |
| 5 | On a native build, grant telemetry consent but deny optional background permission; later grant it and background the device | Denial leaves foreground Presence available while open. Background collection begins only with consent and OS permission. Record actual task/geofence observations separately; Expo Go/web, throttling, killed apps, and connectivity prove no background guarantee. |
| 6 | During an assigned Run, cross from ≥50% to below 50%, then leave the geofence or allow Presence to expire | Deduplicated `battery-below-50` and `presence-lost` alerts reach the assigned Runner and Ops; Ops can use authorized Runner contact details. The same Runner/Run remains assigned, with no automatic reassignment or Settlement change. Buyers cannot read the Runner-only risk route. |

### S9 — Reserved Goods and the 120-hour Store revision

| Step | Actor/action | Expected result and evidence |
|------|--------------|------------------------------|
| 1 | Seller quick-searches the global dictionary and creates a missing Shop Item entry; Ops creates a Reserved Goods class and maps that name/alias to it | The global entry publishes immediately and creates an Ops review alert, but the mapped item leaves eligible Market matching until current Seller clearance exists. Buyers can select only active, clearance-eligible Market entries. A Store with zero active Shop Items remains registered and receives no Intents. |
| 2 | Seller submits fresh governance evidence; Ops reviews it with a revalidation deadline | Mapped classes each require current Seller-scoped clearance. Approval enables Intent delivery/Product creation; expiry or revocation blocks new work without rewriting accepted work or in-flight Runs. Buyer sees only the concise Reserved Goods restriction, never evidence or review details. |
| 3 | Seller opens **Manage Store**, enters a revised name/Pickup Location, captures a fresh GPS pin, and submits | Existing profile stays active; the revision shows its submission and approval-eligible timestamps. |
| 4 | Resubmit before review; attempt Ops approval just before the new eligible time, then at the boundary | Every resubmission restarts the full **120 elapsed hours**. Early approval is refused; approval at the exact eligible time succeeds and is audited. Rejection requires its controlled review path. |
| 5 | Reopen a Run created before approval | Its Store/Pickup Location snapshot is unchanged. Profile approval never rewrites existing Run evidence or money. |

### S10 — Muster charge policy, custody, measurement, manual payable, and Gig switch

Configure this through the legacy authenticated `/ops/api/admin/muster/*` endpoints
before checkout (the Ops Markets page no longer renders a duplicate Muster Points
manager; target logistics Points are managed in **Logistics → Configuration → Network
Points**): create an active point inside the Market geofence, scope the operator who
will act as point staff, register an active calibrated scale with evidence and a future
validity deadline, and select the **Platform** charge default or point override. Keep
**Gig Muster eligible** off for launch. The normal custody commands are the
authenticated point-scoped routes under `/ops/api/runs/:runId/muster`; the current
minimal run UI is for observation, measurement, and global-admin exceptions, not a
substitute normal Receipt button.

| Step | Actor/action | Expected result and evidence |
|------|--------------|------------------------------|
| 1 | Buyer chooses **Muster Point**, reviews the quote, and pays | Goods, actual buyer delivery charge **₦0**, total, and platform-funded delivery are explicit. The hold is goods only; platform funding is not buyer money. Checkout snapshots point coordinates and policy, so later configuration changes do not rewrite the Run. |
| 2 | Eligible Internal Runner accepts the Muster Run at its routed Floor Rate | First valid acceptance assigns exclusively without buyer Runner selection or a Trip Auction. A current Pool Settlement Account is required and snapshotted; its bank details stay out of participant and notification responses. With the Gig switch off, a Gig Runner is refused. |
| 3 | Complete Seller pickups with challenge + fresh photos; point staff request a Receipt challenge and submit its fresh bound photo | Muster Point Receipt never auto-confirms. Wrong operator, point, challenge, stale/wrongly bound evidence, or missing photo is refused. Receipt completes delivery and starts the 30-minute dispute/Settlement clock. |
| 4 | Let the dispute window lapse; inspect Settlement, Ledger, Payments, and Runner Contribution | Canonical Settlement commits an explicitly **unpaid Platform Delivery Payable** for the net Runner/pool amount. Ledger separately shows actual buyer capture, platform funding, margin, and payable. No synthetic Dispatch or Flutterwave debit appears. The unpaid manual payable does not by itself prevent hold release after real provider legs pass their guard. |
| 5 | After making the external test-mode manual payment, an admin chooses **Record manual resolution** | External reference, evidence reference, and note are required and write-once. Amount, recipient, or Settlement edits and evidence replacement are refused. Queue re-drive leaves the payable unpaid and creates no provider request for it. |
| 6 | Buyer waits after Receipt; inspect follow-up at 24 and 72 hours | Immediate collection-ready notice, 24-hour reminder, and 72-hour Ops escalation are durable. Elapsed time never auto-collects, returns, resells, or discards goods. |
| 7 | Point staff request a new Buyer Collection challenge and submit a separate fresh photo for the buyer/designated receiver | Buyer Collection remains possible after RunDO close, never auto-confirms, and does not rewrite the completed Run or Receipt. Only a global admin may use the audited custody-exception path. |
| 8 | Record actual package weights, total, optional dimensions/notes, calibrated scale, and fresh scale-display images through **Record measurement** | Zero/estimates are not actual measurements; an active in-date scale and bound fresh images are required. Pending measurement does not invalidate Receipt or Settlement. Buyer/Runner reads preserve declared versus measured sources, and no current quote, charge, or Settlement is repriced. |
| 9 | Inspect evidence retention metadata and exercise a documented admin hold/release without waiting 90 days | Receipt, Buyer Collection, and scale-display images all have `deleteAfter = receiptAt + 90 days`, including later captures. Hold pauses only that item; release restores the same deadline. Scheduled cleanup deletes private bytes with retry and retains metadata. Do not claim live deletion unless it was actually observed. |
| 10 | For the post-PMF drill only, an admin enables **Gig Muster eligible** on that Market, then repeats assignment with an eligible Gig Runner | Future Muster Runs may accept a Gig Runner with a personal Payout Account; existing assignments and policies are unchanged. There is still no buyer Runner selection or automatic reassignment. A platform-funded Gig net amount remains an unpaid manual payable. Return the switch to its intended launch-off state after the drill. |

---

## 5. Known limitations — read these aloud to yourself before the session

These are known, accepted behaviors. Do not burn session time "discovering"
them.

- **L1 — Checkout retry recovers an existing Run after cart retirement.** If the
  cart retired after checkout but before the response was recovered, retry answers
  409 `cart-already-checked-out` with the existing `runId`; it must not create a
  second Run or charge. Recovery re-reads the cart and active runs — ids are
  edge-authoritative; never trust a stale client id.
- **L2 — In-flight disputes appear at retirement, by doctrine.** Dispute
  persistence landed (ADR-0026): a dispute filed on a live run is held in the
  RunDO and materializes in Postgres when the run retires — the
  retirement-snapshot doctrine, not a gap. The **Disputes tab lights up at run
  close** with the reason and the server-merged evidence refs.
- **L3 — Transfer pending times.** Test-mode transfers sit in `sent`/`queued`
  until the webhook lands or `POST /dispatches/sync` polls them (rows stale >
  15 min by default). Reconcile WARNs past 30 min pending. This is lag, not
  loss — explain it in the session log. With `FLUTTERWAVE_TEST_MODE=true`
  (§0 item 5) the mock webhook lands in ~1 min, so these should be rare.
- **L4 — Sandbox enrollment verdicts are simulated.** Smile ID sandbox enrollment
  can pass on canned results; explicit `SMILE_ID_ENV_MODE` additionally substitutes a fixed provider
  identity and leaves its legal name out of participant records. Hybrid sign-in/recovery is separate: the private
  service performs liveness and participant-specific local 1:1 comparison, and a
  wrong face must return `face-mismatch`. Stub mode is deterministic and has zero
  security value. Say so in the briefing (§2) and do not draw identity-assurance
  conclusions from sandbox enrollment or stub results.
- **L5 — Implemented code is not live-session evidence.** ADR-0033–0037 controls are
  implemented and locally testable, but this document does not claim deployment,
  live staging verification, native background delivery, or actual retention cleanup.
  Record each scenario and device permission separately as passed, failed, or not
  tested.
- **L6 — Use the real Ops controls and preserve the remaining route boundaries.**
  **Runner pools** manages pools/members, Rider Associations, Internal Runner
  Application review, and admin-only Pool Settlement Account resolve-then-save.
  **Participants** displays the Seller's write-once referral attribution, but Runner
  Referral Code issue/read remains self-only in the signed-in Runner's mobile
  **Manage capabilities** surface; Ops must not mint a code or edit attribution.
  The run inspector records measurements and global-admin custody exceptions;
  normal Muster Receipt and Buyer Collection still use the authenticated
  point-scoped `/ops/api/runs/:runId/muster` challenge/confirmation routes with
  fresh bound photos. Do not invent buttons or substitute the admin exception for
  the normal path.

---

## 6. Incident scripts & abort criteria

### Incident scripts

| # | Symptom | Script |
|---|---------|--------|
| I1 | **Flutterwave webview fails** (buyer cannot reach the charge modal, or charges error immediately) | Flip the paid gate off: remove `PAYMENTS_REQUIRED=true` from `infra/.dev.vars`, restart the stack. Checkout falls back to the unpaid dev posture. **Continue all trust scenarios** (S2 handoffs, S3, S5a–c) — they do not depend on collection. Mark S2-step-4, S4, S5e as not-tested. |
| I2 | **Smile ID sandbox down — or no Smile ID credentials** (face jobs stuck pending / erroring) | Set `FACE_VERIFIER=stub` in `infra/.dev.vars`, restart. Face enroll/verify become synchronous stubs. Note in the session log that identity flows ran stubbed. |
| I3 | **Stuck hold** (a hold stays `held` with no settlement, or a dispatch never resolves) | 1. Run `node infra/reconcile.mjs` — it isolates the exact row and check that fails. 2. Ops-settle the affected run from the dashboard (run detail → ops settle). 3. Re-run reconcile; the hold must now tie out. **If a second stuck hold occurs in the same session: stop all payments scenarios** (flip `PAYMENTS_REQUIRED` off) and continue trust-only. |
| I3b | **Archived settlement has missing payment execution** (no dispatch/refund rows after the archive queue should have drained) | 1. Keep the run retired—do not create a second settlement. 2. Settlements tab → **Re-drive payments** for the archived settlement; this rebuilds canonical requests with unchanged idempotency keys. 3. Re-run reconcile. Use per-leg **Replay through dispatcher** only for a visible `failed`/`pending` leg after fixing its recipient/provider cause; re-drive reports enqueue status, not provider completion. Replaying the final blocking leg also applies normal hold-release bookkeeping; any other pending/failed sibling keeps the hold held. |
| I3c | **Refund is `refund-review`** (provider history conflicts or has duplicate accepted candidates) | **Stop automatic retries and do not issue a manual refund before establishing provider truth.** Inspect the original transaction, exact amount, and settlement comment. In Refunds, choose **Accept provider refund** only for a proven existing refund, recording provider reference + evidence + note; choose **Allow retry** only after proving no accepted refund exists, again with evidence. Both actions are write-once and admin-audited (ADR-0030). |
| I3d | **Refund is `refund-manual`** (non-card method has no API rail) | Repay the buyer through the external/manual rail, then use **Record manual completion** in Refunds with the external transfer reference, receipt/evidence reference, and note. This updates refund and hold truth without calling the provider or changing the settlement amount. |
| I4 | **Tunnel drops** | Restart the tunnel (Ctrl-C the stack, `dev:all -- --tunnel` again; Postgres state and all server state survive — friends just re-scan the new QR / reload). If using a quick tunnel, re-register the Flutterwave webhook (§1.3) and redistribute the ops link. **Second drop in the session: switch to LAN mode** — same Wi-Fi, `EXPO_PUBLIC_EDGE_URL` = the Mac's LAN IP, no tunnels. |
| I5 | **Tester types a real BVN/NIN** | Prevention is the briefing (§2) — but if it happens: do not panic and do not delete evidence mid-session. Record the participant/job ids and every configured processor, preserve the incident evidence, and escalate to the owner for the applicable local, private-service, R2, and Smile ID retention/deletion procedures. Identity stores embeddings encrypted at rest and IDs hash-only in its database, but deleting the local Postgres volume removes only local database copies. It cannot delete vendor-hosted or other remote data; never tell the tester it does. |

### STOP conditions — end the session immediately if any occurs

| Trigger | Why |
|---------|-----|
| **Any double-charge** — two holds or two provider charges for one cart | Violates exactly-once money doctrine; the session's money data is untrustworthy from that point |
| **Stuck hold twice** (I3 escalates) | Systemic hold/settlement break, not a one-off |
| **A photoless confirm ever observed** — a pickup, delivery, Muster Receipt, or Buyer Collection reaching confirmed/settled without its required fresh evidence | Violates ADR-0020/0036 doctrine; the one thing that must never happen |
| **Session or banking crossing between testers** — anyone sees another participant's cart, run, money, private offer, risk alert, evidence, or any Pool Settlement Account in a participant/notification response | Authorization/scoping breach (ADR-0021/0034/0037); privacy incident with real humans in the room |
| **Money doctrine breaks** — an expired no-work Run pays proceeds or refunds less than its actual hold, or a Platform Delivery Payable creates an automatic provider Dispatch/debit | Canonical Settlement and manual-payable boundary failed; stop all payment scenarios and preserve the records |
| **Tunnel down twice** | Session logistics are dominating; reschedule rather than burn tester goodwill (or fall back to LAN per I4 if the group is still game) |

On any STOP: thank the testers, end the session, run the post-session steps
(§7) on whatever data exists, and write the incident up before fixing
anything.

---

## 7. Post-session (within the hour)

1. **Tie out the money.** With the full stack still up:

   ```bash
   node infra/reconcile.mjs --json
   ```

   Save the output and **attach it to the session log** (the last line is
   always `RECONCILE_EXIT=0|1`). Expected: exit 0; if the accepted 2026-10-15
   baseline rows are still present, only their known dispatch gaps are
   tolerated (§0 item 3). The pre-alias e2e rows (`provider_reference IS NULL`)
   are also explained baseline evidence; any WARN row with a non-null
   `provider_reference` is not. Every other WARN (pending transfers,
   refund-manual rows, stale holds) must have a one-line explanation in the
   log — the WARN budget is 0 unexplained.

   At the top of the log, record the session posture: identity mode (Smile ID
   sandbox vs stub, including whether `SMILE_ID_ENV_MODE` supplied the provider fixture), numeric score logging (`BIOMETRICS_LOG_SCORES`), payments gate (`PAYMENTS_REQUIRED` on/off), native build and
   foreground/background permissions, Muster charge policy and Gig switch state, and
   every S7–S10 scenario left not tested. Reconcile unpaid Platform Delivery
   Payables separately from provider Dispatch; their lack of a provider row is
   deliberate, while their manual resolution evidence must remain write-once.

2. **Collect feedback while it's fresh** — one row per tester per task:

   | Field | Example |
   |-------|---------|
   | Device | "Android 15, native development build" |
   | Role | buyer |
   | Task | S2 checkout |
   | Time | 4 min |
   | Completed unassisted? | no — needed hint at OTP |
   | Verbatim quote | "I thought the scan was the confirmation" |

   The verbatim quote is the most valuable column. Do not paraphrase.

3. **Evidence that changes the launch decision** — flag immediately if the
   session produced any of:

   - **H1 evidence — trust features ignored**: testers confirming handoffs
     without looking at the photo/QR, or treating them as ceremony.
   - **H3 evidence — money doesn't tie out**: reconcile FAIL beyond the
     accepted baseline (if it is still present), or any WARN nobody can
     explain.
   - **Workaround habits**: testers inventing off-system paths (calling each
     other instead of using offers, sharing one phone, paying "outside the
     app" as a joke that lands) — workarounds are product signal, not
     misbehavior.

4. **Teardown**: Ctrl-C the stack. Apply the reviewed retention/deletion procedure
   for each store and processor actually used, subject to incident/evidence holds.
   Muster Receipt, Buyer Collection, and scale-display image bytes follow the
   90-day-from-Receipt schedule with per-item holds; do not delete them early as a
   substitute for the reviewed retention process. Removing the throwaway local
   Postgres container/volume can destroy local database
   copies only; it does not remove identity captures, external biometrics, Smile ID,
   payment-provider, hosted staging, or other remote copies. Record what was and was
   not deleted, and never claim hosted-data deletion without processor-specific
   confirmation. Delete native test-app sessions on friends' phones if asked.

---

## 8. Hypotheses under test

| # | Hypothesis | Passes if | Kill criteria |
|---|-----------|-----------|---------------|
| H1 | **The challenge + photo handshake earns trust** — sellers accept evidence-gated pickup silence, while buyers/receivers understand that delivery requires their explicit receipt | Participants reference the challenge/photo and explicit delivery confirmation unprompted when asked why they trust the handoffs | Testers ignore or bypass the handshake, expect delivery to auto-confirm, or say they'd still call the seller to verify — trust is being carried by the relationship, not the system |
| H2 | **Untrained users complete the core loop unassisted** — intent → offer → accept → pay → handoff | ≥ 2 buyers and ≥ 1 seller finish S1–S2 with at most one hint each | Any tester needs step-by-step rescue on a core screen, or abandons a task |
| H3 | **The money ties out under real humans** — holds, settlements, refunds, and dispatches reconcile exactly | `reconcile.mjs` exits 0 modulo the accepted baseline; every WARN explained | Any FAIL beyond the baseline, any unexplained kobo, any double-charge — doctrine says this stops the test |
| H4 | **The dedicated Ops app plus its documented authenticated routes are sufficient** — one operator can observe and intervene without changing code or the database | Owner resolves S3/S4 from the dashboard; association/application/pool-account edits use the real **Runner pools** controls, and the remaining point-scoped Muster custody steps use their documented routes | An action requires a database query, code edit, undocumented endpoint, or invented UI control |
| H5 | **The system survives real-network chaos** — interruptions degrade gracefully, never corrupt | S5 games all recover; no stuck state survives its timer | Any unrecoverable run, any photoless confirm, any session crossing between testers |

Kill criteria are session-level: hitting one does not necessarily kill the
product, but it kills the assumption, and the assumption was load-bearing —
write it up the same day.

---

## Appendix — quick reference

| Thing | Where |
|-------|-------|
| Boot | `npx pnpm@9.15.4 dev:all -- --tunnel` |
| Ops dashboard | `apps/ops` with `OPS_EDGE_URL` pointing at the edge; sign in with a provisioned operator account or an existing admin's Resend magic link |
| Reconcile | `node infra/reconcile.mjs` / `--json` / `--market=Balogun` |
| Secrets | `infra/.dev.vars` (gitignored; all dev workers read it) |
| Mobile env | `apps/mobile/.env` (`EXPO_PUBLIC_EDGE_URL`, `EXPO_PUBLIC_FLW_PUBLIC_KEY`) |
| Webhook | `https://<edge-tunnel>/webhooks/transfers` → edge proxies to payments worker :8790 (no second tunnel; ADR-0026) |
| Transfer polling fallback | Payments tab → **Sync provider status** for one `sent`/`queued` row, or `POST /dispatches/sync` for stale-row bulk polling (default > 15 min). Single sync checks the existing provider transfer only—no replay, no new transfer, no attempt increment. |
| Settlement queue recovery | **Recovery** tab: one run-grouped queue for failed/pending/stale dispatches, refunds, holds, and missing execution. Buttons invoke the existing replay/sync/resolution/re-drive actions; Settlements tab → **Re-drive payments** remains available for canonical enqueue only (ADR-0029). |
| Refund resolution | Refunds tab → accept provider / allow retry / record manual completion → `POST /ops/api/admin/refunds/:id/resolution` (write-once evidence; ADR-0030) |
| Test bank | 044 Access Bank, accounts 0690000031–0690000033 |
| Test OTP | any passes; `6648` = insufficient funds |
| Normal Muster custody | Point-scoped operator routes: `GET /ops/api/runs/:runId/muster/receipt/challenge` → `POST …/receipt`; separately `GET …/collection/challenge` → `POST …/collection`; each confirmation needs its fresh challenge-bound photo |
| Runner supply and pool recipient administration | **Runner pools → Rider Associations** to create/edit/end; **Internal Applications** to approve/reject a pending evidence-bearing application; **Pools** to manage an approved active pool and its members. Select a pool → **Pool Settlement Account** → **Resolve account** → **Save account**. Association/application/pool writes require operator or admin; account resolve/save is admin-only, provider-resolved, write-once while current, and Ops-only |
| Runner referral | Eligible Internal Runner: **Account → Manage capabilities → Runner Referral Code → View code** (server issues/returns one stable self-only code). Seller: **Manage capabilities → Seller**, enter that code plus the referring Runner's Participant id, then **Open Seller** or **Save referral**. Ops reads the resulting attribution under **Participants → Seller referral**, never mints the code |
| Platform Delivery Payables | Payments → **Platform Delivery Payables** → admin **Record manual resolution**; write-once external reference + evidence + note, never a Dispatch or money edit |
| Doctrine references | ADR-0007 (settlement only), 0008 (aborts vs no-work expiry), 0020 (photo evidence), 0021 (scoping), 0022 (face auth), 0023–0026 (payments + pre-flight fixes), 0029 (durable emission + re-drive), 0030 (audited refund resolution), 0032 (statutory rights), 0033–0037 (capabilities, auctions/telemetry, Store/Reserved Goods, Muster custody/90-day evidence, and manual payables), 0038 (staging biometric diagnostics) |
