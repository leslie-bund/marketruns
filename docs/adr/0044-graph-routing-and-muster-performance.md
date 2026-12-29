# Sitewide pallet routing and Muster-controlled execution

**Status: accepted target architecture; not an implementation or deployment claim.**

ADR-0044 replaces the earlier mandatory preconfigured-directed-graph model. Logistics connectivity is derived from eligible points, checkout preserves an immutable customer quote, and Muster coordinates a separate, versioned Execution Plan. Sitewide planning combines Pallet readiness, Market close, Runner capacity, and multi-stop routing without exposing internal mechanics to buyers.

## Buyer checkout and the Quoted Delivery Plan

Every Cart still enters an operational local Sortation Point. A single-Market checkout selects that local Sortation Point automatically; a Market may have multiple eligible Sortation Points.

For a multi-Market Buyer Delivery Group, the buyer selects an eligible Sortation A/B convergence choice and either collection from the nearest eligible Consolidation Point or home delivery. Checkout presents only these buyer choices, with the total delivery charge and estimated arrival range for each. It does not add cheapest/fastest recommendations, alternative collection-point lists, or a separate direct-to-Consolidation routing choice.

Nearest Consolidation Point means the shortest current OSRM travel time to the buyer, using total quoted cost as the tie-breaker. Home delivery uses that nearest eligible point initially; collection uses the buyer-selected nearest point.

The selected convergence and destination determine the initial **Quoted Delivery Plan**. The planner prices the feasible movements for that choice using transport, sortation handling, dwell, capacity, cutoff, and risk inputs. The selected movement and cost inputs are snapshotted into the immutable quote basis. The convergence choice is not a guarantee that execution will physically use that path.

## Derived connectivity and feasibility

Any eligible Sortation Point may be considered for transfer to another eligible Sortation Point or an eligible Consolidation Point without advance route provisioning. Routes exist only as movements within Quoted Delivery Plans, Execution Plans, and Runner Trips. There is no standing route catalogue.

Ops may record **Route Restrictions** between specific directed point pairs. Muster can read but cannot override them. Restrictions constrain new plans without erasing existing goods, quotes, assignments, or custody. They are the only preconfigured point-to-point routing records.

Candidate generation rejects nonoperational, unverified, unmapped, capacity-constrained, cutoff-ineligible, restricted, or cyclic movements. Multi-hop never bypasses an intermediate point's checks. OSRM supplies current distance, duration, and geometry; results are cached for at most 24 hours, and unavailable or expired routing means no quote or new Route Proposal. Straight-line and static routing fallbacks remain forbidden.

## Separate, Muster-controlled Execution Plan

The **Execution Plan** records actual Delivery Legs and Runner Trips independently of the Quoted Delivery Plan. Routine replanning may occur after checkout and after First-Mile pickup until a Cart reaches its final Consolidation Point. It never reprices the buyer, rewrites custody history, or silently changes an assigned Runner.

Before assignment, Muster admins coordinate the involved origin and destination points and have the final verdict on exchange plans. The system may generate and rank suggestions by feasible delivery speed, congestion relief, and operational cost. Underfilled-Pallet exchanges before Market close require this Muster coordination and a manual offer-publication command. Any required destination approval precedes publication.

A buyer-selected collection Consolidation Point remains fixed. For home delivery, the final Consolidation Point may change before Last-Mile dispatch only when the change adds no buyer charge and does not worsen the quoted arrival range.

## Multi-stop Second-Mile Runner Trips

One Second-Mile Runner Trip executes an ordered sequence of facility-to-facility Delivery Legs. Each stop has an explicit manifest of whole Carts or Pallets to unload, load, or leave onboard. An exchange stop may therefore drop Carts for one Consolidation Point, collect Carts for another, and leave through-Carts in the Runner's custody.

Custody changes per Cart only through ADR-0042 evidence. Remaining onboard through a stop does not create a custody transfer. Pallet membership may change only through authorized, evidence-preserving sortation operations; whole-Cart identity is never lost.

Vehicle capacity includes both weight and volume and is checked for every segment after each pickup and drop-off. Declared values support early planning; measured values take precedence once available. Every movement remains acyclic and subject to OSRM feasibility, cutoffs, restrictions, and permitted detours.

A multi-Market Second-Mile Runner Trip has at most **three destination stops after its initial departure point**. A single-Market trip may visit each eligible Sortation Point in that Market at most once and then finish at its final Consolidation Point; it has no smaller numeric stop cap. Feasibility and vehicle capacity still determine whether the complete trip is viable.

## Pallet readiness and sitewide automation

Each Market configures Pallet weight and volume limits and may configure whole-Cart and Bag-count limits. A nonempty Pallet becomes ready when it reaches a configured limit or when the next whole Cart cannot fit without exceeding one. An oversized Cart that cannot fit an empty Pallet enters operational triage; it does not make that empty Pallet ready. A Cart is never split to reach readiness.

The candidate planner considers all Markets, eligible points, ready Pallets, Runner vehicles, active contracts, and Route Restrictions together. A ready Pallet anchors automatic route generation and may be combined with other ready Pallets bound for nearby destinations. Proximity is measured by incremental OSRM detour from the anchor route, not straight-line distance. Every added Pallet must preserve segment capacity, cutoffs, permitted detours, and the applicable stop rule.

When the complete automatic candidate is valid, the system publishes the Runner offer without a separate manual trigger and selects the preferred eligible Runner using the agreed ranking. Muster retains visibility and may pause automation. Invalid candidates enter operational triage without fabricated routes or offers.

At Market close, every remaining Pallet in that Market becomes eligible for automatic routing, whether full or partial. The sitewide planner may combine those Pallets with ready Pallets from other Markets, but does not force unready Pallets from still-open Markets into the plan. Market-close planning first seeks a feasible route for every released Pallet, then minimizes Runner Trip count, total OSRM detour, and operational cost in that order. Missing routing, contracts, or Runner capacity leaves the affected work visibly unresolved for Muster/Ops handling.

## Whole-trip Runner offers and revisions

A Second-Mile Route Proposal covers the entire multi-stop Runner Trip, not one offer per Delivery Leg. It contains the trip version, stop sequence, map geometry, per-stop manifests, segment weights and volumes, ETAs, fixed Runner payable, and compensation basis under ADR-0041.

For manually published offers, the Sortation admin confirms the preferred Runner from the system-ranked eligible list. Automatic offers use the same ranking without manual selection. The preferred Runner receives two minutes of exclusive acceptance, followed by eight minutes open to all eligible enabled channels. The first valid server acceptance atomically assigns the whole trip and closes competing offers. Expiry leaves the trip visibly unassigned; there is no buyer auction or automatic lowest-price award.

Ordinary plan editing ends when a Runner accepts. Muster may withdraw an unaccepted offer or explicitly cancel an accepted but unstarted trip and publish a replacement. Cancellation pays no trip amount unless the published offer explicitly included a cancellation amount. Once movement begins, the accepted payable remains due upon valid completion, subject to discrepancy review. Previous plan, offer, assignment, and worksheet versions remain auditable.

## Buyer-safe tracking

Buyer tracking exposes only ordinary high-level delivery states and the current ETA range. ETA ranges are estimates rather than guaranteed service levels. An approved replan does not generate a notification about internal mechanics, and buyer responses omit intermediate transfers, Execution Plan history, Pallet composition, other buyers/groups, allocation windows, worksheets, compensation, restrictions, and route geometry.

The explicit multi-Market Sortation convergence choice at checkout is a narrow buyer-facing selection contract, not permission to expose internal point operations or tracking detail.

## Ops network and point-performance map

The existing Ops application gains a global map and performance read model covering all Markets, Sortation/Consolidation Points, Route Restrictions, and actual or proposed routes, including sortation transfers and nonoperational or capacity-constrained resources. The map exposes point status/capacity and movement direction/state without hiding an unavailable intermediate node.

For each point, authorized Ops reads distinguish inbound/outbound Cart and Bag counts and provide:

- capacity use;
- average and p95 dwell;
- on-time dispatch;
- discrepancy and damage rates;
- evidence compliance;
- volume-days and demurrage;
- cost per Cart and per Bag; and
- platform logistics variance.

A metric with an insufficient sample is `null` with its sample state visible, never a fabricated zero or an apparently perfect score. Metric definitions retain their denominators, observation windows, and source records. Muster supplies scoped point operations and evidence through edge authority; it does not compute a separate authoritative performance ledger.

These reads reconcile quoted transport/handling assumptions with actual operational and finance records. They do not create Sortation Partner Settlement legs, replace accepted Runner payables, or reprice a buyer.

## Last-Mile economics remain separate

ADR-0041's Last-Mile rule is unchanged: each Buyer Delivery Group has a standalone customer Last-Mile charge, while an optimized multi-group Runner Trip pays one accepted Floor Rate for the whole trip. The platform variance between those customer allocations and the single optimized-trip payable remains distinct from Second-Mile trip, point, and other platform logistics variance. Neither form may be balanced by repricing buyers or manufacturing duplicate Runner obligations.

## Consequences

- Mandatory preconfigured Second-Mile routes, static checkout Cart Paths as execution authority, and pre-pickup-only routine replanning are superseded.
- ADR-0040 allocation applies to a whole Second-Mile Runner Trip, and its buyer-safe rules retain the narrow checkout exception above.
- ADR-0041 governs fixed Second-Mile offer payables, same-day payment, contract snapshots/history, and actual-versus-accepted variance.
- ADR-0042 custody evidence applies independently at every multi-stop pickup and drop-off.
- Local acceptance must cover derived connectivity, multi-Market buyer convergence, multi-stop exchanges, per-segment weight/volume capacity, Pallet readiness, Market-close release, automatic/manual offers, same-day Second-Mile payment, and buyer-safe schemas.
- The planners, operator controls, performance aggregates, and rehearsal controls described here are target work. Neither this ADR nor passing legacy tests establishes implementation, deployment, or live verification.
