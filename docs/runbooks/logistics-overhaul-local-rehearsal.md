# Runbook — logistics overhaul local acceptance rehearsal

**Target:** ADR-0039 through ADR-0044. **Execution status: the alignment gate below decides; do not assume the current tree is aligned.** This is a local-only acceptance procedure, not a deployment record. Legacy `pnpm dev:all`, auction/Muster tests, staging wizard, and staging checker do not satisfy this rehearsal unless they have been specifically replaced and validated against every target requirement.

Use synthetic Participants, goods, identity documents, payment instruments, partner invoices, and property documents. Never use staging/production databases, real money, real BVN/NIN, or a public OSRM fallback. Record every scenario as PASS, FAIL, BLOCKED, or NOT TESTED; a missing target control is BLOCKED, not permission to exercise legacy behavior.

## 0. Alignment gate — run before every rehearsal

Record the commit/build identifier and verify all of the following before creating rehearsal data:

- The checkout implements persistent Seller Listings, fresh accept-once Products, paid single-Market Carts, and multi-Market Buyer Delivery Groups.
- The logistics read/write model uses one local unsharded Postgres with domain-bundled migrations and a transactional outbox. ProductDO/CartDO provide commerce concurrency; there is no logistics DO-per-object.
- The Muster Next.js app and BFF, Better Auth Organizations/point roles, linked camera flow, Participant auth augmentation, and expanded Ops network/finance/monitoring surfaces are present.
- First/Second/Last-Mile commands, whole-Cart Pallets, timed whole-trip allocation, map/manifest-bearing Route Proposals, immutable quotes, and the finance boundaries in ADR-0041 are available.
- Single-Market automatic local Sortation selection and the explicit multi-Market buyer Sortation-convergence plus nearest-Consolidation/home choices are available. Checkout derives feasible routes from eligible points without preconfigured Second-Mile route rows and snapshots a Quoted Delivery Plan separately from the Execution Plan.
- Muster-controlled post-checkout replanning, multi-stop manifests, per-Cart custody, and per-segment weight/volume capacity preserve the paid quote and cannot silently change an assigned Runner. Pallet-readiness/Market-close automation and the Ops network/performance map with null-for-insufficient-sample metrics required by ADR-0044 are available.
- A local OSRM service and a controllable rehearsal clock are available. The clock must be advanced through the replacement's supported test seam, never by editing database timestamps.
- Local automated tests for ADR-0039–0044 pass against `market_runs_test` or an isolated rehearsal database. Record the exact commands and summary in the rehearsal log.

If any item is absent, **STOP: the overhaul is not ready for this rehearsal.** Do not run the legacy first-live-test and call the result an overhaul pass.

When an aligned tree exists, create an isolated database named, for example, `market_runs_rehearsal_logistics_<date>`. From the repository root, run `DATABASE_URL=postgres://postgres:postgres@localhost:54322/<database> pnpm db:migrate` to apply core, fulfillment, then identity/auth migrations through `infra/drizzle/migrate-bundles.mjs`. Start all required edge/identity/payments/Muster/Ops/mobile services against that database and local OSRM, and record their health. Do not invent migration rows or copy staging data into the rehearsal.

### 0.1 Derived network and automation-readiness gate

1. Before creating network points, call `GET /ops/api/logistics/rehearsal-provisioning?marketIds=<A>,<B>&consolidationPointId=<eligible-id>`. Expected: `ready=false` with the applicable per-Market missing sortation/consolidation, pallet-configuration, contract, or routing checks. Checkout/test setup must not substitute a geographic default or require preconfigured Second-Mile routes.
2. Through authenticated admin commands, provision separate operational local Sortation Points `Sortation A` and `Sortation B`, explicitly mapped to Market A and Market B respectively. Provision an eligible, operational, capacity-bearing Consolidation Point, Market Pallet weight/volume limits, vehicle capacities, and active effective-dated Runner Contracts. Do not create `A → Consolidation` or `B → A` route rows; those movements must be derived when eligible.
3. Rerun the gate. Expected: `ready=true` only when each Market has eligible local sortation, an eligible Consolidation Point, valid Pallet limits, fresh OSRM routing, and eligible Runner/contract capacity. Save Market mappings, point/restriction state, capacity/cutoff inputs, Pallet configuration, and contract versions as rehearsal evidence.
4. Repeat negative fixtures for inactive Market, paused/expired local Sortation, missing Market mapping, missing Consolidation, missing Pallet configuration, and unavailable OSRM. Each must produce its specific failure code and STOP the affected quote/proposal until corrected.
5. Add negatives for a paused/nonoperational intermediate Sortation, an Ops Route Restriction, insufficient intermediate or Runner weight/volume capacity, a missed cutoff, an excessive detour, and a cyclic path. Each must be rejected rather than treated as ready. Restore eligibility before continuing; multi-hop never bypasses intermediate checks.

## 1. Fixture and evidence log

Create two Markets and at least the following synthetic actors/nodes through the real UI or authenticated domain commands:

| Label | Fixture |
|---|---|
| Markets | `Rehearsal Market A`, `Rehearsal Market B` |
| Buyers | `Buyer One`, `Buyer Two` |
| Sellers | `Seller A` in Market A; `Seller B` in Market B |
| Internal Runners | `Internal Preferred`, `Internal Fallback`, `Internal Last Mile` |
| Gig Runner | `Gig Fallback`, fully eligible with a synthetic resolved Payout Account |
| Network | Separate `Sortation A` and `Sortation B` local to their respective Markets; one eligible Consolidation Point; derived A→Consolidation and B→A candidates; Market Pallet limits, vehicle weight/volume capacities, active Runner Contracts, and active property documents at every point |
| Muster access | One organization, separate staff members scoped to each point, and one staff member with no role at the point under test |
| Ops | One global operator/admin and one finance reviewer |
| Groups | `Group One` for Buyer One's two Carts; `Group Two` for Buyer Two to exercise multi-group Last Mile |

Keep an evidence table with these columns throughout:

| Scenario | Build | Cart/group/leg ids | Quote/hold before | Quote/hold after | Actor/session | Expected evidence | Actual evidence | Result |
|---|---|---|---|---|---|---|---|---|

Also retain outbox ids, queue/DLQ outcomes, Quoted Delivery Plan/Execution Plan versions, route movements and cost inputs, Route Restrictions, Pallet/readiness/close triggers, offer/assignment versions, contract snapshots, route-cache timestamps, worksheet/review ids, provider test references, performance observation windows/sample counts, and append-only Custody Event ids where relevant. Do not store credentials, face images, or payment secrets in the log.

### Required starting assertions

1. Both Markets are selectable in the first release build; no one-Market feature flag or expansion gate is needed.
2. Gig participation is disabled by default in both Markets.
3. Each Market's local Sortation Point is operational and every derived candidate satisfies point, restriction, capacity, cutoff, and OSRM checks. Market B's selected convergence through Sortation A does not make shared First-Mile sortation mandatory.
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
2. Before payment, request Group One's multi-Market checkout choices. Verify the buyer can select Sortation A or B convergence and nearest-Consolidation collection or home delivery, with a charge and ETA range for each choice and no cheapest/fastest labels, alternative collection-point list, or separate direct-routing choice. Select Sortation A convergence plus home delivery. Save every internal component: fixed First-Mile Consignment Fees to each Cart's local Sortation Point, Sortation Bag Charges, Quoted Delivery Plan transport and handling/dwell/capacity/cutoff/risk inputs, Bag/reference-weight/route/eligible-Runner calculation, first 24 hours of Consolidation Storage, allocated standalone Last-Mile Floor Rate, and fixed-plus-bps margin. Record the quoted `Sortation B → Sortation A → Consolidation` movement without exposing internal geometry or economics in the buyer response.
3. Remove/expire the local OSRM route and request a new quote. Expected: NO QUOTE. A straight-line/static estimate or newly fabricated geometry is a STOP failure.
4. Restore local OSRM, obtain the quote, and attempt to start a First-Mile command before a confirmed hold. Expected: refusal and no Custody Event/assignment.
5. Pay the exact quote using the local payment test rail. Confirm the hold server-side, then retry the same checkout after a simulated lost response.
6. Expected: the same paid Cart/group/fulfillment graph and hold are recovered; no second charge, Cart, group, leg, or outbox decision appears. Postgres checkout/outbox records are durable before ProductDO/CartDO cleanup. Queue redelivery is idempotent.

## 3. Derived paths, multi-stop exchanges, and Pallet automation

1. Group paid `Cart A` and `Cart B` into `Group One`. Verify both retain their Market, Product, seller, hold allocation, custody, and future dispute/Settlement identities. There is no cross-Market merged basket.
2. Assign `Cart A` First Mile to an Internal Runner for `Sortation A`. Have Seller A present a fresh QR or one-time short code; the Runner captures a fresh photo and submits.
3. For `Cart B`, choose Seller self-submission to `Sortation B`, not Sortation A. Seller B completes the receiving challenge/code plus fresh photo through authorized Muster staff and linked mobile camera. Cart B has no fictional Runner collection route or Runner payable.
4. Expected: the two Carts use separate local Sortation Points and different First-Mile modes with complete receiving custody. Any fixture or assertion that forces First-Mile convergence is a FAIL.
5. At each receiving Sortation Point, confirm receipt before any Pallet or Second-Mile Trip exists, then record each whole Cart's evidence-backed actual weight and volume. Only measured Carts become Pallet candidates. Build Pallets without splitting Carts and verify readiness when a nonempty Pallet reaches a Market weight/volume/optional count limit or cannot fit the next Cart. Verify an oversized Cart cannot mark an empty Pallet ready and enters operational triage.
6. Create a ready 500 kg Ikorodu-bound Pallet and a Second-Mile Runner with 1.5 tonnes of weight capacity plus a recorded volume capacity. Expected: the sitewide planner anchors a route on that Pallet, selects a suitable preferred Runner, and adds other ready Pallets only when incremental OSRM detour, cutoffs, stop rules, and every segment's weight/volume fit. A valid candidate automatically publishes a whole-trip offer without a manual trigger. Repeat with an overweight and an overvolume addition; both must be excluded.
7. Before Market close, coordinate an underfilled-Pallet exchange through Muster. Sortation A holds Carts bound for Consolidations C and E; Sortation B holds Carts bound for C, D, and F. Create a versioned `A → B → D → E` plan where the Runner unloads C-bound Carts at B, loads D-bound Carts, and keeps E-bound Carts onboard. Verify both point admins approve before the Sortation admin manually publishes. At each stop, only the manifest's affected Carts change custody with fresh evidence; through-Carts do not. B subsequently dispatches its C, D, and F work without losing any Cart identity.
8. Verify a multi-Market trip rejects a fourth destination stop. In a separate single-Market fixture with multiple Sortation Points, verify one trip may visit each eligible Sortation Point once and then final Consolidation, subject to capacity, cutoffs, detours, and OSRM. Reject cycles and infeasible intermediate points.
9. Close Market A with full and partial Pallets remaining. Expected: all are released automatically and combined into the most efficient feasible plan with ready Pallets from other Markets; unready Pallets in still-open Market B remain untouched. Verify the objective routes every released Pallet before minimizing trip count, OSRM detour, and cost. Missing OSRM/contracts/capacity creates visible triage rather than a fabricated plan.
10. Change the Execution Plan after First-Mile pickup and confirm the original paid quote/hold remains equal and custody history is append-only. Keep the buyer-selected collection point fixed. For a separate home-delivery group, permit a pre-Last-Mile Consolidation change only with no added charge or worse quoted arrival range.
11. Read Buyer One's tracking response and UI before and after an approved replan. It may show safe paid/preparing/moving/final-handoff states and the current ETA range. Assert at schema level that it contains no Execution Plan history, intermediate transfers, Pallet id/composition, other Cart/group, internal Point Role, allocation window, worksheet, compensation, restrictions, or Runner route geometry. No notification describes the replan.

### Offline and authorization negatives

- Put the linked camera device offline during one submission. The device shows **pending sync**; the server shows no confirmed transfer and no dispute clock. Reconnect and submit the same idempotency key: exactly one confirmation results.
- Reuse a challenge, short code, or photo on a different transfer. Expected: refusal and an audit/exception record, not confirmation.
- Wait beyond any legacy three-minute period without the complete evidence pair. Expected: still pending; no seller/buyer/point-silence auto-confirm.
- Attempt the Muster command with a staff member lacking that Point Role, directly through the BFF without edge acceptance, and through Ops triage without evidence. All are refused; no event is backdated or fabricated.

## 4. Whole-trip Internal/Gig fallback, offers, and route maps

Use the supported rehearsal clock and a fresh Second-Mile Runner Trip for each timing case.

1. With Gig disabled, confirm `Gig Fallback` cannot accept even after the trip opens beyond the preferred-Runner window. The network remains internal-only.
2. For a manually coordinated plan, verify the dashboard shows the estimated cost before publication. Confirm the preferred Runner from the ranked eligible list and manually publish. The offer must contain the whole route, stop manifests, segment weights/volumes, ETAs, fixed payable, normalized contract average, and contract ids/versions.
3. Before two minutes, another Runner cannot accept. Advance to exactly/just beyond the supported expiry boundary, then have `Internal Fallback` accept during the following eight-minute all-enabled-channel window. Expected: the first valid server acceptance atomically assigns the whole trip and closes competing offers. There is no buyer offer, counteroffer, selection, lowest-price automation, or Trip Auction record.
4. Enable Gig participation through the audited Market/network control. On a fresh trip, allow `Internal Preferred` to miss the two-minute ROFR and have `Gig Fallback` accept inside the eight-minute window. Existing trips are unchanged.
5. On another fresh trip, select a preferred eligible Gig Runner and verify the same initial two-minute ROFR. Disable Gig again and confirm new Gig acceptance closes while existing accepted work is not silently reassigned.
6. Let one trip expire with no acceptance. Expected: visible unassigned operational state for human handling, not server/client-fabricated custody, buyer completion, or auction-expiry Settlement.
7. Verify a ready-Pallet automatic offer uses system ranking without manual preferred-Runner confirmation. Pause automation through the authorized Muster control and confirm no new automatic offer publishes while paused.
8. Revise one plan before assignment and verify all approvals and offer inputs are recalculated. Withdraw an unaccepted offer. Separately cancel an accepted but unstarted trip, verify Runner notification and preserved history, and confirm no payable unless the published offer explicitly included a cancellation amount. Ordinary editing after assignment must be unavailable.
9. In Ops, inspect current and historical Runner Contracts. Mark one inactive and verify it is excluded from new estimates/offers while existing quote, published-offer, and accepted-trip snapshots remain unchanged.
10. For every offer, verify Runner eligibility requires an admitted, unsuspended matching capability, a resolved payout destination, fresh in-Market GPS/heartbeat, and at least 50% battery. Internal Runners also require an approved application, contracted Association, active approved Market Pool membership, and current Pool Settlement Account. Market/channel eligibility must cover the complete trip.

For every proposed Second-Mile and Last-Mile route:

- Open it before acceptance and verify stop sequence, manifests, fixed payable/compensation basis, and visible map geometry matching the OSRM response, not merely scalar distance/duration.
- Confirm the cache age is at most 24 hours. Advance beyond 24 hours and require a fresh OSRM result; if unavailable, NO QUOTE/new proposal.
- Mark a point nonoperational while it still holds a Cart. It disappears from new quotes/candidates, while the existing Cart, quote, and custody remain. Recovery appends authorized events; it does not auto-confirm onward movement or relocate goods invisibly.

## 5. No-reprice discrepancies and Last-Mile variance

1. During Second Mile, enter actual weight, volume, distance, route, and contract terms materially different from the quote's reference values in the Runner Worksheet. Preserve the accepted whole-trip payable and offer/contract snapshot; actual differences feed discrepancy review and Platform Logistics Variance without changing that payable.
2. Keep Cart/group goods in consolidation beyond the included first 24 hours and record actual volume-days.
3. Read the original buyer quote and hold after every discrepancy. Expected: byte-for-byte/equal minor-unit totals and components, no top-up request, no new hold, no reduction, and no replacement Settlement. Discrepancies appear only in operations/finance and future-pricing data.
4. Quote Last Mile standalone for Group One and Group Two. Save both allocations.
5. Optimize one multi-stop Last-Mile Runner Trip containing Group One initially. Save route v1, its standalone customer allocation, geometry, stops, and one-trip Runner payable. Before pickup, add Group Two. Expected: an append-only route v2 recalculates the complete house sequence, geometry, distance/duration, and one-trip payable; the added group and old/new versions are traced, and both customer charges remain unchanged. A capacity/cutoff/OSRM failure leaves v1 intact and records triage.
6. Have the runner confirm collection of every manifest Cart at the Consolidation Point with a fresh challenge/code plus photo. Expected: the manifest locks atomically and the Trip becomes in-progress. A later group cannot be appended and receives another Trip. Confirm each house stop separately and retain its evidence/time; all stops must complete before the Trip is complete.
7. Exercise fixtures on both sides of variance: allocated customer Last-Mile revenue above the trip payable and below it. Expected: platform variance in the ledger, unchanged buyer holds, and exactly the accepted one-trip Runner payable.
8. Complete Final Handoff to Buyer One and Buyer Two separately with fresh challenge/code plus photo. No designated-receiver option exists. For Group One, verify Cart A and Cart B each start their own 30-minute dispute clock at their confirmed final handoff; one Cart's dispute does not decide the other.

## 6. Same-day Second-Mile payment and external compensation boundaries

Advance the supported clock through completion and the finance windows after fulfillment evidence is complete.

| Check | Required observation |
|---|---|
| First-Mile weekly | Canonical Settlement produces the eligible Runner leg and automatic weekly provider Dispatch with stable per-leg idempotency |
| Last-Mile weekly | The one optimized-trip Floor Rate produces one Runner obligation and automatic weekly Dispatch; group allocations do not duplicate it |
| No Runners/assignments yet | Scheduler returns zero committed cycles, zero outbox/provider calls, and no zero-value transfer or failure row |
| Second-Mile valid completion | Every required stop and custody evidence is complete; canonical Settlement carries the fixed accepted whole-trip payable into individual same-day Dispatch with per-trip idempotency |
| Second-Mile discrepancy | Actuals and the offer/contract snapshot remain visible; only the affected trip enters manual review without Dispatch, and other completed trips for the same Runner still pay |
| Second-Mile actual variance | Actual weight/volume/distance/route changes affect Platform Logistics Variance and future pricing without changing the buyer quote or accepted Runner payable |
| Cancellation | An accepted unstarted trip pays nothing unless its published offer explicitly included a cancellation amount |
| Consolidation monthly | Actual volume-days are reviewed monthly; write-once manual payment evidence is recorded, no Dispatch and no buyer reprice |
| Sortation Partner | Only external synthetic payroll/invoice references appear; there is no Settlement leg, Manual Logistics Payable, or Dispatch for partner compensation |
| Seller Penalty | Ops review creates a separate-ledger entry with actor/reason; Seller Settlement, buyer quote, and logistics variance are not silently edited |
| Re-drive/retry | Automatic legs/trips no-op safely; manual items never acquire synthetic provider rows; external evidence cannot be replaced |

Attempt to Dispatch before complete evidence, duplicate a same-day trip payment, alter the accepted payable through a worksheet, pay a manual item before review, alter evidence after resolution, create a sortation Settlement leg, or net a Seller Penalty from seller proceeds. Every attempt is a FAIL if accepted.

Reconcile local holds, canonical Settlements, automatic provider test executions, accepted Second-Mile payables, actual-versus-accepted variance, manual payables, external sortation references, Seller Penalties, and platform Last-Mile variance. The unexplained discrepancy budget is zero.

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
10. Inspect Ops: mapped points/restrictions/groups/legs/Pallets/actual and proposed routes, Runner Contract history/inactivation, finance queues, Pallet readiness/Market close, outbox/cron/queue health, offline-pending evidence, unassigned trips, route-cache failures, nonoperational points with goods, and auth/security events are visible without direct database edits.

## 8. Ops graph and point-performance acceptance

1. Open the Ops performance map. Verify that **all** Markets, Sortation/Consolidation Points, Route Restrictions, and actual/proposed routes appear, including `Sortation B → Sortation A`, onward paths, nonoperational resources, and capacity-constrained resources. Inspect point status/capacity and movement direction/state; a multi-hop result must not conceal an inactive, restricted, or unmapped intermediate resource.
2. For every point, inspect separate inbound/outbound Cart and Bag counts, capacity use, average and p95 dwell, on-time dispatch, discrepancy/damage rates, evidence compliance, volume-days/demurrage, cost per Cart/Bag, and platform logistics variance. Trace representative values to their Cart, Pallet, Custody Event, worksheet, invoice, volume-day, and finance sources and verify the observation window and denominator.
3. Create a point/window with no completed sample and another with a genuinely zero count. Expected: unsupported rates, averages, p95, and costs are `null` with an insufficient-sample state, while a real zero remains zero. Missing evidence or late dispatch must not be silently excluded to improve the result.
4. Verify the multi-sortation Cart contributes inbound/outbound and dwell observations at both Sortation B and Sortation A without double-counting its Cart identity. Transfer cost and point cost reconcile to the Execution Plan/finance records without creating Sortation Partner Settlement; the accepted Second-Mile whole-trip payable Dispatches same-day exactly once after valid completion.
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
- Carts are forced into shared First-Mile sortation, a path contains a cycle or violates its multi-Market/single-Market stop rule, an infeasible path wins, or multi-hop bypasses intermediate-point activity, mapping, restrictions, weight/volume capacity, cutoff, detour, or route verification.
- An Execution Plan changes without required Muster coordination/versioning, an assigned trip is silently edited, a buyer-selected collection point changes, a home-delivery Consolidation change adds cost or worsens the quoted arrival range, or any replan reprices a paid Cart.
- Pallet readiness/close automation splits a Cart, exceeds segment capacity, releases unready Pallets from an open Market, omits a closing Market's remaining Pallet without visible triage, or publishes an invalid route/offer.
- The Ops map omits a Market/node/restriction/directed sortation transfer, point performance reports an insufficient sample as zero/success, or Last-Mile customer allocations and the one-trip Runner payable are combined into duplicate pay or buyer repricing.
- A valid Second-Mile trip does not Dispatch its accepted payable individually on the same day, a discrepancy hold blocks an unrelated trip, any trip pays twice, consolidation auto-Dispatches, sortation enters Settlement/Dispatch, Seller Penalties edit canonical proceeds, or manual evidence is rewritten.
- Auth methods create duplicate Participants, recovery succeeds without fresh face, sessions fail required rotation, Legal Identity changes through Profile, or Consumer Policy is bypassed.
- Any test touches staging/production, real identity/payment data, or SMS.

Sign-off requires every numbered scenario PASS, all local automated commands green, zero unexplained finance discrepancies, and an attached evidence table. Otherwise the overhaul remains NOT ACCEPTED. A successful local rehearsal still does not claim staging/production deployment, real biometric/payment assurance, native background behavior, or live retention cleanup.
