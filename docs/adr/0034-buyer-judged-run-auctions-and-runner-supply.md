# Buyer-judged Run auctions and Runner supply

**Status: superseded for the replacement by ADR-0040; retained as legacy implementation history.**

> The replacement has no buyer Runner auction or one-Run-per-Cart assignment. It uses independent Delivery Legs, a two-minute preferred-runner right of first refusal, an eight-minute all-enabled-channel window, internal-only defaults until Gig enablement, and map-bearing Second/Last-Mile proposals. Presence remains evidence rather than automatic reassignment authority. This ADR's implementation statements do not describe the target or imply its deployment.

Trip Auction and Gig Runner onboarding are launch scope, superseding their deferral in ADR-0013. Launch delivery distinguishes buyer-judged buyer-location Runs from internally assigned Muster Point Runs, while presence, battery, and privacy rules constrain new work without silently rewriting work already assigned. The current code implements these controls; this ADR does not claim deployment or live staging verification.

## Buyer-location Runs use a buyer-judged Trip Auction

After checkout creates a pending Run for buyer-location delivery, the buyer proposes a delivery price, advised by the Floor Rate. Eligible, available Internal and Gig Runners use the cart and route details to accept that price or make a counteroffer. Each Runner's offer is private between that Runner and the buyer and remains binding until its expiry. An offer expires **two minutes after creation**, or at the Run's Trip Auction expiry if that is sooner. Each Runner has one binding offer per Run: exact idempotent replay returns the existing offer, but withdrawal and replacement are not available. An expired offer cannot be selected.

The buyer judges offers by price together with Runner Operational Status and explicitly selects a Runner. The platform never selects the lowest-priced offer and never auto-selects a Runner when a timer expires. A pending Run expires ten minutes after checkout or at the Market-close cutoff, whichever comes first.

A standing Internal Runner option at the Floor Rate preserves a delivery option for every cart. It does not bypass buyer selection or make an Internal Runner the automatic winner.

Selection reconciles the offer against the buyer's confirmed delivery hold. A higher-priced selection remains pending until an exact, confirmed top-up is bound; an over-large top-up does not assign the Runner. A lower-priced selection leaves the excess hold for the canonical Settlement refund. If the auction expires without a winner, ADR-0037's canonical `expired` no-work Settlement refunds the entire actual buyer hold with zero Seller, Runner, and platform proceeds.

**Rationale:** price discovery is useful at launch only if the buyer can weigh trust and capacity as well as price. Private, binding offers permit negotiation without a public bidding war; explicit selection avoids turning a liquidity safeguard or timer into an unstated assignment policy.

## Muster Point Runs remain internally assigned

Muster Point Runs never use buyer Runner selection. At launch they are assigned internally through an Internal Runner Pool, with the assignment and subsequent operational state visible to Ops. This assignment path is not a Trip Auction and does not create buyer-visible Runner offers.

The design pre-positions an Ops-controlled, per-Market switch that may make Gig Runners eligible for Muster Point Runs after product-market fit. The switch is disabled during initial go-to-market. Enabling it changes Runner eligibility only: it does not introduce buyer Runner selection, automatic reassignment, or any change to Settlement.

## Pool membership and Runner comparison

An Internal Runner has exactly one active Internal Runner Pool in each Market they serve. Every Run permanently snapshots the Runner's pool at assignment; later pool transfers affect future Runs only. Payout-account and ledger mechanics are deferred to ADR-0037.

Runner Operational Status comprises current availability, transport mode, Mobility Verification, Reputation, completed-Run count, and current workload. Buyers may use these facts to compare offers. A Runner's precise location and private contact details remain private until disclosure is authorized by assignment or another explicit operational authorization.

**Rationale:** a permanent pool snapshot preserves historical accountability while allowing future supply changes. A bounded operational profile supports buyer judgment without turning discovery into unrestricted tracking or contact disclosure.

## Presence controls availability, not membership or assigned Runs

Presence is distinct from durable Market, Store, Rider Association, and Internal Runner Pool membership. A Runner is available for new work only with fresh in-geofence GPS and current heartbeat evidence. Leaving the geofence or allowing either signal to become stale removes availability for new offers and assignments; it does not remove memberships or existing Run assignments.

If Presence is lost during an existing Run, the system alerts Ops for human review. It does not automatically reassign the Run. A Runner may have only one active Run at a time, regardless of Runner kind or delivery destination.

**Rationale:** telemetry can establish a time-bounded eligibility signal, but it cannot prove that a person has abandoned a Run. Separating availability from membership and assignment avoids both stale discovery and destructive automated recovery.

## Battery is a gate for new work and an alert during a Run

Before a Runner makes a Trip Auction offer or accepts a Muster Point Run, the device must report battery level **at least 50%, inclusive**. A reading below 50% blocks that new work, with retry permitted when the requirement is satisfied; it does not suspend membership or alter an existing Run.

If battery level crosses below 50% during an active Run, the Runner and Ops receive deduplicated alerts linking the relevant Run and authorized contact details. The crossing does not automatically assign another Runner and does not change the Run's Settlement.

Background geofence, heartbeat, and battery telemetry is best-effort. Server-side expiry must handle missing or stale signals, and collection requires the applicable operating-system permissions, clear privacy disclosure and consent, data minimization, and access controls. Telemetry is never a guarantee that a Runner, device, or delivery remains reachable or will complete.

## Consequences

- ADR-0013's auction and Gig Runner deferral and ADR-0027's general atomic-claim assignment model are superseded as recorded in those ADRs; exclusive one-Runner ownership and one-active-Run limits remain.
- Run assignment must preserve offer privacy and expiry, buyer selection, pool snapshots, and the separate Muster Point path without lowest-price or timeout automation.
- Eligibility checks must fail closed for new work when required fresh Presence or battery evidence is absent, while stale background telemetry must not trigger automatic reassignment or Settlement changes.
- Ops needs visibility and deduplicated alerts for assigned-Run risk, but human review remains the escape hatch rather than automated Runner replacement.
- Enabling post-PMF Gig Muster eligibility is a per-Market operational action, initially disabled; it does not change buyer-location auction rules or money doctrine.
- Current implementation, mobile permission flows, privacy copy, operational procedures, and tests cover these decisions. Native background behavior, deployment, and live staging verification remain environment-specific checks and are not claimed here.
