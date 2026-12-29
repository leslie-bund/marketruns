# Multi-Market grouped delivery uses three legs and timed Runner allocation

**Status: accepted target architecture; not an implementation or deployment claim.**

Fulfillment is a coordinated logistics network rather than one auctioned Run per Cart. Paid Carts remain Market-specific, while a Buyer Delivery Group coordinates one buyer's Carts across Markets. Physical movement is divided into explicit Delivery Legs, with whole-Cart consolidation and no buyer Runner auction.

## Delivery Groups, legs, and logical Pallets

A Buyer Delivery Group contains paid Carts for the same buyer and final delivery coordination. Each Cart retains its Market, seller, Product, payment, evidence, dispute, and Settlement identity. A group may span Markets from the first release.

The network has three leg types:

1. **First Mile:** seller to Sortation Point. A Runner may collect the consignment, or the seller may self-submit it at the Sortation Point. Both paths enter the same custody and weighing/sealing process; self-submission does not invent a Runner movement or payout.
2. **Second Mile:** facility-to-facility movement between Sortation Points or from Sortation to Consolidation. Goods travel in logical Pallets containing **whole Carts**, not individual Products picked apart across Pallets. One Second-Mile Runner Trip may execute an ordered sequence of these legs with per-stop loading, unloading, and through-Cart manifests under ADR-0044. A Pallet is neither a buyer-visible order nor a money owner.
3. **Last Mile:** optional Consolidation Point to the buyer's home. A Delivery Group without home delivery ends at the applicable final handoff; selecting Last Mile does not change the Cart boundaries inside the group.

Sortation and Consolidation Points are operational network nodes with active/nonoperational state. Marking a point nonoperational excludes it from **new** quotes and OSRM route candidates. It does not delete or relocate goods already there, erase custody, auto-confirm a handoff, or rewrite an existing quote. Existing goods require an evidence-preserving operational recovery path.

## No buyer auction; timed whole-work supply access

There is no Trip Auction, buyer counteroffer, or buyer Runner selection. First-Mile allocation applies to its Delivery Leg; Second-Mile and optimized Last-Mile allocation applies to the complete Runner Trip.

By default, the preferred eligible Internal or Gig Runner has a **two-minute right of first refusal**. If that Runner does not accept, the work opens to all enabled supply channels for a further **eight minutes**. Only one Runner can own an accepted leg or trip; the first valid server acceptance atomically assigns the entire offered work and closes competing offers. Timeout expiry never selects a lowest bidder or declares the buyer's delivery complete.

Second-Mile offers may be published manually after Muster coordination or automatically through Pallet-readiness and Market-close rules under ADR-0044. Both use the same whole-trip offer and acceptance boundary.

Gig Runner participation is disabled by default and each Market/network remains **internal-only until explicitly enabled**. Enabling Gig supply makes eligible Gig Runners part of the applicable allocation channels; it does not add buyer selection or weaken presence, capability, payout-account, or assignment checks. Work left unassigned after its allocation windows remains operationally unresolved and visible to Muster/Ops rather than being silently abandoned.

Clients do not own abandonment. Server-side transitions determine it from authoritative workflow state and policy, with stale telemetry treated as evidence rather than permission for a client to rewrite the leg, custody, or Settlement.

## Proposed routes include geometry and stop manifests

Every proposed Second-Mile or Last-Mile Runner route includes routable map geometry and stop sequence in the Runner/operator schema. A Second-Mile proposal also includes per-stop loading, unloading, and through-Cart manifests and per-segment weight/volume checks. The Runner must be able to inspect the complete work and compensation basis before acceptance; a distance/duration scalar alone is insufficient.

OSRM results used for quotes and Route Proposals may be cached for **at most 24 hours**. If a fresh or unexpired cached OSRM route is unavailable, there is **no quote or new proposal**. Straight-line distance, static floor-rate estimates, and fabricated geometry are forbidden fallbacks. Nonoperational points and Ops Route Restrictions are excluded before candidate generation. Geometry and detailed supply-chain routes stay within authorized Runner/operator surfaces and are not exposed in buyer-safe responses.

Last-Mile route optimization may combine multiple Buyer Delivery Groups into one Runner Trip. Customer quotes remain standalone per Delivery Group under ADR-0041, while Runner acceptance and payable attach to the optimized multi-stop trip as a whole.

## Buyer-safe tracking

Buyer APIs and UI may show that a Cart is paid, being prepared, moving, ready for final handoff, completed, or exception-pending, together with the current ETA range. They must not expose other Carts in a Pallet or Runner Trip, other Delivery Groups on an optimized route, internal point operations, Execution Plan changes, manual compensation worksheets, Runner allocation windows, or internal route geometry. Approved replans do not generate notifications describing internal mechanics.

The explicit multi-Market Sortation convergence selection in ADR-0044 is a narrow checkout contract. It does not make internal point operations or execution detail buyer-visible. Filtering in React components is insufficient: shared response schemas and server authorization must enforce both boundaries.

## Consequences

- ADR-0034's buyer-judged Trip Auction and one-Run-per-Cart model, ADR-0036's Muster Point Run topology, and the runner-assignment sections of ADR-0027 are superseded for the replacement.
- ADR-0037's auction-expiry Settlement has no counterpart in this model; unassigned work requires operational handling, not an invented no-work auction outcome.
- Logistics acceptance tests must cover seller self-submission, whole-Cart Pallets, two-Market grouping, multi-stop Second-Mile manifests and capacity, Gig fallback after explicit enablement, map geometry, nonoperational-point handling, automatic/manual offer triggers, and buyer-safe schemas.
- The two-minute/eight-minute defaults and 24-hour route-cache ceiling are target requirements, not claims about current timers or deployed OSRM behavior.
