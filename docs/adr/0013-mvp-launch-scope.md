# MVP launches in one known market

> **Superseded for the replacement by ADR-0039 through ADR-0043.** The replacement is a clean full replacement with no production-data migration, supports multiple Markets from first release, and removes the one-Market expansion gate and buyer auction/Muster launch model. The launch Market name remains TBD. This ADR preserves the former launch strategy and is not a statement that the replacement has shipped.

The MVP launches in exactly one market — chosen for founder familiarity, Lagos, fresh produce and household staples, dense residential demand within ~3km — and stays there until an ops-health gate is passed (8 consecutive weeks, ≥500 completed trips, <5% dispute rate, ≥60% of trips completing with zero ops intervention, ≥30 repeat buyers).

> **Superseded in part by ADR-0034.** The original decision deferred Trip Auction and Gig Runner onboarding to v2 because day-one Gig liquidity was uncertain and an auction risked being an empty room. Trip Auction and Gig Runner onboarding are now launch scope. Buyer-location Runs use buyer-judged offers; Muster Point Runs remain internally assigned without buyer Runner selection. The standing Internal Runner Floor Rate option preserves delivery supply without automatic selection.

The RunDO and settlement pipeline remain auction-shaped so Runner supply and assignment policies can evolve without changing money doctrine. The launch design and its operational constraints are recorded in ADR-0034 and implemented in the current code; deployment and live staging verification are not implied.

Also deferred: steganographic media signing (MVP uses camera-only capture with server-side signing), USSD flows (SMS notifications only, confirmations in-app), user-entered ratings.

Launch scope includes intents, 1:1 negotiation, ephemeral products, cart with the shared lap-timer, Trip Auction and Gig Runner onboarding, floor-rate delivery and muster points, QR-challenge handoffs with photo evidence, the settlement function with abort/partial rules, computed-metrics reputation, and a minimal ops console whose adjustments are expressed only through the settlement function.

## Consequences

- The remaining deferred capabilities are additions to a working core; nothing shipped is a stub that gets replaced.
- Bringing Trip Auction and Gig Runner onboarding into launch scope adds the selection, eligibility, presence, privacy, and Ops obligations in ADR-0034 without changing settlement doctrine.
- The expansion gate measures ops health, not growth; "60% no-touch trips" is the criterion that proves the machine works without founder presence.
