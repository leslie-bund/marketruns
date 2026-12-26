# Market Runs Ops

Dedicated operator web app for live market oversight. It uses the edge's existing Better Auth accounts, sessions, roles, and `/ops/api/*` authorization; it does not maintain a second identity system.

## Operational workflows

The app provides dedicated, role-gated pages for the operations overview, live and archived runs with Trip Auction and offer-scoped Runner Operational Status oversight, dispute evidence and settlement decisions, settlement records, the double-entry ledger, payment dispatches, buyer holds, refunds and recovery, market configuration, transport policy and vocabulary, stores and catalogs, Rider Associations, Internal Runner Applications, runner-pool membership, provider-resolved Pool Settlement Accounts, read-only Runner Contributions, participant capability admission, Mobility Verification and reputation, archived records, append-only operator audit events, Durable Object telemetry and live event observation, and final device-reset decisions.

List filters and inspectors use the existing authenticated edge reads. Administrative writes use the existing audited endpoints; settlement remains the only money decision, and the app never creates ad-hoc transfers or edits ledger entries. Empty, loading, and failed read states are shown explicitly rather than replaced with demo data.

## ADR-0033–0037 operational controls

- **Participants** exposes capability admission/history/suspension, conditional Mobility Verification, and write-once Seller referral attribution. Gig Runner activation does not require an association or pool. Internal Runner work requires a verified Participant, a reviewed application with evidence, a contracted Rider Association, an approved active pool, and a current Pool Settlement Account.
- **Biometric diagnostics** (admin-only, staging/development) starts one consented sign-in/recovery comparison using a manually entered participant ID. It shows source images and exact model inputs for ten minutes, retains numeric/status history for seven days, supports early image deletion, and never exposes public image URLs or an eligible-participant picker (ADR-0038).
- **Stores & catalog** manages a searchable, paginated global Shop Item dictionary, Reserved Goods classes/mappings/clearances, and Store profile revisions. Reserved Goods mappings select existing global dictionary entries through a server-paginated five-item search; free-form names are rejected. Initial Store activation is immediate with an active Shop Item. Revision approval stays closed until 120 elapsed hours after the latest submission; resubmission restarts that wait, and existing Run snapshots do not change.
- **Runner pools** keeps the existing minimal pool/membership UI. Rider Association/application administration and Pool Settlement Account resolve-then-save use the authenticated `/ops/api/rider-associations`, `/ops/api/internal-runner-applications`, and `/ops/api/runner-pools/:poolId/settlement-account` routes; the account write is admin-only. `/ops/api/runner-contributions?runnerId=…&poolId=…` provides read-only per-Runner attribution. Pool banking is Ops-only and must not appear in participant, auction-offer, notification, or other participant responses.
- **Runner Contracts** is the dedicated register for effective-dated First-Mile Consignment Fees, normalized Second-Mile rates, and Last-Mile Floor Rates. It provides Market/channel/leg/status filters, commercial-alignment alerts, a searchable paged Runner Pool member selector, and admin-only create, edit, duplicate, and retire actions through `/ops/api/logistics/runner-contracts`. It is the single Runner Contract management surface; Logistics → Configuration retains Bag Categories, Network Points, Directed Routes, and Seller Penalty review.
- **Logistics → Configuration → Network Points** is the single Ops point-management surface. It creates and updates Sortation and Consolidation Points with coordinates, capacity, Market mappings, optional Organization binding, and Consolidation storage inputs through the audited `/ops/api/logistics/points` contract; new Points start pending verification. The Markets page does not render a second Muster Points manager and instead links to this configuration tab. Configuration generates record IDs and uses searchable, paged Store seller, Market, Point, and discrepancy selectors for operational references. Market and Network Point map click/drag selections normalize latitude and longitude to four decimal places. Directed Routes are created from a current OSRM response with a map, road distance, duration, and cache expiry; operators do not enter GeoJSON or routing measurements manually. Legacy `/ops/api/admin/muster/*` routes remain available for existing Muster custody and measurement records.
- **Runs** shows private auction/operational status without recipient bank details, mid-Run Presence/battery risk alerts, Muster custody and measurement evidence, and collection reminders/escalation. Risk alerts never automatically reassign a Run or change Settlement. The minimal UI records measurements and global-admin custody exceptions; normal Muster Receipt and Buyer Collection use the authenticated point-scoped `/ops/api/runs/:runId/muster` challenge/confirmation routes with fresh bound photos and never auto-confirm.
- **Payments → Platform Delivery Payables** lists the explicit unpaid/resolved manual obligations created by platform-funded Muster Settlement. They are not provider Dispatch rows and do not auto-debit Flutterwave. Only an admin can record manual resolution, with a write-once external reference, evidence reference, and note; amount, recipient, and Settlement edits are rejected. An unpaid manual payable does not by itself hold buyer funds after the actual provider obligations pass the release guard.

Muster Receipt, Buyer Collection, and scale-display images are private evidence retained for 90 days from Muster Point Receipt, including later captures. Documented incident/legal holds pause deletion for the specific item; release restores the existing deadline, and scheduled cleanup retains metadata after deleting bytes. These controls are implemented in the current code, but this README does not claim deployment, native-device background telemetry, retention cleanup, or live staging verification.

## Local development

From the repository root:

```bash
pnpm --filter @market-runs/ops install
pnpm --filter @market-runs/ops dev
```

The app listens on port `7100`. Create `apps/ops/.env.local` with `OPS_EDGE_URL` pointing at the edge environment to use. If unset, Vite proxies to `http://localhost:8787`.

```text
OPS_EDGE_URL=https://market-runs-edge-staging.leslie-bund.workers.dev
```

Use an operator account provisioned through the controlled ops CLI. The staging administrator is `founder@marketruns.org`; its password is read from the local staging secrets and must not be committed.

## Admin magic links

Existing admins can choose **Email me a sign-in link** instead of using a password. Better Auth creates a ten-minute, single-use token; edge delivers it through Resend only when the address belongs to an existing ops admin. Unknown addresses, viewers, and operators receive the same generic UI response without an email, and magic-link self-registration is disabled. A redeemed link proves email ownership and supersedes the bootstrap-password change gate.

Set `RESEND_API_KEY` as an edge secret, `RESEND_FROM_EMAIL` to the verified sender, and `OPS_DASHBOARD_URL` to the public dedicated-app origin. The sender and key must also remain configured on notifications for participant delivery. The dedicated Worker rewrites Better Auth's verification redirect back to its own origin.

## Market onboarding

Operators and administrators can choose **Onboard market** to create a market through the existing authenticated `POST /ops/api/markets` route. Click the map or drag its marker to set the center, then use the numeric field or slider to set the geofence radius. Latitude and longitude inputs provide a keyboard-accessible alternative and remain usable if map tiles are unavailable. New markets use the registry's 08:00–18:00 hours, an eight-hour close window, and the existing launch rate and settlement defaults; exchange and muster points start empty.

The map uses Leaflet with OpenStreetMap tiles and retains the required OpenStreetMap attribution. Loading the interactive map therefore requires network access to the public OpenStreetMap tile service.

## Checks

```bash
pnpm --filter @market-runs/ops typecheck
pnpm --filter @market-runs/ops lint
pnpm --filter @market-runs/ops build
```

## Deployment

The Worker serves the static React build and proxies `/ops/*` to `EDGE_ORIGIN`, keeping Better Auth cookies same-origin. The Vite development server provides the equivalent local proxy. Staging uses a Cloudflare service binding to `market-runs-edge-staging`; Worker-to-Worker HTTP fetches over the same account's `workers.dev` hostnames are not supported. `run_worker_first` ensures the SPA fallback cannot intercept API requests.

```bash
pnpm --filter @market-runs/ops build
pnpm exec wrangler deploy --config apps/ops/wrangler.toml --env staging
```

The staging target is `market-runs-ops-staging`, with `ops.marketruns.org` configured as a Cloudflare Custom Domain and `workers_dev = true` retaining the preview hostname. Cloudflare creates the DNS record and certificate automatically when `marketruns.org` is an active zone in the same account. If the domain is registered elsewhere, first add the zone to Cloudflare and delegate its nameservers; do not manually CNAME the hostname to `workers.dev`. The old embedded edge console has been removed.
