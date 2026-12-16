# Per-Cart graph routing and Muster performance observability

**Status: accepted target architecture; not an implementation or deployment claim.**

ADR-0044 corrects the replacement's routing model and expands its operational observability. Mandatory shared sortation was an error in the original local-rehearsal design, not a marketplace invariant. Each paid Cart independently selects a feasible, lowest-cost path through the directed logistics graph to its Buyer Delivery Group's final Consolidation Point.

## Independent Cart paths through a directed graph

Sortation and Consolidation Points are nodes. Explicitly mapped Directed Routes are edges; a Directed Route between two Sortation Points is a sortation transfer, not an implicit consequence of the points sharing a Market or coordinates. Node and Directed Route eligibility includes operational status, explicit Market/point mappings, active route versions, capacity, and cutoffs.

For each Cart, the planner independently selects its first operational local Sortation Point and a directed path from that point to an eligible final Consolidation Point for the Cart's Buyer Delivery Group. First Mile and its cost are Seller/Pickup Location to that chosen Sortation Point, never to a mandatory shared or later point. Carts in the same Delivery Group need not converge at the same first Sortation Point.

A path may go directly from its first Sortation Point to Consolidation or pass through multiple Sortation Points. Paths have a configured bounded hop count and cannot contain cycles. Every facility-to-facility movement, including Sortation to Sortation, is a Second-Mile Trip carrying logical Pallets with whole-Cart identity intact. A transfer neither splits a Cart nor turns a Pallet into a buyer or money owner.

Shared physical sortation remains valid only when explicit mappings make it feasible and it is the cheapest feasible choice for the applicable Cart. It is never required merely to make a multi-Market Delivery Group easy to rehearse or operate.

## Feasible lowest-cost selection, not shortest-line routing

Candidate selection first rejects infeasible nodes, Directed Routes, and paths, then minimizes the quoted total of:

- transport across the applicable directed path;
- sortation handling at each applicable point;
- expected dwell;
- capacity consumption or constraint cost;
- cutoff effects; and
- explicitly configured risk cost.

OSRM supplies current routable distance, duration, and geometry where required, but straight-line or route distance alone is never the optimization objective. Existing OSRM rules remain: results are cached for at most 24 hours, unavailable or expired routing means no quote, and static or straight-line fallbacks are forbidden. The selected path and its cost inputs are snapshotted into the immutable quote basis without exposing internal path geometry or economics to buyers.

A Cart may be replanned only before pickup when its existing path becomes infeasible or policy otherwise permits a pre-pickup change. Replanning cannot reprice the paid Cart, create a top-up or reduction, rewrite custody, or silently change an assigned Runner. If changed work requires different Runner assignment, the existing assignment remains authoritative until the applicable explicit allocation and acceptance transition succeeds. After pickup, exceptions follow the evidence-preserving recovery rules in ADR-0042 rather than unconstrained optimization.

## Ops network and point-performance map

The existing Ops application gains a global map and performance read model covering **all Markets, Sortation/Consolidation Points, and Directed Routes**, including sortation transfers and nonoperational or capacity-constrained resources. The map exposes node status and capacity together with path direction and route state; it must not hide an unavailable intermediate node merely because a multi-hop path exists.

For each point, authorized Ops reads distinguish inbound and outbound Cart and bag counts and provide:

- capacity use;
- average and p95 dwell;
- on-time dispatch;
- discrepancy and damage rates;
- evidence compliance;
- volume-days and demurrage;
- cost per Cart and per bag; and
- platform logistics variance.

A metric with an insufficient sample is `null` with its sample state visible, never a fabricated zero or an apparently perfect score. Metric definitions retain their denominators, observation windows, and source records so that empty, late, missing-evidence, and genuinely zero outcomes remain distinguishable. Muster supplies scoped point operations and evidence through edge authority; it does not compute a separate authoritative performance ledger.

These reads reconcile quoted transport/handling assumptions with actual operational and reviewed finance records. They do not create Sortation Partner Settlement legs, change write-once manual payment evidence, or reprice a buyer.

## Last-Mile economics remain separate

ADR-0041's Last-Mile rule is unchanged: each Buyer Delivery Group has a standalone customer Last-Mile charge, while an optimized multi-group Runner Trip pays one accepted Floor Rate for the whole trip. The platform variance between those customer allocations and the one-trip Runner payable remains distinct from graph-path cost, point cost, and other logistics variance. Neither form of variance may be balanced by repricing buyers, multiplying runner payables, or manufacturing sortation/Second-Mile Dispatch rows.

## Consequences

- ADR-0040's three-leg model remains, but Second Mile expressly includes Sortation-to-Sortation transfers and direct Sortation-to-Consolidation movement; mandatory common first sortation is not part of the target.
- Local acceptance changes from one shared-sortation fixture to per-Market path readiness and explicit direct/multi-hop Cart scenarios. Every intermediate node and directed edge remains subject to operational, mapping, route, capacity, and cutoff checks; multi-hop is not an infrastructure-validation bypass.
- Pricing and reconciliation must retain each Cart's selected path and component inputs while preserving the no-reprice rule and the separate Last-Mile optimization variance.
- Buyer-safe schemas continue to omit internal points, paths, Pallet composition, costs, and route geometry.
- The routing planner, performance aggregates, Ops map, and rehearsal controls described here are target work. Neither this ADR nor a passing legacy test establishes implementation, deployment, or live verification.
