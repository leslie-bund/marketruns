# Upfront logistics quotes and separated manual finance

**Status: accepted target architecture; not an implementation or deployment claim.**

The buyer receives one immutable upfront delivery total before work starts, not the internal supply-chain itemization. Operations records the applicable components separately for pricing and reconciliation. Actual operating measurements do not reprice a paid Cart. Settlement remains the decision boundary for participant/platform obligations except for the explicitly external sortation-payroll and separate Seller Penalty processes below.

## Upfront quote and confirmed hold

A Delivery Group's standalone customer quote is itemized internally for pricing and finance:

- first-Mile **fixed Consignment Fees**;
- the **Sortation Bag Charge**;
- a Second-Mile charge derived from bag count, reference weight, the OSRM route, and the average normalized rate of eligible runners;
- the **first 24 hours of Consolidation Storage**;
- the allocated standalone Last-Mile **Floor Rate** when home delivery is selected; and
- platform margin consisting of a **fixed amount plus basis points**.

Buyer-safe API responses contain only goods, delivery, total, and any outstanding demurrage charges. They do not expose leg components, runner economics, or platform margin.

Goods and all applicable components are quoted and captured in integer minor units under the payment contracts. The exact allocation/rounding rules belong to the pure pricing function and its tests; no component may be hidden in an unaccounted balancing adjustment.

Checkout requires a server-confirmed hold for the full quote before any fulfillment work begins. Actual weight, distance, volume, storage duration, route composition, eligible-runner rates, or contract values discovered later are recorded as operational/finance facts. They **never reprice the paid customer quote**, create a top-up, or reduce the confirmed amount after payment. A discrepancy triggers the applicable worksheet or review, not a customer reprice.

The quote is bound to its route and point snapshots. A point becoming nonoperational after checkout does not rewrite that quote; existing goods continue through evidence-preserving recovery under ADR-0042.

## Last-Mile quote and multi-group runner payable are different bases

Each Buyer Delivery Group receives its own standalone Last-Mile Floor Rate quote and an allocation of that quote. A runner who accepts an optimized multi-stop Last-Mile Runner Trip containing multiple Delivery Groups earns **one Floor Rate for the whole trip**, not the sum of the groups' standalone customer Last-Mile quotes.

The platform absorbs the variance in either direction between allocated customer Last-Mile revenue and the optimized trip payable. It may not charge buyers the difference, pay the runner multiple standalone Floor Rates, or reduce the accepted trip payable because customer allocations were lower. The runner's proposed route includes the complete optimized geometry under ADR-0040.

## Finance cadence and execution boundary

| Obligation | Basis | Approval/payment cadence | Automatic provider Dispatch? |
|---|---|---|---|
| First-Mile runner work | Canonical Settlement for the leg | Weekly | Yes |
| Last-Mile runner work | One accepted optimized-trip Floor Rate | Weekly | Yes |
| Second-Mile runner work | Runner Worksheet containing actual weight, actual distance, and contract terms | Manual approval weekly | No |
| Consolidation partner compensation | Actual volume-days | Manual review monthly | No |
| Sortation partner compensation | External payroll/invoice process | External to marketplace Settlement | No; outside Settlement entirely |
| Seller Penalty | Ops-reviewed separate-ledger entry | Separate Ops review | No Settlement deduction or Dispatch leg |

Second-Mile Runner Worksheets preserve declared/reference values separately from actual values and record the reviewer and approval. Weekly approval authorizes the reviewed manual payment process; it does not create a provider Dispatch or reprice the buyer. Consolidation actual volume-days likewise produce a monthly reviewed payable, not an automatic Dispatch. Both retain write-once external payment evidence and remain distinguishable from pending, paid, and rejected items.

Sortation partner compensation is completely outside Settlement and Dispatch, including its payroll/invoice decision. Operational records may link the external invoice/payroll reference for oversight, but no synthetic Settlement leg, payable, or provider row is created. Seller Penalties are also Ops-reviewed entries in a separate ledger: they are not netted quietly from seller proceeds, added to a buyer quote, or used to balance logistics variance.

Automatic weekly First/Last-Mile payments still use canonical durable Settlement legs, per-leg idempotency, commit-before-enqueue, retry/DLQ, and reconciliation. Manual Second-Mile/consolidation items never create fake Dispatch rows to satisfy hold-release or reporting checks.

## Consequences

- ADR-0005's goods-commission/delivery-deduction model is superseded for the replacement by the upfront component quote and fixed-plus-bps margin.
- ADR-0037's platform-funded Muster Delivery Payable, zero-buyer-charge policy, and auction-expiry model are superseded. Reviewed manual evidence remains useful doctrine, but the new manual Second-Mile/consolidation obligations are different domain records.
- Actual-measurement discrepancies affect only future pricing analytics and the explicitly defined manual finance bases, never an already paid Cart.
- Ops finance must separate automatic weekly runner execution, weekly worksheet approval, monthly consolidation review, external sortation invoices/payroll, and Seller Penalties.
- The separate Seller Penalty and demurrage records do not authorize penalty deductions, original-quote changes, or synthetic Dispatch. Local implementation and Docker-backed tests do not establish deployment, legal acceptance, or live payment reconciliation.
