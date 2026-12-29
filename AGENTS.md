# AGENTS.md — Market Runs

Market Runs is a multi-market errand marketplace for Nigeria: buyers accept fresh, accept-once Products from persistent Seller Listings into paid single-Market Carts; Buyer Delivery Groups coordinate those Carts through First-Mile, Second-Mile, and optional Last-Mile logistics with evidence-gated custody.

**ADR-0039 through ADR-0045 record the confirmed replacement target. They do not mean the replacement has been implemented, deployed, or live-verified.** The repository contains legacy auction/Muster Point implementation and may also contain in-progress replacement work; neither code presence nor tests alone establish deployment. The overhaul is a full replacement with **no production-data migration**; do not describe legacy code, endpoints, database records, or tests as evidence of the target architecture.

## Read these first — they are the source of truth

- `GLOSSARY.md` — the target domain language. Use these exact terms in code (types, tables, events). If a concept isn't in the glossary, it isn't in the target system.
- `docs/adr/0001`–`0045` — every significant decision and *why*. ADR-0039–0045 govern the replacement; older ADRs retain their history and explicit supersession notes. Do not "fix" anything an ADR records as deliberate without flagging it to the human.
- `docs/runbooks/logistics-overhaul-local-rehearsal.md` — the target two-Market local acceptance rehearsal, gated on an aligned replacement build.
- `docs/runbooks/` — other runbooks describe the legacy implementation unless their headers say otherwise. Keep every runbook accurate against the build it names; never substitute legacy success for replacement acceptance.

If you change anything these documents describe, update them in the same change.

## Target stack (ADR-0039–0045)

- Cloudflare Workers, Queues, R2, and Cron Triggers; ProductDO and CartDO remain for serialized live commerce concurrency, but logistics is not DO-per-object and timers are not restricted to DO alarms
- **One unsharded Postgres** on Neon via Hyperdrive — system of record and ledger, never D1 for money — with schemas/migrations bundled by owning domain and a transactional outbox
- **Selective serverless Redis** for bounded-staleness display/observability caches and distributed rate limits — with epoch invalidation, request coalescing, origin-fill budgets, and fresh Postgres authorization for every mutation. Redis holds derived ephemeral state only (ADR-0045)
- TypeScript everywhere; zod schemas shared between edge and clients in `packages/proto`, with buyer-safe schemas that expose only the explicit checkout Sortation choice and omit internal supply-chain execution data by construction
- Expo React Native remains the single Participant client; one new Next.js Muster operator app with its own BFF and Better Auth Organizations/point roles is the target point-operations surface; the existing dedicated Ops app remains
- Payments and KYC vendors behind internal abstractions (ADR-0009); vendor names never appear in the domain model
- OSRM self-hosted for quotes and runner route proposals; results cached for at most 24 hours, and unavailable/expired routing means **no quote**, never a straight-line/static fallback
- Vitest + `@cloudflare/vitest-pool-workers`; replacement acceptance includes local two-Market scenarios

## Repository layout and replacement boundary

The directories below describe the current/legacy layout and target additions. An entry's presence is not proof of target alignment or deployment:

```
packages/domain/   # current pure settlement/pricing/matching/timer/reputation logic; replacement keeps money and quote decisions pure
packages/proto/    # wire schemas; replacement adds separate buyer-safe, runner, Muster, and Ops contracts
packages/redis/    # ephemeral Redis cache/rate-limit adapters; epoch invalidation and stampede protection (ADR-0045)
apps/edge/         # domain authority; current legacy Hono app/five DOs/operator APIs, target ProductDO+CartDO and Postgres logistics commands/reads
apps/archive/      # current retirement/history consumer; replacement durable logistics reads move to domain-owned Postgres and outbox consumers
apps/identity/     # current hybrid biometric worker; target augments canonical Participants through Better Auth without replacing HMAC/device/fresh-face controls
apps/biometrics/   # private identity-only ArcFace/MiniFASNet service; no mobile route or capture persistence (ADR-0027)
apps/payments/     # provider execution/refunds/holds; target weekly First/Last-Mile and same-day Second-Mile execution, never synthetic manual-finance Dispatch
apps/mobile/       # Expo Participant app; target hides internal supply chain and links Muster camera confirmation without requesting media-library access
apps/muster/       # target Next.js Muster operator app + BFF, Better Auth Organizations/point roles, linked camera operations through edge authority
apps/ops/          # existing React + Vite global Ops app; target gains mapped logistics network, finance, and monitoring
apps/site/         # Next.js brand/early-access/admin site; not the Muster operator app
infra/             # current legacy configs/dev stack/OSRM; target domain-bundled migrations and clean replacement provisioning supersede centralized migration assumptions
```

The target Muster app is a **new Next.js application with its own BFF**, not `apps/site` and not the existing `apps/ops`. Better Auth Organizations and point roles authorize Muster staff, while edge remains the authority for network state, custody, quotes, and money. Linked mobile camera confirmation supplies fresh evidence; the BFF cannot confirm custody independently.

## Participant auth (target ADR-0043)

Better Auth augments each canonical Participant with email/password, email magic link, Google, and Apple sign-in. All methods resolve to the same Participant id and the edge's existing `resolveParticipant` seam; HMAC bearer verification and Participant-bound device keys remain the marketplace contract. Sessions rotate on authentication and security/device transitions.

Account/Profile onboarding precedes post-onboarding Smile ID identity verification. Credential/social sign-in alone does not satisfy KYC. Profile and Legal Identity are separate. Trusted-device addition and recovery require fresh local liveness plus Participant-specific 1:1 face comparison; email, social sign-in, password, or Ops assertion alone is insufficient. Current Consumer Policy Acceptance remains a separate affirmative transaction gate.

## Target state mapping (ADR-0039, 0040, 0042, 0044)

- **ProductDO** per fresh Product: negotiation, accept-once, retirement. **CartDO** per buyer per Market: shared pre-payment deadline and checkout concurrency. Their live state may be deleted only after checkout and its outbox effects are durable.
- **Postgres** owns Seller Listings, Stores, paid Cart records, Buyer Delivery Groups, Sortation/Consolidation Points, Route Restrictions, Quoted Delivery Plans, Execution Plans, Cart Paths, Delivery Legs, logical Pallets, append-only Custody Events, Runner Contracts/Worksheets, finance review, auth/organization records, retention schedules, performance projections, and oversight reads. Logistics uses CRUD, never a DO per group/point/leg/pallet.
- **One Postgres, no sharding.** Domain-bundled schemas/migrations have clear owners and stable cross-domain ids; this is not permission for independent databases or ad-hoc cross-domain writes.
- **Transactional outbox** commits domain state and outgoing messages together. Queues and Cron Triggers own asynchronous/scheduled work, with idempotent consumers, retries, DLQs, and commit-before-enqueue for money. Durable checkout precedes DO deletion and supports retry without a second charge or fulfillment graph.
- **R2** holds private listing/custody/property/identity media behind authorized capture/read contracts. Retention is listing-lifetime, final-handoff-relative, point-closure-relative, or seven-day breadcrumbs as specified below; narrow lawful holds and safe account deletion apply.

## Commerce and logistics doctrine

- Seller Listings are persistent and reusable. Every seller response is a **fresh Product**; unpaid Cart release retires that Product and never restores its id, acceptance, negotiation, or retirement history. Reusing the Listing is not literal Product resurrection.
- Carts remain single-Market. Paid Carts for one Buyer may form a multi-Market Buyer Delivery Group without losing their individual financial, custody, and dispute identities.
- Single-Market checkout selects an operational local Sortation Point automatically. Multi-Market checkout offers the buyer Sortation A/B convergence plus nearest-Consolidation collection or home delivery, with a charge and ETA range for each choice. First Mile remains seller/Pickup Location → the applicable local Sortation Point by Runner or Seller self-submission.
- The immutable Quoted Delivery Plan is separate from the versioned Execution Plan. Muster may coordinate routine post-checkout replanning until final Consolidation without repricing, rewriting custody, or silently changing an assigned Runner. Ordinary revisions end at Runner assignment.
- Connectivity derives from eligible points and optional Ops Route Restrictions, never mandatory advance route provisioning. OSRM geometry/distance remains mandatory where applicable with no straight-line/static fallback.
- A Second-Mile Runner Trip may execute multiple facility-to-facility Delivery Legs in logical Pallets containing **whole Carts only**. Per-stop manifests record loading, unloading, and through-Carts; weight and volume capacity apply to every segment. Multi-Market trips have at most three destination stops; single-Market trips may visit each eligible local Sortation Point once before final Consolidation.
- Market-configured Pallet readiness triggers automatic sitewide routing/offers. Ready Pallets anchor capacity-compatible, OSRM-proximate multi-stop combinations. Market close automatically releases every remaining full or partial Pallet in that Market; unready Pallets in open Markets remain waiting.
- There is **no buyer Runner auction**. First-Mile legs and complete Second/Last-Mile Runner Trips give the preferred eligible Internal/Gig Runner a two-minute right of first refusal, then open to all enabled channels for eight minutes. Networks are internal-only by default until Gig participation is explicitly enabled.
- Second/Last-Mile Route Proposals include stop sequence, manifests, and map geometry. Last-Mile optimization may combine multiple Delivery Groups into one Runner Trip. Buyer tracking exposes only high-level status and ETA; the narrow Sortation checkout choice does not expose Pallet composition, other buyers/groups, Execution Plan changes, internal operations, allocation windows, worksheets, compensation, or internal route geometry.
- Abandonment is server-authoritative. Presence loss or a client assertion cannot rewrite assignment, custody, or money.
- Nonoperational points are excluded from new quotes and OSRM candidates, including as intermediate transfer nodes. Existing goods, custody, and quotes persist and require evidence-preserving recovery.
- There is **no designated receiver feature**. Final Handoff is to the Buyer and starts a separate 30-minute dispute clock for each Cart in the group.

## Ops network and Muster performance (target ADR-0044)

- The Ops performance map covers **all Markets, Sortation/Consolidation Points, Route Restrictions, and actual/proposed routes**, including sortation transfers, with point status/capacity and route state/direction. Multi-hop paths never hide or bypass nonoperational, unmapped, capacity-constrained, or cutoff-ineligible intermediate resources.
- Per-point reads separate inbound/outbound Cart and bag counts and report capacity use, average/p95 dwell, on-time dispatch, discrepancy/damage, evidence compliance, volume-days/demurrage, cost per Cart/bag, and platform logistics variance. Insufficient samples produce `null`, never fabricated zeroes or perfect scores.
- Muster remains the scoped point-operations surface and evidence source through edge authority; it does not own a parallel performance ledger. Ops aggregates retain their source records, observation windows, and denominators.
- Standalone Last-Mile customer charges, one optimized-trip Runner payable, and their platform variance remain distinct from Second-Mile trip/point costs and other platform logistics variance. None creates buyer repricing, duplicate Runner payables, or synthetic sortation Dispatch. Accepted Second-Mile whole-trip payables use same-day Dispatch.

## Pricing and money doctrine (target ADR-0041)

The upfront Delivery Quote itemizes fixed First-Mile Consignment Fees + Sortation Bag Charge + Second-Mile bag/reference-weight/OSRM-route/average-normalized-eligible-runner rate + first 24 hours of Consolidation Storage + any allocated standalone Last-Mile Floor Rate + fixed-plus-bps platform margin. A server-confirmed hold for goods and the full quote is mandatory **before work**. Actual discrepancies never reprice a paid Cart, require a top-up, or reduce its charge.

Each Delivery Group receives a standalone Last-Mile customer quote, but an optimized multi-group Runner Trip pays the Runner **one Floor Rate for the whole trip**. The platform absorbs variance in either direction; neither buyers nor the Runner are repriced to make the allocations tie.

- First/Last-Mile Runner obligations use canonical Settlement and automatic weekly Dispatch with per-leg idempotency, retries/DLQ, and reconciliation.
- A published Second-Mile offer snapshots a fixed whole-trip payable from the route estimate and normalized average of active eligible Runner Contracts. Contracts are versioned, effective-dated, historically visible, and inactivatable without rewriting existing snapshots.
- Evidence-valid Second-Mile Runner Trips use canonical Settlement and individual same-day Dispatch. Runner Worksheets preserve actual weight/volume/distance/route and contract terms for discrepancy review and Platform Logistics Variance without changing the accepted payable or buyer quote. Only the discrepancy-affected trip waits for manual review.
- Consolidation actual volume-days require manual monthly review with write-once payment evidence and no automatic Dispatch or buyer repricing.
- Sortation Partner compensation is completely outside Settlement and Dispatch through external payroll/invoices. Ops may link external references for oversight but never creates synthetic money legs.
- Seller Penalties are Ops-reviewed entries in a separate ledger, never hidden Settlement deductions, buyer charges, or logistics-variance balancing entries.
- All other money movement remains canonical Settlement → provider execution; admin review never edits amounts arbitrarily or accepts client-supplied legs. Refund ambiguity still reconciles exact provider history before retry, and statutory consumer rights survive the fast dispute pause.

## Timers and retention (target defaults; structure is doctrine)

| Clock/period | Target rule | Owner |
|---|---|---|
| Preferred-runner right of first refusal | 2 min per First-Mile Delivery Leg or complete Second/Last-Mile Runner Trip | Logistics allocation |
| All-enabled-channel allocation | Following 8 min per offered leg/trip; no automatic lowest-price/buyer selection | Logistics allocation |
| Gig supply | Disabled/internal-only until explicitly enabled | Market/network configuration |
| OSRM route cache | Maximum 24 h; stale/unavailable route = no quote | Routing |
| Included Consolidation Storage | First 24 h in upfront quote; actual volume-days monthly manual finance | Pricing + Ops finance |
| Custody confirmation | Fresh QR or one-time short code + fresh photo; offline pending; **never auto-confirms** | Edge custody authority |
| Final dispute window | 30 min per Cart from its confirmed group Final Handoff | Settlement scheduler |
| Logistics scheduler cadence | Dispatch/final-order/payment outbox each minute; demurrage and weekly cycle evaluation every 15 min; retention sync hourly | Edge Cron Triggers |
| First/Last-Mile runner execution | Automatic weekly after canonical Settlement | Payments |
| Second-Mile Runner payment | Individual same-day Dispatch after valid completion; discrepancy-affected trips enter manual review | Payments + Ops finance |
| Consolidation volume-days | Manual monthly review; no automatic Dispatch | Ops finance |
| Seller Listing media | Until listing deletion, subject to narrow lawful/evidence hold | Retention jobs |
| Ordinary custody evidence | 90 days after applicable Final Handoff | Retention jobs |
| Point property documents | Active lifetime + 90 days after point closure | Retention jobs |
| Runner breadcrumbs | 7 days | Retention jobs |
| Store profile-change cooling-off | Existing 120 elapsed hours unless separately revisited | Store governance |

Account deletion removes/anonymizes everything no longer required while preserving only minimized, access-restricted payment, tax, dispute, safety, custody, fraud, and legal obligations. It must not falsify history or leave retained biometric artifacts behind contrary to identity policy.

## Custody and evidence doctrine

Custody Events are append-only and Product/Cart/Pallet-aware. A challenge/code check alone is not confirmation; a photo alone is not confirmation; offline capture is pending sync, not custody. Sortation weighs and seals whole Carts while preserving reference versus actual values. Every multi-stop exchange has explicit per-Cart load/unload/through manifests, and only the affected Carts change custody. Admin triage may append audited notes/corrections but cannot fabricate, backdate, replace, or actor-shift custody evidence.

Notifications use durable in-app records plus push and transactional email. **No SMS.** Buyer, Runner, Muster, and Ops response schemas are separate authorization boundaries; hiding fields only in UI is a violation.

## Scope and verification posture

Multi-Market behavior is required from the first replacement release, with local two-Market acceptance tests. The launch Market name remains TBD. Not in the target: buyer Runner auctions, legacy Muster Point Runs, designated receivers, straight-line quote fallback, logistics DO-per-object, production-data migration, sharding, automatic custody confirmation, automatic consolidation Dispatch, sortation Settlement legs, or SMS notifications. Previously deferred steganographic media signing, USSD commerce flows, and user-entered ratings remain out unless separately decided.

The legacy `pnpm dev:all` rig and `first-live-test.md` do not establish ADR-0039–0045 acceptance unless specifically replaced and validated against every target requirement. Use `docs/runbooks/logistics-overhaul-local-rehearsal.md`; missing replacement controls are NOT TESTED, never permission to substitute the old auction/Muster flow. Legacy staging deployment docs remain scoped to the old architecture until rewritten for the replacement, and no production migration is authorized.

**Routine automated tests and rehearsals use local Postgres or an isolated local rehearsal database** (`market_runs_test` / `market_runs_rehearsal_*`). Never point routine test or rehearsal commands at staging or production. ADR-0045 Redis integration measurements may also use the explicitly dedicated, empty Neon Redis rehearsal with synthetic data through targeted commands and ignored credentials; the previous Neon account is excluded. Staging database access is limited to explicit provisioning/migrations, read-only go/no-go and reconciliation checks, and separately authorized live staging rehearsals; it is never a substitute for local verification.

**Edge test execution rule:** the single shared-runtime edge command encounters the existing `workerd` V8 heap limit, so run the complete suite with each file in a fresh process. Do not repeatedly retry the shared command and lose time to the same crash:

```bash
set -e
for file in apps/edge/test/*.test.ts; do
  pnpm --filter @market-runs/edge exec vitest run "${file#apps/edge/}"
done
```

## Open inputs (ask the human, do not guess)

- Launch Market name; multi-Market support does not choose it.
- Replacement provisioning/cutover plan and aligned application/schema deployment. The old staging wizard/checker approves only the legacy architecture and must not be represented as replacement go/no-go.
- Credentials/resources: Neon connection string, Upstash Redis REST credentials and rate-limit HMAC secret, payment/KYC vendor keys, Smile ID and private biometrics configuration, private R2 bindings, Resend/push configuration, and Better Auth Google/Apple/email credentials as applicable. Never commit secrets; use the established ignored local files and deployed secret managers.
- Legal/privacy/contract review for the new quote components, external partner compensation, Seller Penalties, retention, biometric/account-deletion obligations, and current Consumer Policy.

<!-- gitnexus:start -->
# GitNexus — Code Intelligence

This project is indexed by GitNexus as **marketruns** (23666 symbols, 71916 relationships, 582 execution flows).

> Index stale? Run `node .gitnexus/run.cjs analyze --index-only` from the project root — it auto-selects an available runner. No `.gitnexus/run.cjs` yet? Bootstrap with `npx`, `bunx`, or `pnpm dlx` — e.g. `bunx gitnexus@latest analyze` (npm 11 npx crash; #1939).

## Always Do

- **MUST run impact before editing.** Use `impact({target: "symbolName", direction: "upstream"})` or `node .gitnexus/run.cjs impact "symbolName" --direction upstream --repo .`; report callers, processes, and risk. Never substitute grep for graph analysis.
- **MUST analyze graph changes before committing.** Use `detect_changes({scope: "all"})` (MCP) or `node .gitnexus/run.cjs detect-changes --scope all --repo .` (CLI fallback). `partial: true` or `truncated: true` is not a clean check — a zero means unseen, not unaffected; re-run it. For regression review: `detect_changes({scope: "compare", base_ref: "main"})` or `node .gitnexus/run.cjs detect-changes --scope compare --base-ref "main" --repo .`.
- MUST warn on HIGH/CRITICAL `risk` pre-edit; never use `riskSharedAxes` to waive a HIGH/CRITICAL `risk` warning. Compare File/symbol: MCP File omits axes; Graph-RAG expands File.
- **MUST treat `risk: UNKNOWN` as unresolved, not as low.** An empty caller set is not evidence the symbol is unused — it can also mean the callers are not resolvable by the index (plain-object property access, dynamic dispatch, cross-language calls). `impact` pairs `UNKNOWN` with a `riskNote` saying so. Confirm with a text search before treating the symbol as safe to change or delete; do not proceed on the strength of a zero.
- **MUST use `query({search_query: "concept"})` for concepts/flows, `context({name: "symbolName"})` for a named symbol, or `impact` for blast radius, on read-only callers, dependencies, imports, or execution flow.** Graph first; text search only for empty/`UNKNOWN`/literals.
- For security review, `explain({target: "fileOrSymbol"})` lists taint findings (source→sink flows; needs `analyze --pdg`).

## Never Do

- NEVER edit a function, class, or method before MCP/CLI impact analysis.
- NEVER ignore HIGH or CRITICAL risk warnings from impact analysis, and never read `UNKNOWN` as an all-clear — it means the walk could not answer, which is the one verdict that requires confirming by other means.
- NEVER rename symbols with find-and-replace — use `rename` which understands the call graph.
- NEVER commit before MCP/CLI graph change analysis.

## Resources

| Resource | Use for |
| --- | --- |
| `gitnexus://repo/marketruns/context` | Codebase overview, check index freshness |
| `gitnexus://repo/marketruns/clusters` | All functional areas |
| `gitnexus://repo/marketruns/processes` | All execution flows |
| `gitnexus://repo/marketruns/process/{name}` | Step-by-step execution trace |

## CLI

| Task | Read this skill file |
| --- | --- |
| Understand architecture / "How does X work?" | `.claude/skills/gitnexus-exploring/SKILL.md` |
| Blast radius / "What breaks if I change X?" | `.claude/skills/gitnexus-impact-analysis/SKILL.md` |
| Trace bugs / "Why is X failing?" | `.claude/skills/gitnexus-debugging/SKILL.md` |
| Rename / extract / split / refactor | `.claude/skills/gitnexus-refactoring/SKILL.md` |
| Tools, resources, schema reference | `.claude/skills/gitnexus-guide/SKILL.md` |
| Index, status, clean, wiki CLI commands | `.claude/skills/gitnexus-cli/SKILL.md` |

<!-- gitnexus:end -->

## Project-maintained GitNexus additions

Keep custom GitNexus instructions in this section, outside the generated markers, so reindexing preserves them.

- Use GitNexus's two-phase rename workflow: review a dry run first, then apply it; manually review any text-search edits it reports.
- Before reindexing, inspect `stats.embeddings` in `.gitnexus/meta.json`. If it is nonzero, run `npx gitnexus analyze --embeddings`; otherwise use `npx gitnexus analyze`.
