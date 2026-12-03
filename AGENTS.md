# AGENTS.md — Market Runs

An on-demand errand marketplace for Nigeria: buyers post intents, sellers respond with ephemeral offers, one runner aggregates a buyer's cart into a single trip with QR-challenge handoffs, and a settlement function releases payment at trip close.

## Read these first — they are the source of truth

- `GLOSSARY.md` — the domain language. Use these exact terms in code (types, tables, events). If a concept isn't in the glossary, it isn't in the system.
- `docs/adr/0001`–`0037` — every significant decision and *why*. Do not "fix" anything an ADR records as deliberate without flagging it to the human.
- `docs/runbooks/` — operational runbooks (e.g. `first-live-test.md` for real-human test sessions). Keep them accurate against the code; they are followable-cold documents.

If you change anything these documents describe, update them in the same change.

## Stack (settled — ADR-0010, 0011, 0012)

- Cloudflare Workers + Durable Objects (WebSocket hibernation, DO alarms for all timers), Queues, R2, Cron Triggers
- Postgres on Neon via Hyperdrive, Drizzle migrations — the system of record, **ledger included; never D1 for money**
- TypeScript everywhere; zod schemas shared between edge and mobile in `packages/proto`
- Expo React Native single client, three roles (buyer/seller/runner), camera-only capture (never request media-library permissions)
- Payments and KYC vendors behind internal abstractions (ADR-0009); vendor names never appear in the domain model
- Routing: OSRM self-hosted, called at checkout, result cached in the RunDO (local dev points `OSRM_BASE_URL` at the free public demo server — see infra/osrm/README.md)
- Tests: Vitest + `@cloudflare/vitest-pool-workers`

## Repo layout

```
packages/domain/   # settlement function, canonical settlement→payment projection, matching, floor rate, timer rules, reputation, ops-health gate — PURE, no platform imports
packages/proto/    # zod schemas for every WS/HTTP message, incl. archive events and admin oversight schemas
apps/edge/         # Hono app (app/ routes + auth middleware), operator JSON API + Better Auth (ops-console/: archive-proxy, identity-admin device-reset queue, markets-admin + vocabulary moderation; config/markets.ts), the five DOs (do/), each folder a barrel; no embedded HTML
apps/archive/      # Queue consumer: retirement snapshots → Postgres/R2, then commit-before-enqueue settlement payment emission + retries/DLQ (ADR-0029); reputation read path + /admin/* oversight read endpoints
apps/identity/     # passwordless auth worker (port 8789): proof-bound hybrid face enrollment, local 1:1 login/recovery, HMAC sessions, device keys, encrypted embeddings + Smile ID providerRef (ADR-0022, 0027)
apps/biometrics/   # private Dockerized Node ONNX service (port 8791): ArcFace embeddings + MiniFASNet liveness; identity-only bearer access, no mobile route or capture persistence (ADR-0027)
apps/payments/     # payment worker (port 8790): consumes payment.dispatch-requested, authorizes against durable settlements, executes provider legs via PaymentDispatcher with per-leg idempotency + DLQ, settlement re-drive + /ops Payments tab (ADR-0023, 0029); FlutterwaveDispatcher in src/flutterwave/ behind PAYMENT_DISPATCHER (ADR-0024); buyer collection — /payments/charges/confirm server-side verify, payment_holds, the refund rail (payment.refund-requested; card via provider, non-card → refund-manual), seller/Gig Runner Payout Accounts, Ops-only Pool Settlement Accounts, and manual Platform Delivery Payables (ADR-0025, 0037)
apps/mobile/       # Expo app — src/api (wire client barrel + cart-state store for edge-issued ids), src/features/{buyer,seller,runner,run,identity} (role hooks, shared run/trip surface, native Smile ID enrollment, barrels), src/ui (theme/styles/layout/controls/format barrel)
apps/ops/          # dedicated React + Vite operator app at ops.marketruns.org; Better Auth password/admin magic links via same-origin /ops proxy and staging edge service binding
apps/site/         # Next.js brand site + early-access registration (Drizzle/Postgres, Resend Audience + React Email confirmation); Better Auth admin portal with visitor registrations, threaded rich-text inbox replies with attachments, and admin-only inbound attachment downloads; Resend inbound webhook (POST /api/webhooks/resend, svix-verified) receives the Smile ID lead-pipeline email
infra/             # wrangler configs, Drizzle migrations, dev-all.sh one-command demo stack + seed-demo.mjs (dev-servers.sh underneath), OSRM deploy
```

Auth flows through one seam: `apps/edge/src/app/middleware/participant.ts` resolves
the caller; routes guard with role middleware. Real auth has landed **partially**
(ADR-0022): `resolveParticipant` now also accepts `Authorization: Bearer` sessions
issued by `apps/identity` (source `"session"`, verified locally — no round trip),
while header mode is retained for dev. ADR-0015's promise held: only
`resolveParticipant` changed.

## State mapping (ADR-0010)

Every concept has exactly one home. Live/ephemeral state → Durable Objects: **MarketDO** (per market zone: intents, store registry + item vocabulary, member list, matching, open/close gate, trip auction), **ProductDO** (per product: negotiation, accept-once, retirement), **CartDO** (per buyer per market — `cart:<market>:<buyerId>` — the shared deadline), **RunDO** (per trip: handoffs, Muster Point custody, location, settlement trigger), **ParticipantDO** (per participant — `participant:<id>` — onboarding, capabilities, KYC status, joined markets; dev-stage home, ADR-0016, 0033). Durable records → Postgres — including the `live_runs` index that makes in-flight runs enumerable for oversight, `carts_archive` for buyer history, accepted-product sales history, archive queue receipts, versioned consumer-policy acceptances, Rider Association/pool governance, Pool Settlement Accounts, Reserved Goods Clearances, and Platform Delivery Payables (DOs are never listed; ADR-0017, 0032–0037). `GET /history` is the session-scoped participant history read. Media → R2 behind a capture endpoint returning a signed reference; retired product and expired intent media become private finite retained records (`retained_media`: seven days for unaccepted/expired subjects, 90 days from run close for sold products, with admin holds), while ordinary product/cart snapshots omit media references and handoff/dispute/Muster custody/scale evidence follows its separate retention rules (ADR-0031, 0036). DOs do not replicate — each object is a single-threaded singleton, so horizontal scale is the number of objects plus the stateless edge; per-object state discipline (no unbounded blobs) is what keeps that true.

Cart/run ids are **edge-authoritative** (ADR-0018): clients never derive them — they learn the cart id from the accept response (`cart.updated.cart.id`) or the header-keyed `GET /markets/:market/cart`, and checkout echoes the edge-issued id. `GET /markets/:market/runs/active` is the client-safe discovery over the `live_runs` index for runners (their assigned runs) and sellers (`?storeId=` — runs containing their store, from the `store_ids` recorded at checkout), degrading to empty + warning when the archive is down. The ops console's market overview takes a buyer picker (`?buyerId=` on `/ops/api/overview`) for the same reason. Live events are **topic-filtered** (`intents`, `intent:<id>`, `product:<id>`, `cart:<id>`, `run:<id>`, `market` — delivery by topic intersection, fail-open for topic-less sockets and unclassified event types), and `GET /markets/:market/discovery` is the scoped discovery read: `?shopItems=` for sellers (matching intents only, products inline), `?buyerId=`/identity header for buyers, both intersect, scope-less returns empty (ADR-0021).

## Timers (v1 defaults — tunable per market; the *structure* is doctrine)

| Clock | Value | Owner |
|---|---|---|
| Intent TTL | 30 min | MarketDO |
| Product TTL | dies with its intent, max 30 min from creation | ProductDO |
| Cart deadline | 30 min from first acceptance, +10 min per additional acceptance, hard ceiling 60 min; whole cart expires atomically | CartDO |
| Trip Auction expiry | 10 min after checkout or the Market-close cutoff, whichever is earlier; buyer selects explicitly, never automatic best/lowest offer | MarketDO |
| Market-close gate | checkout requires `close − now > est. trip duration + buffer` | MarketDO |
| Pickup auto-confirm | 3 min; seller silence = consent, but only with photo evidence attached — a photoless pickup stays pending and re-arms | RunDO |
| Muster Point custody | Receipt and Buyer Collection each require explicit challenge + fresh photo confirmation; neither auto-confirms | RunDO |
| Muster Point collection follow-up | immediate collection notice, 24-hour reminder, 72-hour Ops custody escalation; no automatic collection, return, or disposal | RunDO |
| Store profile-change cooling-off | Ops may approve no earlier than 120 elapsed hours after the latest submission; initial Store activation is immediate | MarketDO |
| Dispute window | 30 min after final delivery or Muster Point Receipt, then settlement auto-releases; this fast settlement pause never limits statutory consumer rights | RunDO |

## Doctrine (violations are bugs)

- Products are **retired, never resurrected**; accept-once is guaranteed by the object being single-threaded
- All money movement is expressed **only through the settlement function** — no ad-hoc transfers or side-channel refunds (ADR-0007); Dispatch is provider execution via the payments queue, carrying the settlement's provider legs verbatim — the settlement function remains the only money decision (ADR-0023). Settlement and any Platform Delivery Payable persistence **commit before applicable canonical payment enqueue and archive acknowledgement** (ADR-0029, 0037); admin re-drive uses the durable record, never client-supplied legs. Queue execution and successful Ops replay release holds only when required provider Dispatch legs exist and every provider leg is sent, queued, or completed; pending or failed provider siblings keep them blocked. A platform-funded Muster Point net Runner/pool amount remains an explicit **unpaid Platform Delivery Payable**, never an automatic Flutterwave debit or synthetic Dispatch row, and remains visible until reviewed manual resolution with write-once evidence. Buyer capture is goods plus the actual buyer delivery charge only; platform funding never becomes buyer money or a buyer refund. Admin resolution is **write-once evidence plus a narrow state transition**, never arbitrary money editing (ADR-0030, 0037)
- Checkout may be **gated on a confirmed payment hold** (`PAYMENTS_REQUIRED`, dev default off — CartDO cross-checks goods plus actual buyer delivery charge and refuses shortfall), and buyer refunds ride the **refund rail** (`payment.refund-requested` → provider refund for card charges, honest terminal `refund-manual` for non-card) (ADR-0025). Ambiguous refund attempts **reconcile exact provider history before any retry**; conflicting history blocks automation as `refund-review`.
- **Aborts never refund fully**: runner and platform settle partially (ADR-0008), except where applicable consumer law requires a fuller remedy (ADR-0032). Buyer refunds remain bounded by actual buyer-paid funds; unused platform delivery funding stays with the platform (ADR-0037). Settlement persistence resolves the run's dispute in the same transaction, preserving its evidence and recording settlement id, resolution time, ambiguity, and absorbed loss (ADR-0026)
- Consumer-policy acceptances are affirmative, versioned, durable, and separate from identity/biometric consent. Deployed sessions must acknowledge the current version before transacting; earlier receipts are never rewritten (ADR-0032)
- Retirement = snapshot to Postgres/R2 via the archive queue, then delete DO storage
- **Handoffs confirm only with photo evidence** (ADR-0020): the QR scan alone records `scannedAt`; attaching the photo *is* the pickup confirm, and seller silence = consent fires only with a photo attached — a run can never reach settlement photoless (ops settle is the human escape hatch). Muster Point Receipt and Buyer Collection are separate custody events, each with a fresh challenge and photo, and neither auto-confirms (ADR-0036). Evidence rides the run wire; dispute evidence merges server-side — the client never enumerates refs (ADR-0019)
- Location stream is throttled fire-and-forget; confirmations are must-arrive with idempotency keys. Presence loss removes new-offer availability, never durable membership or assigned Runs; battery/geofence telemetry is best-effort, and mid-Run risks alert Ops without automatic reassignment or Settlement changes (ADR-0034)

## MVP scope (ADR-0013, 0033–0037)

One market (TBD — the founder names it; update ADR-0013). Buyer-location Runs use buyer-judged Trip Auctions with Internal and Gig Runners; Muster Point Runs are internally assigned without buyer Runner selection, with launch supply internal-only and a prepositioned post-PMF gig-eligibility switch. Launch includes one-Participant capabilities, conditional Mobility Verification, Reserved Goods Clearance, pool settlement and contribution reporting, Muster Point custody/measurement, and platform-funded manual payables. **Not in MVP**: steganographic media signing, USSD flows, user-entered ratings. These are accepted target decisions, not claims that the corresponding implementation has shipped.

Dev-stage test rig: `pnpm dev:all` brings up the whole stack with a demo seed, and `-- --tunnel` plus `npx expo start --tunnel` serves the two-tunnel friends demo to a native development build (infra/README.md) — the pre-launch way to put real phones on real markets. Smile ID enrollment is unavailable in Expo Go.

**Automated tests and rehearsals always use the local Postgres database or an isolated local rehearsal database** (`market_runs_test` / `market_runs_rehearsal_*`). Never point test or rehearsal commands at staging or production. Staging database access is limited to explicit provisioning/migrations, read-only go/no-go and reconciliation checks, and separately authorized live staging rehearsals; it is never a substitute for local verification.

## Open inputs (ask the human, do not guess)

- Launch market name
- Staging provisioning uses `bash infra/staging-setup.sh`; strict go/no-go uses `bash infra/staging-check.sh`. Deployed archive and notification reads require `ARCHIVE_INTERNAL_TOKEN` and `NOTIFICATION_INTERNAL_TOKEN`; the document-HMAC development fallback exists only with `ALLOW_HEADER_AUTH=true`.
- Credentials/resources: Neon connection string, KYC vendor keys (never commit; use wrangler secrets). PSP keys: Flutterwave test key lives in gitignored `infra/.dev.vars` (never committed), production keys via wrangler secrets; `PAYMENT_DISPATCHER=flutterwave` switches it on (ADR-0024). Hybrid identity needs Smile ID keys (`SMILEID_PARTNER_ID` / `SMILEID_API_KEY` / `SMILEID_CALLBACK_URL` / `SMILEID_PRIVACY_NOTICE_URL`), private biometrics URL/token and face/liveness models, and the private `IDENTITY_CAPTURES` R2 bucket; `FACE_VERIFIER=hybrid` without vendor/service configuration fails at startup (ADR-0028). Account-deletion propagation for the retained enrollment selfie remains an explicit implementation requirement.

<!-- gitnexus:start -->
# GitNexus — Code Intelligence

This project is indexed by GitNexus as **market-runs** (4394 symbols, 12669 relationships, 300 execution flows). Use the GitNexus MCP tools to understand code, assess impact, and navigate safely.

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
