# Aborts never refund fully: runner and platform settle partially

When a buyer aborts a trip — voluntarily or in response to a seller's failed stop — the buyer is not made completely whole. The runner earns compensation for completed stops plus partial compensation for the disruption, the platform keeps a partial fee, and the buyer receives the remainder of the buyer-paid components. Sellers at completed stops keep their earmarked payouts; a seller whose stop failed is paid nothing and takes a reputation strike.

The reason is anti-abuse, not revenue: full refunds on abort let a seller with fake buyer accounts cycle trades at zero cost (wash trading for reputation and price-signal poisoning), and let buyers abort frivolously at the runner's expense. Abort friction makes abuse cost real money per cycle. The surprising consequence — a buyer whose trip aborts *because a seller flaked* still pays a partial fee — is accepted deliberately; the buyer's remedy against the failed seller is the refund of that product plus the seller's strike, not a free trip.

*[Amended by ADR-0037: on platform-funded Muster Runs, the abort split still determines earned Runner/pool compensation and margin, but the buyer refund is calculated only from buyer-paid components. Platform funding is neither buyer capture nor a buyer refund source.]*

## Consequences

- The settlement function needs an abort mode with the partial-split rules encoded, not a full-refund shortcut.
- Only completed seller legs pay goods commission; failed legs pay zero. The runner's gross disruption compensation is reduced by the actual delivery margin, capped at that gross amount, and the platform receives actual commissions, the policy fee, and actual margin.
- The buyer refund is the residual of actual buyer-paid goods plus actual buyer delivery capture after gross seller proceeds, gross runner disruption, and the policy fee. It never includes unused platform funding or exceeds the actual buyer hold. Neither platform deduction is an extra buyer charge or refund component.
- For a platform-funded Muster abort, unused or unearned platform funding stays with the platform. Any earned net Runner/pool amount becomes ADR-0037's durable unpaid manual payable, never an automatic Flutterwave debit; its non-payment does not rewrite the abort Settlement.
- Abort policy shares are nonnegative integer basis points and disruption compensation plus platform fee must not exceed 10,000 bps. This guarantees a nonnegative delivery residual for every accepted policy.
- Dispute outcomes that find the platform or a participant at fault can override the friction fee through the normal settlement path, without exceeding the actual buyer hold or refunding platform-only funding to the buyer.
- Canonical `expired` Settlement under ADR-0037 is a separate unassigned, no-work outcome: it refunds the entire actual buyer hold with zero Seller, Runner, and platform proceeds. It is not an abort or an exception for work that started, and it does not limit statutory consumer rights.
