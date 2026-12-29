# Upfront logistics pricing and differentiated finance cadence

**Status: accepted target architecture; not an implementation or deployment claim.**

The buyer receives one immutable upfront delivery total before work starts, not the internal supply-chain itemization. Operations records the applicable components separately for pricing and reconciliation. Actual operating measurements and Execution Plan changes do not reprice a paid Cart. Settlement remains the decision boundary for Participant/platform obligations except for the explicitly external sortation-payroll and separate Seller Penalty processes below.

## Upfront quote and confirmed hold

A Delivery Group's standalone customer quote is itemized internally for pricing and finance:

- First-Mile **fixed Consignment Fees**;
- the **Sortation Bag Charge**;
- a Second-Mile charge derived from Bag count, reference weight, the OSRM route, and the average normalized rate of eligible Runners;
- the **first 24 hours of Consolidation Storage**;
- the allocated standalone Last-Mile **Floor Rate** when home delivery is selected; and
- platform margin consisting of a **fixed amount plus basis points**.

Buyer-safe API responses contain only goods, delivery, total, and any outstanding demurrage charges. They do not expose leg components, Runner economics, or platform margin.

Goods and all applicable components are quoted and captured in integer minor units under the payment contracts. The exact allocation/rounding rules belong to the pure pricing function and its tests; no component may be hidden in an unaccounted balancing adjustment.

Checkout requires a server-confirmed hold for the full quote before any fulfillment work begins. Actual weight, distance, volume, storage duration, route composition, eligible-Runner rates, or contract values discovered later are recorded as operational/finance facts. They **never reprice the paid customer quote**, create a top-up, or reduce the confirmed amount after payment. A discrepancy triggers the applicable worksheet or review, not a customer reprice.

The quote is bound to its Quoted Delivery Plan and point snapshots. Later Execution Plans may differ under ADR-0044 without rewriting that quote. A point becoming nonoperational after checkout does not rewrite the quote; existing goods retain evidence-preserving custody and recovery under ADR-0042.

## Last-Mile quote and multi-group Runner payable are different bases

Each Buyer Delivery Group receives its own standalone Last-Mile Floor Rate quote and an allocation of that quote. A Runner who accepts an optimized multi-stop Last-Mile Runner Trip containing multiple Delivery Groups earns **one Floor Rate for the whole trip**, not the sum of the groups' standalone customer Last-Mile quotes.

The platform absorbs the variance in either direction between allocated customer Last-Mile revenue and the optimized trip payable. It may not charge buyers the difference, pay the Runner multiple standalone Floor Rates, or reduce the accepted trip payable because customer allocations were lower. The Runner's proposed route includes the complete optimized geometry under ADR-0040.

## Second-Mile estimate, accepted payable, and contract history

The Muster planning dashboard shows an estimated trip cost while an Execution Plan is being assembled. Publishing a Second-Mile offer converts that planning estimate into a **fixed Runner payable for the whole multi-stop trip**.

The payable uses the estimated OSRM route and the normalized average of active, eligible Second-Mile Runner contracts covering every Market and enabled supply channel involved. Inactive, expired, suspended, or Market-ineligible contracts are excluded. The offer snapshots the contract ids and versions, normalized average, route inputs, and calculated payable. The Runner sees and accepts that exact payable with the complete Route Proposal.

Later actual weight, distance, volume, route, or contract differences do not change the accepted Runner payable. The Runner Worksheet preserves those actuals alongside the accepted offer and contract snapshot for reconciliation and Platform Logistics Variance.

Runner contracts are versioned and effective-dated, retain their history, and may be marked inactive. Inactivation excludes a contract from new estimates and offers without rewriting existing quotes, published offers, accepted trips, or their snapshots. Ops can inspect current and historical contracts and their status changes.

## Finance cadence and execution boundary

| Obligation | Basis | Approval/payment cadence | Automatic provider Dispatch? |
|---|---|---|---|
| First-Mile Runner work | Canonical Settlement for the leg | Weekly | Yes |
| Last-Mile Runner work | One accepted optimized-trip Floor Rate | Weekly | Yes |
| Second-Mile Runner work | One accepted whole-trip payable and completed Runner Worksheet | Same day after valid completion | Yes |
| Consolidation partner compensation | Actual volume-days | Manual review monthly | No |
| Sortation partner compensation | External payroll/invoice process | External to marketplace Settlement | No; outside Settlement entirely |
| Seller Penalty | Ops-reviewed separate-ledger entry | Separate Ops review | No Settlement deduction or Dispatch leg |

A Second-Mile Runner Trip becomes payable when all required stops and custody evidence are complete. Canonical Settlement then carries the accepted whole-trip payable into separate, same-day provider Dispatch with per-trip idempotency, commit-before-enqueue, retries/DLQ, and reconciliation. It is not grouped into an end-of-day Runner batch and does not wait for weekly manual approval.

A trip with a discrepancy or missing evidence enters manual review instead of automatic payment. That hold applies only to the affected trip, not the Runner's other completed trips. An accepted but unstarted cancelled trip has no payable unless its published offer explicitly included a cancellation amount. Once movement begins, the accepted payable remains due upon valid completion, subject to discrepancy review.

Consolidation actual volume-days continue through monthly reviewed manual payment with write-once external evidence. Sortation Partner compensation remains completely outside Settlement and Dispatch, including its payroll/invoice decision. Operational records may link external invoice/payroll references for oversight, but no synthetic Settlement leg, payable, or provider row is created. Seller Penalties are also Ops-reviewed entries in a separate ledger: they are not netted quietly from seller proceeds, added to a buyer quote, or used to balance logistics variance.

Automatic First/Last-Mile payments retain canonical durable Settlement legs, per-leg idempotency, commit-before-enqueue, retry/DLQ, and reconciliation. Manual consolidation and exception-review items never create fake Dispatch rows to satisfy hold-release or reporting checks.

## Consequences

- ADR-0005's goods-commission/delivery-deduction model is superseded for the replacement by the upfront component quote and fixed-plus-bps margin.
- ADR-0037's platform-funded Muster Delivery Payable, zero-buyer-charge policy, and auction-expiry model are superseded. Reviewed manual evidence remains useful doctrine for consolidation and exception review.
- The earlier manual-weekly, non-Dispatch treatment of ordinary Second-Mile Runner work is superseded by fixed whole-trip offers and same-day automatic payment.
- Actual-measurement discrepancies affect operations, reconciliation, Platform Logistics Variance, and future pricing analytics, never an already paid Cart or accepted Second-Mile offer.
- Ops finance must separate automatic weekly First/Last-Mile execution, automatic same-day Second-Mile execution, monthly consolidation review, external sortation invoices/payroll, and Seller Penalties.
- The separate Seller Penalty and demurrage records do not authorize penalty deductions, original-quote changes, or synthetic Dispatch. Local implementation and tests do not establish deployment, legal acceptance, or live payment reconciliation.
