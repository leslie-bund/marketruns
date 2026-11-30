# Disputes resolve evidence-first, and the platform absorbs ambiguous losses

Disputes are resolved first from the evidence layer (signed photos, scan logs, GPS trail), with human review on appeal within 48 hours; outcomes are always expressed through the settlement function, never ad-hoc transfers. In genuinely ambiguous cases the platform absorbs the loss, capped per case, rather than ruling against one side. This is surprising but deliberate: ruling against buyers in ambiguity costs buyers, ruling against runners costs runners, and a capped absorbed loss is cheaper than either churn — it also makes the evidence layer a profit center, since better evidence shrinks the ambiguous bucket.

*[Amended by ADR-0037: platform-funded Muster delivery is not buyer capture or a refundable buyer component. Its earned net Runner/pool amount is a manual platform payable, while unused platform funding remains with the platform.]*

## Consequences

- The platform budgets an ambiguity-loss allowance per market. Actual loss is the minimum of the requested amount, that policy cap, the buyer's residual from actual buyer-paid capture, and the platform revenue available in the disputed run. It is deducted from platform revenue and added to the buyer refund, never introduced as external capture funding.
- Confirmed seller legs pay goods proceeds less per-seller commission. The runner's confirmed-fraction payout is reduced by at most the configured delivery margin; with no gross runner payout there is no delivery-margin revenue.
- Every dispute outcome must be representable as inputs to the settlement function; no side-channel refunds. Buyer refunds are bounded by the actual hold and buyer-paid goods and delivery components, never by unused platform funding. No output is negative.
- Ledger equality uses actual buyer capture plus explicit platform delivery funding, expense, and payable entries where applicable. It never treats platform funding as buyer capture. An earned platform-funded Runner/pool amount remains an unpaid manual payable under ADR-0037 until separately resolved with evidence; that resolution does not edit Settlement.
