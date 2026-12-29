# Market Runs Ops

Dedicated operator web app for live market oversight. It uses the edge's existing Better Auth accounts, sessions, roles, and `/ops/api/*` authorization; it does not maintain a second identity system.

## Operational workflows

The app provides role-gated pages for final-order overview, disputes, Settlements, the double-entry ledger, payment Dispatch and recovery, Markets, Stores and catalogs, Runner governance, logistics configuration and performance, archive-queue receipts, append-only audit events, service health, and access recovery.

List filters and inspectors use authenticated edge reads. Administrative writes use audited endpoints; canonical Settlement remains the money authority, and the app never creates ad-hoc transfers or edits ledger entries. Empty, loading, and failed read states are shown explicitly rather than replaced with demo data.

## Replacement operational controls

- **Participants** exposes capability admission/history/suspension, conditional Mobility Verification, and write-once Seller referral attribution. Internal Runner work requires a verified Participant, reviewed application, contracted Rider Association, approved active pool, and current Pool Settlement Account.
- **Biometric diagnostics** (admin-only, staging/development) starts one consented sign-in/recovery comparison using a manually entered Participant id. It never exposes public image URLs or an eligible-Participant picker.
- **Stores & catalog** manages the global Shop Item dictionary, Reserved Goods, and Store profile revisions. Revision approval remains closed until 120 elapsed hours after the latest submission.
- **Runner pools and Contracts** manage effective-dated First-Mile Consignment Fees, normalized Second-Mile rates and capacities, and Last-Mile Floor Rates. Historical Contracts remain readable and can be retired without rewriting accepted Trips. Pool banking remains Ops-only.
- **Logistics → Configuration → Network Points** is the single Ops point-management surface. Configuration also manages Route Restrictions, Market Pallet limits, Bag Categories, dispatch windows, and Seller Penalties. Routes are derived from fresh OSRM results; there is no preconfigured Directed Route editor.
- **Finance** separates weekly First/Last-Mile Runner execution, same-day fixed whole-trip Second-Mile execution, monthly Consolidation review with write-once external payment evidence, external Sortation compensation, and separate Seller Penalties. A Second-Mile discrepancy holds only its Trip until reviewed.
- **Archive** monitors actual Product, Intent, and Cart queue receipts. Replacement logistics reads use domain-owned Postgres records rather than legacy Run snapshots.

Custody evidence is private and ordinarily retained for 90 days after the applicable Final Handoff. Documented incident/legal holds pause deletion for the specific item; release restores the existing deadline. These controls are implemented locally; deployment, native-device background telemetry, production retention cleanup, and live staging verification require separate evidence.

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
