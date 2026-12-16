# Multi-Market grouped delivery uses three legs and per-leg runner allocation

**Status: accepted target architecture; not an implementation or deployment claim.**

Fulfillment is a coordinated logistics network rather than one auctioned Run per Cart. Paid Carts remain Market-specific, while a Buyer Delivery Group coordinates one buyer's Carts across Markets. Physical movement is divided into explicit Delivery Legs, with whole-Cart consolidation and no buyer Runner auction.

## Delivery Groups, legs, and logical Pallets

A Buyer Delivery Group contains paid Carts for the same buyer and final delivery coordination. Each Cart retains its Market, seller, Product, payment, evidence, dispute, and Settlement identity. A group may span Markets from the first release.

The network has three leg types:

1. **First Mile:** seller to Sortation Point. A Runner may collect the consignment, or the seller may self-submit it at the Sortation Point. Both paths enter the same custody and weighing/sealing process; self-submission does not invent a Runner movement or payout.
2. **Second Mile:** Sortation Point to Consolidation Point. Goods travel in logical Pallets. A Pallet contains **whole Carts**, not individual Products picked apart across Pallets, and a Cart is never split between Pallets to improve utilization. Pallets are logistics groupings, not buyer-visible orders or money owners.
3. **Last Mile:** optional Consolidation Point to the buyer's home. A Delivery Group without home delivery ends at the applicable final handoff; selecting Last Mile does not change the Cart boundaries inside the group.

Sortation and Consolidation Points are operational network nodes with active/nonoperational state. Marking a point nonoperational excludes it from **new** quotes and OSRM route candidates. It does not delete or relocate goods already there, erase custody, auto-confirm a handoff, or rewrite an existing quote. Existing goods require an evidence-preserving operational recovery path.

## No buyer auction; timed per-leg supply access

There is no Trip Auction, buyer counteroffer, or buyer Runner selection. Runner allocation happens independently for each Delivery Leg.

By default, the preferred eligible Internal or Gig Runner for a leg has a **two-minute right of first refusal**. If that runner does not accept, the leg opens to all enabled supply channels for a further **eight minutes**. These are per-leg defaults and may be tuned by operational configuration without changing their order or exclusivity. Only one runner can own an accepted leg; timeout expiry never selects a lowest bidder or declares the buyer's delivery complete.

Gig Runner participation is disabled by default and each Market/network remains **internal-only until explicitly enabled**. Enabling Gig supply makes eligible Gig Runners part of the applicable allocation channels; it does not add buyer selection or weaken presence, capability, payout-account, or assignment checks. A leg left unassigned after its allocation windows remains operationally unresolved and visible to Ops rather than being silently abandoned.

Clients do not own abandonment. Server-side transitions determine it from authoritative workflow state and policy, with stale telemetry treated as evidence rather than permission for a client to rewrite the leg, custody, or Settlement.

## Proposed routes include geometry

Every proposed Second-Mile or Last-Mile runner route includes routable map geometry and stop sequence in the runner/operator schema. The runner must be able to inspect the route before acceptance; a distance/duration scalar alone is insufficient.

OSRM results used for quotes and route proposals may be cached for **at most 24 hours**. If a fresh or unexpired cached OSRM route is unavailable, there is **no quote**. Straight-line distance, static floor-rate estimates, and fabricated geometry are forbidden fallbacks. Nonoperational points are excluded before candidate generation. Geometry and detailed supply-chain routes stay within authorized runner/operator surfaces and are not exposed in buyer-safe responses.

Last-Mile route optimization may combine multiple Buyer Delivery Groups into one Runner Trip. Customer quotes remain standalone per Delivery Group under ADR-0041, while runner acceptance and payable attach to the optimized multi-stop trip as a whole.

## Buyer-safe tracking

Buyer APIs and UI may show that a Cart is paid, being prepared, moving, ready for final handoff, completed, or exception-pending. They must not expose other Carts in a Pallet or Runner Trip, other Delivery Groups on an optimized route, internal point operations, manual compensation worksheets, runner allocation windows, or internal route geometry. Filtering in React components is not sufficient: shared response schemas and server authorization must omit those fields.

## Consequences

- ADR-0034's buyer-judged Trip Auction and one-Run-per-Cart model, ADR-0036's Muster Point Run topology, and the runner-assignment sections of ADR-0027 are superseded for the replacement.
- ADR-0037's auction-expiry Settlement has no counterpart in this model; unassigned legs require operational handling, not an invented no-work auction outcome.
- Logistics acceptance tests must cover seller self-submission, whole-Cart Pallets, two-Market grouping, Gig fallback after explicit enablement, map geometry, nonoperational-point handling, and buyer-safe schemas.
- The two-minute/eight-minute defaults and 24-hour route-cache ceiling are target requirements, not claims about current timers or deployed OSRM behavior.
