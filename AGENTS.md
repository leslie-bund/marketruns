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
- TypeScript everywhere; zod schemas shared between edge and clients in `packages/proto`, with buyer-safe schemas that omit internal supply-chain data by construction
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
apps/payments/     # provider execution/refunds/holds; target automatic weekly First/Last-Mile legs only, never synthetic manual-finance Dispatch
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
- **Postgres** owns Seller Listings, Stores, paid Cart records, Buyer Delivery Groups, Sortation/Consolidation Points, Directed Routes, Cart Paths, Delivery Legs, logical Pallets, append-only Custody Events, Runner Worksheets, finance review, auth/organization records, retention schedules, performance projections, and oversight reads. Logistics uses CRUD, never a DO per group/point/leg/pallet.
- **One Postgres, no sharding.** Domain-bundled schemas/migrations have clear owners and stable cross-domain ids; this is not permission for independent databases or ad-hoc cross-domain writes.
- **Transactional outbox** commits domain state and outgoing messages together. Queues and Cron Triggers own asynchronous/scheduled work, with idempotent consumers, retries, DLQs, and commit-before-enqueue for money. Durable checkout precedes DO deletion and supports retry without a second charge or fulfillment graph.
- **R2** holds private listing/custody/property/identity media behind authorized capture/read contracts. Retention is listing-lifetime, final-handoff-relative, point-closure-relative, or seven-day breadcrumbs as specified below; narrow lawful holds and safe account deletion apply.

## Commerce and logistics doctrine

- Seller Listings are persistent and reusable. Every seller response is a **fresh Product**; unpaid Cart release retires that Product and never restores its id, acceptance, negotiation, or retirement history. Reusing the Listing is not literal Product resurrection.
- Carts remain single-Market. Paid Carts for one Buyer may form a multi-Market Buyer Delivery Group without losing their individual financial, custody, and dispute identities.
- Each Cart independently selects its first operational local Sortation Point and a lowest-cost feasible directed path to its Buyer Delivery Group's final Consolidation Point. First Mile and its cost are seller/Pickup Location → that chosen Sortation Point by Runner or Seller self-submission. Direct and bounded-hop, acyclic multi-sortation paths are allowed; shared physical sortation is optional and requires explicit mappings and cheapest-feasible selection, never mandatory convergence.
- Every facility-to-facility movement is a Second-Mile Trip in logical Pallets containing **whole Carts only**, including Sortation → Sortation transfers. Last Mile is optional Consolidation → home.
- Path optimization uses quoted transport plus sortation handling, dwell, capacity, cutoff, and risk. OSRM geometry/distance remains mandatory where applicable but is never a straight-line-only objective or fallback.
- Replanning is permitted only under pre-pickup/no-reprice rules. It cannot rewrite custody or silently change an assigned Runner; changed work requires the explicit assignment/acceptance transition.
- There is **no buyer Runner auction**. Each Delivery Leg gives the preferred eligible Internal/Gig Runner a two-minute right of first refusal, then opens to all enabled channels for eight minutes. Networks are internal-only by default until Gig participation is explicitly enabled.
- Second/Last-Mile Route Proposals include stop sequence and map geometry. Last-Mile optimization may combine multiple Delivery Groups into one Runner Trip. Buyer UI and API schemas never expose Pallet composition, other buyers/groups, internal points, Cart Paths, allocation windows, worksheets, compensation, or internal route geometry.
- Abandonment is server-authoritative. Presence loss or a client assertion cannot rewrite assignment, custody, or money.
- Nonoperational points are excluded from new quotes and OSRM candidates, including as intermediate transfer nodes. Existing goods, custody, and quotes persist and require evidence-preserving recovery.
- There is **no designated receiver feature**. Final Handoff is to the Buyer and starts a separate 30-minute dispute clock for each Cart in the group.

## Ops network and Muster performance (target ADR-0044)

- The Ops performance map covers **all Markets, Sortation/Consolidation Points, and Directed Routes**, including sortation transfers, with point status/capacity and route state/direction. Multi-hop paths never hide or bypass nonoperational, unmapped, capacity-constrained, or cutoff-ineligible intermediate resources.
- Per-point reads separate inbound/outbound Cart and bag counts and report capacity use, average/p95 dwell, on-time dispatch, discrepancy/damage, evidence compliance, volume-days/demurrage, cost per Cart/bag, and platform logistics variance. Insufficient samples produce `null`, never fabricated zeroes or perfect scores.
- Muster remains the scoped point-operations surface and evidence source through edge authority; it does not own a parallel performance ledger. Ops aggregates retain their source records, observation windows, and denominators.
- Standalone Last-Mile customer charges, one optimized-trip Runner payable, and their platform variance remain distinct from Cart Path costs and other platform logistics variance. None creates buyer repricing, duplicate Runner payables, or synthetic sortation/Second-Mile Dispatch.

## Pricing and money doctrine (target ADR-0041)

The upfront Delivery Quote itemizes fixed First-Mile Consignment Fees + Sortation Bag Charge + Second-Mile bag/reference-weight/OSRM-route/average-normalized-eligible-runner rate + first 24 hours of Consolidation Storage + any allocated standalone Last-Mile Floor Rate + fixed-plus-bps platform margin. A server-confirmed hold for goods and the full quote is mandatory **before work**. Actual discrepancies never reprice a paid Cart, require a top-up, or reduce its charge.

Each Delivery Group receives a standalone Last-Mile customer quote, but an optimized multi-group Runner Trip pays the Runner **one Floor Rate for the whole trip**. The platform absorbs variance in either direction; neither buyers nor the Runner are repriced to make the allocations tie.

- First/Last-Mile runner obligations use canonical Settlement and automatic weekly Dispatch with per-leg idempotency, retries/DLQ, and reconciliation.
- Second-Mile Runner Worksheets record actual weight/distance/contract and require manual weekly approval; consolidation actual volume-days require manual monthly review. Neither automatically Dispatches nor reprices the buyer. Reviewed manual payment evidence is write-once.
- Sortation Partner compensation is completely outside Settlement and Dispatch through external payroll/invoices. Ops may link external references for oversight but never creates synthetic money legs.
- Seller Penalties are Ops-reviewed entries in a separate ledger, never hidden Settlement deductions, buyer charges, or logistics-variance balancing entries.
- All other money movement remains canonical Settlement → provider execution; admin review never edits amounts arbitrarily or accepts client-supplied legs. Refund ambiguity still reconciles exact provider history before retry, and statutory consumer rights survive the fast dispute pause.

## Timers and retention (target defaults; structure is doctrine)

| Clock/period | Target rule | Owner |
|---|---|---|
| Preferred-runner right of first refusal | 2 min per Delivery Leg | Logistics allocation |
| All-enabled-channel allocation | Following 8 min per Delivery Leg; no automatic lowest-price/buyer selection | Logistics allocation |
| Gig supply | Disabled/internal-only until explicitly enabled | Market/network configuration |
| OSRM route cache | Maximum 24 h; stale/unavailable route = no quote | Routing |
| Included Consolidation Storage | First 24 h in upfront quote; actual volume-days monthly manual finance | Pricing + Ops finance |
| Custody confirmation | Fresh QR or one-time short code + fresh photo; offline pending; **never auto-confirms** | Edge custody authority |
| Final dispute window | 30 min per Cart from its confirmed group Final Handoff | Settlement scheduler |
| Logistics scheduler cadence | Dispatch/final-order/payment outbox each minute; demurrage and weekly cycle evaluation every 15 min; retention sync hourly | Edge Cron Triggers |
| First/Last-Mile runner execution | Automatic weekly after canonical Settlement | Payments |
| Second-Mile Runner Worksheet | Manual weekly approval; no automatic Dispatch | Ops finance |
| Consolidation volume-days | Manual monthly review; no automatic Dispatch | Ops finance |
| Seller Listing media | Until listing deletion, subject to narrow lawful/evidence hold | Retention jobs |
| Ordinary custody evidence | 90 days after applicable Final Handoff | Retention jobs |
| Point property documents | Active lifetime + 90 days after point closure | Retention jobs |
| Runner breadcrumbs | 7 days | Retention jobs |
| Store profile-change cooling-off | Existing 120 elapsed hours unless separately revisited | Store governance |

Account deletion removes/anonymizes everything no longer required while preserving only minimized, access-restricted payment, tax, dispute, safety, custody, fraud, and legal obligations. It must not falsify history or leave retained biometric artifacts behind contrary to identity policy.

## Custody and evidence doctrine

Custody Events are append-only and Product/Cart/Pallet-aware. A challenge/code check alone is not confirmation; a photo alone is not confirmation; offline capture is pending sync, not custody. Sortation weighs and seals whole Carts while preserving reference versus actual values. Admin triage may append audited notes/corrections but cannot fabricate, backdate, replace, or actor-shift custody evidence.

Notifications use durable in-app records plus push and transactional email. **No SMS.** Buyer, Runner, Muster, and Ops response schemas are separate authorization boundaries; hiding fields only in UI is a violation.

## Scope and verification posture

Multi-Market behavior is required from the first replacement release, with local two-Market acceptance tests. The launch Market name remains TBD. Not in the target: buyer Runner auctions, legacy Muster Point Runs, designated receivers, straight-line quote fallback, logistics DO-per-object, production-data migration, sharding, automatic custody confirmation, automatic Second-Mile/consolidation Dispatch, sortation Settlement legs, or SMS notifications. Previously deferred steganographic media signing, USSD commerce flows, and user-entered ratings remain out unless separately decided.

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

This project is indexed by GitNexus as **market-runs** (6836 symbols, 19773 relationships, 300 execution flows). Use the GitNexus MCP tools to understand code, assess impact, and navigate safely.

> If any GitNexus tool warns the index is stale, run `npx gitnexus analyze` in terminal first.

## Always Do

- **MUST run impact analysis before editing any symbol.** Before modifying a function, class, or method, run `gitnexus_impact({target: "symbolName", direction: "upstream"})` and report the blast radius (direct callers, affected processes, risk level) to the user.
- **MUST run `gitnexus_detect_changes()` before committing** to verify your changes only affect expected symbols and execution flows.
- **MUST warn the user** if impact analysis returns HIGH or CRITICAL risk before proceeding with edits.
- When exploring unfamiliar code, use `gitnexus_query({query: "concept"})` to find execution flows instead of grepping. It returns process-grouped results ranked by relevance.
- When you need full context on a specific symbol — callers, callees, which execution flows it participates in — use `gitnexus_context({name: "symbolName"})`.

## When Debugging

1. `gitnexus_query({query: "<error or symptom>"})` — find execution flows related to the issue
2. `gitnexus_context({name: "<suspect function>"})` — see all callers, callees, and process participation
3. `READ gitnexus://repo/market-runs/process/{processName}` — trace the full execution flow step by step
4. For regressions: `gitnexus_detect_changes({scope: "compare", base_ref: "main"})` — see what your branch changed

## When Refactoring

- **Renaming**: MUST use `gitnexus_rename({symbol_name: "old", new_name: "new", dry_run: true})` first. Review the preview — graph edits are safe, text_search edits need manual review. Then run with `dry_run: false`.
- **Extracting/Splitting**: MUST run `gitnexus_context({name: "target"})` to see all incoming/outgoing refs, then `gitnexus_impact({target: "target", direction: "upstream"})` to find all external callers before moving code.
- After any refactor: run `gitnexus_detect_changes({scope: "all"})` to verify only expected files changed.

## Never Do

- NEVER edit a function, class, or method without first running `gitnexus_impact` on it.
- NEVER ignore HIGH or CRITICAL risk warnings from impact analysis.
- NEVER rename symbols with find-and-replace — use `gitnexus_rename` which understands the call graph.
- NEVER commit changes without running `gitnexus_detect_changes()` to check affected scope.

## Tools Quick Reference

| Tool | When to use | Command |
|------|-------------|---------|
| `query` | Find code by concept | `gitnexus_query({query: "auth validation"})` |
| `context` | 360-degree view of one symbol | `gitnexus_context({name: "validateUser"})` |
| `impact` | Blast radius before editing | `gitnexus_impact({target: "X", direction: "upstream"})` |
| `detect_changes` | Pre-commit scope check | `gitnexus_detect_changes({scope: "staged"})` |
| `rename` | Safe multi-file rename | `gitnexus_rename({symbol_name: "old", new_name: "new", dry_run: true})` |
| `cypher` | Custom graph queries | `gitnexus_cypher({query: "MATCH ..."})` |

## Impact Risk Levels

| Depth | Meaning | Action |
|-------|---------|--------|
| d=1 | WILL BREAK — direct callers/importers | MUST update these |
| d=2 | LIKELY AFFECTED — indirect deps | Should test |
| d=3 | MAY NEED TESTING — transitive | Test if critical path |

## Resources

| Resource | Use for |
|----------|---------|
| `gitnexus://repo/market-runs/context` | Codebase overview, check index freshness |
| `gitnexus://repo/market-runs/clusters` | All functional areas |
| `gitnexus://repo/market-runs/processes` | All execution flows |
| `gitnexus://repo/market-runs/process/{name}` | Step-by-step execution trace |

## Self-Check Before Finishing

Before completing any code modification task, verify:
1. `gitnexus_impact` was run for all modified symbols
2. No HIGH/CRITICAL risk warnings were ignored
3. `gitnexus_detect_changes()` confirms changes match expected scope
4. All d=1 (WILL BREAK) dependents were updated

## Keeping the Index Fresh

After committing code changes, the GitNexus index becomes stale. Re-run analyze to update it:

```bash
npx gitnexus analyze
```

If the index previously included embeddings, preserve them by adding `--embeddings`:

```bash
npx gitnexus analyze --embeddings
```

To check whether embeddings exist, inspect `.gitnexus/meta.json` — the `stats.embeddings` field shows the count (0 means no embeddings). **Running analyze without `--embeddings` will delete any previously generated embeddings.**

> Claude Code users: A PostToolUse hook handles this automatically after `git commit` and `git merge`.

## CLI

| Task | Read this skill file |
|------|---------------------|
| Understand architecture / "How does X work?" | `.claude/skills/gitnexus/gitnexus-exploring/SKILL.md` |
| Blast radius / "What breaks if I change X?" | `.claude/skills/gitnexus/gitnexus-impact-analysis/SKILL.md` |
| Trace bugs / "Why is X failing?" | `.claude/skills/gitnexus/gitnexus-debugging/SKILL.md` |
| Rename / extract / split / refactor | `.claude/skills/gitnexus/gitnexus-refactoring/SKILL.md` |
| Tools, resources, schema reference | `.claude/skills/gitnexus/gitnexus-guide/SKILL.md` |
| Index, status, clean, wiki CLI commands | `.claude/skills/gitnexus/gitnexus-cli/SKILL.md` |

<!-- gitnexus:end -->

## Project-maintained GitNexus additions

Keep custom GitNexus instructions in this section, outside the generated markers, so reindexing preserves them.

- Use GitNexus's two-phase rename workflow: review a dry run first, then apply it; manually review any text-search edits it reports.
- Before reindexing, inspect `stats.embeddings` in `.gitnexus/meta.json`. If it is nonzero, run `npx gitnexus analyze --embeddings`; otherwise use `npx gitnexus analyze`.
