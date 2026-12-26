# Runbook — logistics overhaul local acceptance rehearsal

**Target:** ADR-0039 through ADR-0044. **Execution status: the alignment gate below decides; do not assume the current tree is aligned.** This is a local-only acceptance procedure, not a deployment record. Legacy `pnpm dev:all`, auction/Muster tests, staging wizard, and staging checker do not satisfy this rehearsal unless they have been specifically replaced and validated against every target requirement.

Use synthetic Participants, goods, identity documents, payment instruments, partner invoices, and property documents. Never use staging/production databases, real money, real BVN/NIN, or a public OSRM fallback. Record every scenario as PASS, FAIL, BLOCKED, or NOT TESTED; a missing target control is BLOCKED, not permission to exercise legacy behavior.

## 0. Alignment gate — run before every rehearsal

Record the commit/build identifier and verify all of the following before creating rehearsal data:

- The checkout implements persistent Seller Listings, fresh accept-once Products, paid single-Market Carts, and multi-Market Buyer Delivery Groups.
- The logistics read/write model uses one local unsharded Postgres with domain-bundled migrations and a transactional outbox. ProductDO/CartDO provide commerce concurrency; there is no logistics DO-per-object.
- The Muster Next.js app and BFF, Better Auth Organizations/point roles, linked camera flow, Participant auth augmentation, and expanded Ops network/finance/monitoring surfaces are present.
- First/Second/Last-Mile commands, whole-Cart Pallets, timed per-leg allocation, map-bearing Route Proposals, immutable quotes, and the finance boundaries in ADR-0041 are available.
- Independent per-Cart selection of an operational local Sortation Point and a lowest-cost feasible directed path to the group's final Consolidation Point is available. Direct and bounded, acyclic multi-sortation paths use quoted transport, sortation handling, dwell, capacity, cutoff, and risk inputs; Second-Mile sortation transfers retain whole-Cart/Pallet identity.
- Pre-pickup replanning preserves the paid quote and custody and cannot silently change an assigned Runner. The Ops graph/performance map and null-for-insufficient-sample metrics required by ADR-0044 are available.
- A local OSRM service and a controllable rehearsal clock are available. The clock must be advanced through the replacement's supported test seam, never by editing database timestamps.
- Local automated tests for ADR-0039–0044 pass against `market_runs_test` or an isolated rehearsal database. Record the exact commands and summary in the rehearsal log.

If any item is absent, **STOP: the overhaul is not ready for this rehearsal.** Do not run the legacy first-live-test and call the result an overhaul pass.

When an aligned tree exists, create an isolated database named, for example, `market_runs_rehearsal_logistics_<date>`. From the repository root, run `DATABASE_URL=postgres://postgres:postgres@localhost:54322/<database> pnpm db:migrate` to apply core, fulfillment, then identity/auth migrations through `infra/drizzle/migrate-bundles.mjs`. Start all required edge/identity/payments/Muster/Ops/mobile services against that database and local OSRM, and record their health. Do not invent migration rows or copy staging data into the rehearsal.

### 0.1 Admin-provisioned per-Market graph-readiness gate

1. Before creating network points, call `GET /ops/api/logistics/rehearsal-provisioning?marketIds=<A>,<B>&consolidationPointId=<eligible-id>`. Expected: `ready=false` with the applicable per-Market missing sortation/consolidation/route-path checks. Checkout/test setup must not substitute a geographic default or a shared Sortation Point.
2. Through the authenticated admin Point/Route commands, provision separate operational local Sortation Points `Sortation A` and `Sortation B`, explicitly mapped to Market A and Market B respectively. Provision an eligible, operational, capacity-bearing Consolidation Point. Activate the Directed Routes `Sortation A → Consolidation`, `Sortation B → Sortation A`, and the explicitly mapped transfer at `Sortation A`; this gives Market B a feasible multi-sortation path and Market A a direct path. There is no startup bootstrap, hidden Balogun/coordinate fallback, or requirement for one shared first Sortation Point.
3. Rerun the gate. Expected: `ready=true` only when **each Market independently** has an operational local sortation and at least one feasible directed path to an eligible Consolidation Point. Save both explicit Market mappings, every intermediate node/Directed Route, capacity and cutoff inputs, and active route versions as rehearsal evidence. A common point is optional, not a readiness condition.
4. Repeat negative fixtures for inactive Market, paused/expired local Sortation, one missing Market mapping, missing Consolidation, and missing Route. Each must produce its specific failure code and STOP the affected path until corrected.
5. Add negatives for a paused/nonoperational intermediate Sortation, an unmapped sortation transfer, insufficient intermediate capacity, a missed cutoff, a cyclic path, and a path beyond the configured hop bound. Each must be rejected rather than treated as ready. Restore a feasible graph before continuing; multi-hop never bypasses active verification, mapping, or capacity checks.

## 1. Fixture and evidence log

Create two Markets and at least the following synthetic actors/nodes through the real UI or authenticated domain commands:

| Label | Fixture |
|---|---|
| Markets | `Rehearsal Market A`, `Rehearsal Market B` |
| Buyers | `Buyer One`, `Buyer Two` |
| Sellers | `Seller A` in Market A; `Seller B` in Market B |
| Internal Runners | `Internal Preferred`, `Internal Fallback`, `Internal Last Mile` |
| Gig Runner | `Gig Fallback`, fully eligible with a synthetic resolved Payout Account |
| Network | Separate `Sortation A` and `Sortation B` local to their respective Markets; one eligible Consolidation Point; active Directed Routes A→Consolidation and B→A plus the explicit A transfer mapping; active property documents at every point |
| Muster access | One organization, separate staff members scoped to each point, and one staff member with no role at the point under test |
| Ops | One global operator/admin and one finance reviewer |
| Groups | `Group One` for Buyer One's two Carts; `Group Two` for Buyer Two to exercise multi-group Last Mile |

Keep an evidence table with these columns throughout:

| Scenario | Build | Cart/group/leg ids | Quote/hold before | Quote/hold after | Actor/session | Expected evidence | Actual evidence | Result |
|---|---|---|---|---|---|---|---|---|

Also retain outbox ids, queue/DLQ outcomes, Cart Path/Directed Route versions and cost inputs, route-cache timestamps, worksheet/review ids, provider test references, performance observation windows/sample counts, and append-only Custody Event ids where relevant. Do not store credentials, face images, or payment secrets in the log.

### Required starting assertions

1. Both Markets are selectable in the first release build; no one-Market feature flag or expansion gate is needed.
2. Gig participation is disabled by default in both Markets.
3. Each Market's local Sortation Point is operational, every node on its selected path is eligible, and all required Directed Routes appear in new OSRM candidates. Market B's path through Sortation A does not make shared first-mile sortation mandatory.
4. Payment and identity use explicit local test/stub modes. The rehearsal log names those modes and makes no production assurance claim.
5. Buyer One and Buyer Two have accepted the current Consumer Policy only when the scenario reaches the transaction gate; auth and policy receipts remain separate.
6. Notification capture can observe in-app, push, and email attempts. Any SMS attempt is a FAIL.

## 2. Seller Listing reuse and durable paid checkout

### 2.1 Unpaid release creates a fresh Product, never resurrection

1. As Seller A, create persistent Seller Listing `Listing A` with fresh listing media.
2. Create Product `Product A1` from that Listing for Buyer One's Intent. Record its Product id and negotiation history.
3. Accept `Product A1` into a Market A Cart, then allow the unpaid Cart to expire or use its supported server-side pre-payment abandonment path.
4. Verify the whole unpaid Cart releases atomically. `Product A1` is retired, its acceptance/negotiation history remains historical, and no checkout/hold/fulfillment work exists.
5. Create `Product A2` from the same Listing. It must have a new Product id and a clean accept-once lifecycle. Listing A and its media remain available; `Product A1` is not reopened.
6. Attempt to accept `Product A1` and double-accept `Product A2`. Both must be refused without a second Cart item.

### 2.2 Full quote and confirmed hold precede work

1. Accept fresh Products into `Cart A` for Buyer One in Market A and `Cart B` for Buyer One in Market B. Accept a separate Market A Cart for Buyer Two.
2. Before payment, request Group One's home-delivery quote. Save every component: fixed First-Mile Consignment Fees to each Cart's independently chosen local Sortation Point, Sortation Bag Charges, each Cart Path's Second-Mile transport and sortation-handling/dwell/capacity/cutoff/risk inputs, bag/reference-weight/route/eligible-runner calculation, first 24 hours of Consolidation Storage, allocated standalone Last-Mile Floor Rate, and fixed-plus-bps margin. Record Cart A's direct `Sortation A → Consolidation` path and Cart B's `Sortation B → Sortation A → Consolidation` path without exposing them in the buyer response.
3. Remove/expire the local OSRM route and request a new quote. Expected: NO QUOTE. A straight-line/static estimate or newly fabricated geometry is a STOP failure.
4. Restore local OSRM, obtain the quote, and attempt to start a First-Mile command before a confirmed hold. Expected: refusal and no Custody Event/assignment.
5. Pay the exact quote using the local payment test rail. Confirm the hold server-side, then retry the same checkout after a simulated lost response.
6. Expected: the same paid Cart/group/fulfillment graph and hold are recovered; no second charge, Cart, group, leg, or outbox decision appears. Postgres checkout/outbox records are durable before ProductDO/CartDO cleanup. Queue redelivery is idempotent.

## 3. Independent graph paths and two-Market grouping

1. Group paid `Cart A` and `Cart B` into `Group One`. Verify both retain their Market, Product, seller, hold allocation, custody, and future dispute/Settlement identities. There is no cross-Market merged basket.
2. Assign `Cart A` First Mile to an Internal Runner for `Sortation A`. Have Seller A present a fresh QR or one-time short code; the Runner captures a fresh photo and submits.
3. For `Cart B`, choose Seller self-submission to the independently selected `Sortation B`, not Sortation A. Seller B completes the receiving challenge/code plus fresh photo through authorized Muster staff and linked mobile camera. Cart B has no fictional Runner collection route or Runner payable.
4. Expected: the two Carts use separate local Sortation Points and different First-Mile modes with complete receiving custody. Any fixture or assertion that forces first-mile convergence is a FAIL.
5. At each receiving Sortation Point, confirm receipt before any Pallet or Second-Mile Trip exists, then record each whole Cart's evidence-backed actual weight and volume. Only measured Carts become Pallet candidates: the edge groups them by next Directed Route and available Second-Mile Runner actual-weight capacity, and compatible building loads can merge before Runner offers are created. Runner capacity requires an admitted, unsuspended matching capability, a resolved payout destination, fresh in-Market GPS/heartbeat and at least 50% battery; internal Runners also require an approved application, contracted Association, active approved Market Pool membership, and current Pool Settlement Account. Bag counts remain manifest/handling information, not a Second-Mile Runner capacity constraint. Seal each building load with fresh evidence; the edge derives its aggregate actual weight/volume from the member Cart measurements. Execute Cart A directly on `Sortation A → Consolidation`. Execute Cart B on `Sortation B → Sortation A` as a Second-Mile sortation-transfer Trip, receive/re-sort and measure it again at Sortation A, then execute `Sortation A → Consolidation`. Every movement uses logical Pallets with whole-Cart identity intact; completed loads remain history while the next hop receives a new load. No Cart or Product splits or disappears inside a Pallet. The Carts need not share a Pallet merely because they share a Delivery Group.
6. Compare the chosen paths with feasible direct and multi-sortation alternatives. Expected: each Cart independently minimizes the quoted total of transport, every applicable sortation-handling charge, dwell, capacity, cutoff, and risk. A shorter straight-line or OSRM distance with a higher feasible total must not win; an infeasible cheap path must not win.
7. Using a separate paid, pre-pickup Cart and an explicitly provisioned feasible alternative path, withdraw an intermediate Directed Route or exhaust its capacity and invoke the supported replanning path. Expected: only the eligible pre-pickup Cart is replanned to a feasible lowest-cost alternative; the original paid quote/hold and custody remain unchanged. An already assigned Runner is not silently changed: any changed work remains with that assignment until an explicit new allocation/acceptance transition succeeds. After pickup, route failure enters evidence-preserving recovery rather than automatic optimizer reassignment.
8. Read Buyer One's tracking response and UI. It may show safe paid/preparing/moving/final-handoff states. Assert at schema level that it contains no Cart Path, Pallet id/composition, other Cart/group, internal Point Role, allocation window, worksheet, compensation, or runner route geometry.

### Offline and authorization negatives

- Put the linked camera device offline during one submission. The device shows **pending sync**; the server shows no confirmed transfer and no dispute clock. Reconnect and submit the same idempotency key: exactly one confirmation results.
- Reuse a challenge, short code, or photo on a different transfer. Expected: refusal and an audit/exception record, not confirmation.
- Wait beyond any legacy three-minute period without the complete evidence pair. Expected: still pending; no seller/buyer/point-silence auto-confirm.
- Attempt the Muster command with a staff member lacking that Point Role, directly through the BFF without edge acceptance, and through Ops triage without evidence. All are refused; no event is backdated or fabricated.

## 4. Per-leg Internal/Gig fallback and route maps

Use the supported rehearsal clock and a fresh Second-Mile leg for each timing case.

1. With Gig disabled, confirm `Gig Fallback` cannot accept even after the leg opens beyond the preferred-runner window. The network remains internal-only.
2. Offer a leg to `Internal Preferred`. Before two minutes, another Runner cannot steal it. Advance to exactly/just beyond the supported expiry boundary, then have `Internal Fallback` accept during the following eight-minute all-enabled-channel window.
3. Expected: exclusive assignment to exactly one Runner, with two-minute ROFR followed by eight-minute open allocation. There is no buyer offer, counteroffer, selection, lowest-price automation, or Trip Auction record.
4. Enable Gig participation through the audited Market/network control. On a fresh leg, allow `Internal Preferred` to miss the two-minute ROFR and have `Gig Fallback` accept inside the eight-minute window. Existing legs are unchanged.
5. On another fresh leg where policy selects a preferred Gig Runner, verify that Runner receives the same initial two-minute ROFR before all enabled channels open. Disable Gig again for a later leg and confirm new Gig acceptance closes while existing accepted work is not silently reassigned.
6. Let one leg expire with no acceptance. Expected: visible unassigned operational state for human handling, not server/client-fabricated custody, buyer completion, or an auction-expiry Settlement.

For every proposed Second-Mile and Last-Mile route:

- Open it before acceptance and verify stop sequence plus visible map geometry matches the OSRM response, not merely scalar distance/duration.
- Confirm the cache age is at most 24 hours. Advance beyond 24 hours and require a fresh OSRM result; if unavailable, NO QUOTE/new proposal.
- Mark a point nonoperational while it still holds a Cart. It disappears from new quotes/candidates, while the existing Cart, quote, and custody remain. Recovery appends authorized events; it does not auto-confirm onward movement or relocate goods invisibly.

## 5. No-reprice discrepancies and Last-Mile variance

1. During Second Mile, enter actual weight and distance materially different from the quote's reference values and attach the applicable contract terms to a Runner Worksheet.
2. Keep Cart/group goods in consolidation beyond the included first 24 hours and record actual volume-days.
3. Read the original buyer quote and hold after every discrepancy. Expected: byte-for-byte/equal minor-unit totals and components, no top-up request, no new hold, no reduction, and no replacement Settlement. Discrepancies appear only in operations/finance and future-pricing data.
4. Quote Last Mile standalone for Group One and Group Two. Save both allocations.
5. Optimize one multi-stop Last-Mile Runner Trip containing Group One initially. Save route v1, its standalone customer allocation, geometry, stops, and one-trip Runner payable. Before pickup, add Group Two. Expected: an append-only route v2 recalculates the complete house sequence, geometry, distance/duration, and one-trip payable; the added group and old/new versions are traced, and both customer charges remain unchanged. A capacity/cutoff/OSRM failure leaves v1 intact and records triage.
6. Have the runner confirm collection of every manifest Cart at the Consolidation Point with a fresh challenge/code plus photo. Expected: the manifest locks atomically and the Trip becomes in-progress. A later group cannot be appended and receives another Trip. Confirm each house stop separately and retain its evidence/time; all stops must complete before the Trip is complete.
7. Exercise fixtures on both sides of variance: allocated customer Last-Mile revenue above the trip payable and below it. Expected: platform variance in the ledger, unchanged buyer holds, and exactly the accepted one-trip Runner payable.
8. Complete Final Handoff to Buyer One and Buyer Two separately with fresh challenge/code plus photo. No designated-receiver option exists. For Group One, verify Cart A and Cart B each start their own 30-minute dispute clock at their confirmed final handoff; one Cart's dispute does not decide the other.

## 6. Manual finance and external compensation boundaries

Advance the supported clock to the finance windows after fulfillment evidence is complete.

| Check | Required observation |
|---|---|
| First-Mile weekly | Canonical Settlement produces the eligible runner leg and automatic weekly provider Dispatch with stable per-leg idempotency |
| Last-Mile weekly | The one optimized-trip Floor Rate produces one runner obligation and automatic weekly Dispatch; group allocations do not duplicate it |
| No runners/assignments yet | Scheduler returns zero committed cycles, zero outbox/provider calls, and no zero-value transfer or failure row |
| Second-Mile before approval | Actual weight/distance/contract worksheet is pending; no Dispatch and no external-paid assertion |
| Second-Mile weekly approval | Authorized reviewer approves the unchanged worksheet basis; reviewed manual payment is recorded with write-once external evidence, still no Dispatch |
| Consolidation monthly | Actual volume-days are reviewed monthly; write-once manual payment evidence is recorded, no Dispatch and no buyer reprice |
| Sortation partner | Only external synthetic payroll/invoice references appear; there is no Settlement leg, Manual Logistics Payable, or Dispatch for partner compensation |
| Seller Penalty | Ops review creates a separate-ledger entry with actor/reason; Seller Settlement, buyer quote, and logistics variance are not silently edited |
| Re-drive/retry | Canonical automatic legs no-op safely; manual items never acquire synthetic provider rows; external evidence cannot be replaced |

Attempt to approve a worksheet without actual values, pay a manual item before review, alter evidence after resolution, create a sortation Settlement leg, or net a Seller Penalty from seller proceeds. Every attempt is a FAIL if accepted.

Reconcile local holds, canonical Settlements, automatic provider test executions, manual payables, external sortation references, Seller Penalties, and platform Last-Mile variance. The unexplained discrepancy budget is zero.

## 7. Participant auth, trusted-device recovery, and Muster access

Use synthetic identity/provider fixtures and never log credentials or captures.

1. Onboard a Participant with email/password, then link/authenticate magic link, Google, and Apple through their local test providers. All methods resolve to the same canonical Participant id; no duplicate Participant, role, Cart, or ownership record appears.
2. After each sign-in/security transition, verify session rotation: the new HMAC bearer session works through `resolveParticipant`, and the superseded session is rejected where the contract requires immediate revocation.
3. Before post-onboarding Smile ID verification, credential/social success alone cannot satisfy KYC or transact. Complete the synthetic post-onboarding enrollment, then verify that legal-identity and biometric gates are distinct from Consumer Policy Acceptance.
4. Edit Profile display/contact fields. Legal Identity remains unchanged. Attempt to edit verified legal attributes through Profile; expected refusal and routing through the identity-verification process.
5. Add a Trusted Device using fresh local liveness plus Participant-specific 1:1 face verification. Verify device-key registration and session rotation.
6. Recover on a second synthetic device with a fresh correct face. The replacement device/session works and the applicable old device credentials/sessions are revoked or superseded.
7. Attempt recovery with a wrong face, only an email magic link, only a social login, only a password, and only an Ops assertion. Each must fail without replacing credentials or issuing a recovery session. No 1:N search or email-only reset exists.
8. Remove current Consumer Policy Acceptance from the transaction precondition through a fresh-version fixture, not by deleting history. An authenticated/KYC-verified Participant is blocked until affirmatively accepting the new version; old receipts remain immutable.
9. In Muster, verify Organization membership and Point Roles through the BFF. Cross-point staff and Participant credentials cannot perform unauthorized point custody. Edge acceptance remains required, and the linked camera supplies fresh photos.
10. Inspect Ops: mapped points/groups/legs/Pallets/routes, finance queues, outbox/cron/queue health, offline-pending evidence, unassigned legs, route-cache failures, nonoperational points with goods, and auth/security events are visible without direct database edits.

## 8. Ops graph and point-performance acceptance

1. Open the Ops performance map. Verify that **all** Markets, Sortation/Consolidation Points, and Directed Routes appear, including `Sortation B → Sortation A`, both onward paths, nonoperational resources, and capacity-constrained resources. Inspect node status/capacity and Directed Route direction/state; a multi-hop result must not conceal an inactive or unmapped intermediate resource.
2. For every point, inspect separate inbound/outbound Cart and bag counts, capacity use, average and p95 dwell, on-time dispatch, discrepancy/damage rates, evidence compliance, volume-days/demurrage, cost per Cart/bag, and platform logistics variance. Trace representative values to their Cart, Pallet, Custody Event, worksheet, invoice, volume-day, and finance sources and verify the observation window and denominator.
3. Create a point/window with no completed sample and another with a genuinely zero count. Expected: unsupported rates, averages, p95, and costs are `null` with an insufficient-sample state, while a real zero remains zero. Missing evidence or late dispatch must not be silently excluded to improve the result.
4. Verify the multi-sortation Cart contributes inbound/outbound and dwell observations at both Sortation B and Sortation A without double-counting its Cart identity. Transfer cost and point cost reconcile to the path/finance records without creating Sortation Partner Settlement or automatic Second-Mile Dispatch.
5. In the Last-Mile finance/performance views, compare Group One and Group Two standalone customer charges with the single optimized-trip Runner payable and the resulting platform variance. Keep those figures distinct from path/point platform variance. Neither variance changes buyer holds or multiplies/reduces the accepted Runner payable.
6. Confirm Muster users see only their authorized point scope while Ops sees the global read model. Muster/BFF responses cannot invent performance authority, override edge custody, or expose another point's restricted evidence.

## 9. Retention, deletion, and notification checks

Use the supported retention test clock; do not wait real days or rewrite timestamps.

- Listing media remains readable while Listing A is active. Delete the Listing and verify scheduled byte deletion, except a specifically held artifact. Releasing a hold restores the original deadline.
- Ordinary custody evidence receives a deletion deadline 90 days after the applicable Final Handoff. Earlier First/Second-Mile captures do not use legacy Product/Run/Muster anchors.
- Point property documents remain while active and for 90 days after closure. Closure does not delete existing goods/custody.
- Runner breadcrumbs expire after seven days; Presence loss alone does not abandon accepted work.
- Account deletion removes/anonymizes eligible Profile/auth/biometric artifacts and propagates enrollment-source/template deletion while preserving only minimized lawful money/custody/safety obligations. It never falsifies another Participant's evidence or ledger.
- A representative state change creates a durable in-app Notification plus push and email attempts as configured. Disconnect push/email and the durable record remains. No SMS provider call/message occurs.

## 10. STOP conditions and sign-off

Stop and preserve local evidence immediately if any of these occurs:

- A retired Product is literally resurrected, accept-once fails, checkout duplicates a charge/Cart/group/leg, or DO cleanup precedes durable checkout.
- Work starts without a confirmed full hold, a paid quote changes, a customer top-up appears for actuals, or an optimized Last-Mile Runner receives multiple standalone Floor Rates.
- Any custody auto-confirms, offline-pending becomes confirmed without server acceptance, a challenge/photo is reused, or admin/BFF triage fabricates evidence.
- Gig work is available while disabled, allocation order/exclusivity fails, buyer Runner selection exists, or buyer-safe schemas leak internal supply-chain data.
- OSRM absence/expiry yields a straight-line/static quote, a proposed Second/Last-Mile route lacks geometry, or point closure erases existing goods.
- Carts are forced into shared first sortation, a path contains a cycle/exceeds its hop bound, a cheaper infeasible path wins, or multi-hop bypasses intermediate-node activity, explicit mapping, capacity, cutoff, or route verification.
- Replanning occurs after pickup outside evidence-preserving recovery, reprices a paid Cart, or silently changes an assigned Runner.
- The Ops map omits a Market/node/directed sortation transfer, point performance reports an insufficient sample as zero/success, or Last-Mile customer allocations and the one-trip Runner payable are combined into duplicate pay or buyer repricing.
- Second-Mile/consolidation auto-Dispatches, sortation enters Settlement/Dispatch, Seller Penalties edit canonical proceeds, or manual evidence is rewritten.
- Auth methods create duplicate Participants, recovery succeeds without fresh face, sessions fail required rotation, Legal Identity changes through Profile, or Consumer Policy is bypassed.
- Any test touches staging/production, real identity/payment data, or SMS.

Sign-off requires every numbered scenario PASS, all local automated commands green, zero unexplained finance discrepancies, and an attached evidence table. Otherwise the overhaul remains NOT ACCEPTED. A successful local rehearsal still does not claim staging/production deployment, real biometric/payment assurance, native background behavior, or live retention cleanup.
