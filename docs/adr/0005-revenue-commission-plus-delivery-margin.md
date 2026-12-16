# Revenue is deducted from goods and delivery proceeds

> **Superseded for the replacement by ADR-0041.** The upfront component quote, fixed-plus-bps margin, standalone Delivery Group Last-Mile quotes, optimized-trip runner Floor Rate, and separated manual finance replace this pricing model. This record remains the history of the legacy settlement deductions; it does not describe the target architecture or imply its implementation.

The platform earns a percentage commission on the value of accepted products, plus a margin on the delivery leg. Both are settlement deductions, not customer surcharges: checkout captures goods plus the actual buyer delivery charge, each completed seller receives goods proceeds less commission, and the runner receives the gross Runner delivery basis less the delivery margin. We rejected flat per-cart fees because they punish small carts, which are the volume base, and goods-only commission because it leaves the platform's unique value — route aggregation and the trust chain — unmonetized.

*[Amended by ADR-0037: this ADR originally assumed that the buyer always funded the full delivery price. Muster Point routing now has a routed Floor Rate Runner basis whether buyer charging is on or off; when off, the buyer delivery charge is ₦0 and explicit platform funding covers the delivery amount.]*

## Consequences

- Buyer-funded settlement splits actual capture among sellers, runner, and platform. A platform-funded Muster settlement additionally records explicit platform delivery funding and the resulting unpaid net Runner/pool payable; it never adds that funding to buyer capture. Platform revenue is the sum of actual per-seller commissions and the actual runner margin, never an additional capture component.
- Commission is rounded down independently per completed seller leg in integer kobo. Delivery margin is capped at the gross runner payout, so participant payouts cannot become negative and platform credit always has a funding source.
- Muster Point Runs monetize through the same delivery-margin deduction on the routed gross Runner basis, including when the buyer pays no delivery charge. Ledger and Ops views distinguish buyer-paid delivery, gross platform-funded delivery, margin, and net Runner/pool payable. The platform-funded payable follows ADR-0037's reviewed manual execution path, not automatic provider Dispatch.
