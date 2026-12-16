# Platform-funded Muster delivery is a manual payable, not Dispatch

> **Superseded for the replacement by ADR-0040 and ADR-0041.** The replacement has no platform-funded Muster Run or Trip Auction expiry. Upfront Delivery Group quotes, one optimized Last-Mile trip Floor Rate, automatic weekly First/Last-Mile Dispatch, manually approved Second-Mile and consolidation finance, external sortation compensation, and separate Seller Penalties replace this model. Commit-before-enqueue and write-once manual evidence remain applicable; this ADR does not claim the replacement finance has shipped.

Muster Point routing always produces a routed Floor Rate Runner delivery basis, independently of the buyer-charging policy. When charging is on, the buyer pays that delivery charge; when it is off, the buyer delivery charge is ₦0 and the platform funds the Runner amount. Platform funding is an explicit platform obligation, never a phantom buyer charge and never authorization for an automatic Flutterwave debit.

## Settlement and ledger amounts

For every Muster Run, Settlement must distinguish the routed gross Runner delivery basis, the actual buyer delivery charge, the normal delivery margin calculated on that gross basis, and the resulting net Runner/pool payable. With charging on, the buyer delivery charge equals the routed basis and there is no platform delivery funding; with charging off, the buyer delivery charge is zero and the platform-funded delivery amount equals the routed basis. The normal delivery-margin deduction still applies in both cases, so the platform-funded gross delivery amount and the smaller net Runner/pool payable are not interchangeable figures.

The buyer capture/hold equals goods plus the actual buyer delivery charge only. It never includes platform funding. The ledger balances with that actual capture plus explicit platform delivery funding, expense, and payable accounts; it must not overstate buyer capture or hide the platform expense by netting it away. The ledger and Ops breakdown show buyer-paid delivery, platform-funded delivery, delivery margin, and net Runner/pool payable separately.

Abort and dispute outcomes use the same canonical Settlement rules without turning platform funding into buyer money. A buyer refund is bounded by the actual hold and its buyer-paid goods and delivery components. Unused or unearned platform funding stays with the platform; it is never refunded to the buyer. Any Runner/pool amount earned under the outcome remains subject to the normal margin and becomes the applicable payable. A later payment or dispute resolution never edits Settlement.

## Manual execution and hold release

A platform-funded Runner/pool amount MUST NOT enter automatic provider Dispatch or auto-debit Flutterwave. The canonical settlement outcome instead projects it as a durable, explicitly **unpaid platform delivery payable** in the ledger and Ops breakdown. It is not a `payment_dispatches` row and must never be represented as `sent`, `queued`, or `completed`. Buyer-paid seller legs and other ordinary provider-dispatchable legs continue through Dispatch normally, with their existing idempotency, retry, audit, and DLQ protections.

The payable is committed with the settlement before applicable payment requests are enqueued. Queue redelivery and settlement re-drive therefore cannot lose it, but neither pays it. Hold reconciliation evaluates the real provider Dispatch legs: the manual payable does not satisfy the provider-row guard, and its unpaid state does not block hold release forever once the buyer-paid provider obligations satisfy that guard. No synthetic provider leg may be created merely to release the hold.

The payable remains visibly unpaid until a separate, reviewed manual payment/resolution records a write-once external reference and evidence. That resolution updates the payable's execution state only; it does not rewrite Settlement, create an ad-hoc transfer decision, or claim that payment occurred before evidence exists.

## Canonical expired no-work Settlement

A buyer-location Trip Auction that reaches its deadline without a selected Runner retires once as an expired, unassigned, no-work Run. Only that path may use Settlement mode `expired`: there must be no assigned Runner, Handoff, or final delivery. Seller proceeds, Runner proceeds, and platform proceeds are zero, and the canonical buyer refund equals the **entire actual buyer hold**, including any excess hold. The payment rail executes that decision normally; no replacement Run, ad-hoc refund, or second Settlement is created.

This is not an abort and does not weaken ADR-0008's partial-refund split for work that started. It also does not limit statutory consumer rights or later lawful complaint handling under ADR-0032.

## Recipient routing

- Every Internal Runner Muster leg—buyer-paid or platform-funded—uses the Run's Ops-only Pool Settlement Account snapshot. Post-PMF eligible Gig Runner Muster legs use the Gig Runner's personal Payout Account. Platform-funded amounts remain manual unpaid payables in either case.
- Pool receipt preserves per-Runner Contribution attribution; paying the pool neither erases nor reassigns the underlying Runner's Run and settlement-leg attribution.
- For buyer-location auction Runs, Internal Runner proceeds use the Run's Pool Settlement Account snapshot. Gig Runner proceeds use the runner's personal resolve-then-save Payout Account, which is required before that runner's first offer.
- Seller proceeds retain the seller-scoped optional resolve-then-save Payout Account. A Pool Settlement Account is never exposed to or reused for a participant switching between Seller and Runner capabilities.

## Consequences

- Commit-before-enqueue still protects execution emission, while the durable payable protects the separate manual obligation. Settlement remains the only money decision; neither Dispatch nor manual resolution may invent amounts or recipients.
- Ops must be able to distinguish an unpaid platform payable from provider payout failure and from a completed manual payment. The payable remains actionable without holding buyer funds hostage.
- The current code implements the payable projection, ledger accounts, and reviewed manual resolution flow; this ADR does not claim deployment or live staging verification.
