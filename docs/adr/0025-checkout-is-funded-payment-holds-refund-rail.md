# Checkout is funded: collection, holds, the refund rail, and payout accounts

> **Amended for the replacement by ADR-0039 and ADR-0041.** A confirmed hold is mandatory before work and covers the full immutable upfront quote, not merely goods plus an auction/Muster delivery charge. Durable checkout precedes live-object deletion and uses the transactional outbox. Server-side provider verification, retry-safe holds, canonical refunds, and provider-history reconciliation survive; the legacy optional-payment and pricing details below do not describe the target.

ADR-0023 dispatched settlement money out; ADR-0024 landed Flutterwave as the payout dispatcher and recorded honestly that buyer collection and refunds — the money coming *in* — remained unintegrated. This ADR closes that side: the buyer funds checkout with a card/bank-transfer/USSD charge, the edge holds the money against the cart, the settlement function still decides everything, and the refund rail is what carries the settlement's buyer refund back out. One sentence of doctrine survives all of it: **money-in is now real, and the settlement function is still the only money decision.**

## Server-side verify is the doctrine

The client collects the charge (Flutterwave Standard, webview, via the official `flutterwave-react-native` package) and then *reports* it. Nothing the client reports is trusted: `POST /payments/charges/confirm` re-verifies the charge against the provider's verify API and cross-checks amount, currency, and status before a hold exists. The check is recorded in the usual place — the provider name appears only in the `apps/payments/src/flutterwave/` quarantine, and the hold table deliberately carries `providerTxId`, not `flwTxId` (ADR-0009).

## The hold lifecycle

`payment_holds` (migration 0007) is the money-in ledger: `txRef` unique, `providerTxId`, `cartId`, `buyerId`, `amountKobo`, and status `held → released | partially-refunded | refunded | failed`. A confirmed hold is bound to the run at checkout (hold → `runId`), and a confirmed hold is **reusable** — a checkout retry after a failure presents "payment confirmed" rather than charging the buyer twice. *[Amended: the retry path is completed in ADR-0026 — a retry against a cart that already retired at checkout now answers 409 `cart-already-checked-out` with the runId (the checkout tombstone), so a lost checkout response recovers its run and can never seed a second one.]* Queue execution and successful Ops replay share one release guard for provider execution: at least one dispatch row must exist when provider payout legs are required, and every provider Dispatch leg must be `sent`, `queued`, or `completed`; pending or failed provider legs keep the hold blocked. *[Amended by ADR-0037: a durable unpaid platform delivery payable is not a Dispatch row, never satisfies this guard, and does not by itself block release forever once the actual buyer-paid provider obligations satisfy it. No synthetic provider row may be created for the payable.]*

## Checkout gating is opt-in, and dev stays unpaid

Proto `checkout.requested` gained an optional `paymentRef`. When the edge env `PAYMENTS_REQUIRED` is truthy, CartDO requires a confirmed hold matching cart and buyer for goods plus the actual buyer delivery charge, then binds hold → run. *[Amended by ADR-0037: the Muster delivery component is the routed Floor Rate when buyer charging is on and ₦0 when charging is off. Platform-funded delivery is never added to the required capture/hold.]* **The dev default is OFF** — unpaid checkout is unchanged, and the whole stack still runs with zero secrets. The gate is doctrine-shaped, not mandate-shaped: collection is a posture you turn on, and the gating check happens in the object that already owns the cart deadline.

## The refund rail: method determines honesty

After the archive commits a settlement whose outcome carries `buyerRefundKobo > 0`, it emits `payment.refund-requested` with the canonical idempotency key (ADR-0029). The payments worker consumes it and the refund path is method-dependent, recorded honestly:

| Charge method | Refund path |
|---|---|
| Card | Provider refund API (partial supported) |
| Bank transfer / USSD | Terminal `refund-manual` — needs buyer bank details the system doesn't collect |

The non-card row is the same gap class payouts once had before ADR-0024's recipient seam: the system doesn't hold the destination account, so rather than fudging it the refund lands as an explicit, honest terminal state. `payment_refunds` (migration 0007) makes exactly-once structural — `settlementRecordId` unique, one refund record per settlement by construction. Refund-exceeds-hold and provider failures go to `failed` with backoff and the DLQ, same posture as dispatch (ADR-0023).

## Ambiguous provider outcomes reconcile before retry

A network failure, malformed response, or accepted response without a refund id is `indeterminate`, never proof that no refund occurred. The first attempt records `failed` and retries; before any subsequent refund POST, the worker calls `GET /v3/refunds?id=<original-transaction-id>` and reconciles exact transaction, kobo amount, and settlement comment. One exact accepted match is adopted with its provider reference and no second POST. A lookup with no accepted refund permits one new attempt; another lookup failure retries the lookup only.

Multiple exact matches, unexpected accepted history, or conflicting states become terminal-for-automation `refund-review` (migration 0017). Queue redelivery and settlement re-drive skip those rows until Ops establishes provider truth. Full and partial refunds use the same guard because v3 refund deduplication is not assumed. Reconciliation reads provider state only—it never changes the settlement's amount or creates a new money decision.

ADR-0030 adds the operator resolution path: a write-once evidence record can accept an existing provider refund, complete a manual refund, or permit a reviewed retry. Accept/manual resolution updates refund and hold state atomically; retry commits first and then enqueues only the canonical request. It never accepts an amount or calls the provider directly.

## Payout accounts: resolve-then-save, DB-first

ADR-0024's `DevRecipientResolver` — env map plus Flutterwave test accounts — is now the *fallback*, not the mechanism. Seller onboarding collects payout details the way the provider wants them: `GET /payments/banks` (6-hour cache) → `POST /payments/payout-accounts/resolve` (provider account-name lookup, so the seller confirms the name the bank returns) → `POST /payments/payout-accounts` (save). The `payout_accounts` table (migration 0007) is the store, and the `RecipientResolver` resolution order is now **DB-first, env-map fallback, test accounts last**. Selling is never blocked on it — the seller home shows the masked account with a change path, and an unresolved recipient still fails honestly as `recipient-unresolved`.

Every non-webhook payment-worker HTTP route requires edge-to-worker service authentication through `PAYMENTS_INTERNAL_TOKEN`; missing deployed configuration fails closed. The public edge proxy exposes only charge confirmation, the bank directory, and payout-account management—internal hold/refund reads and run binding are reachable only through CartDO or the guarded Ops proxies. Client-supplied internal and participant headers are never trusted. Provider webhooks remain public only through their own provider-hash verification, while charge confirmation uses service authentication but no participant identity.

Payout-account management additionally accepts participant identity only from the edge's resolved session; the payments worker requires seller/runner role and exact participant equality for resolve/save/read/revoke. Client-supplied ids cannot select another participant's account, and saved-account responses mask all but the last four digits. The explicitly gated `ALLOW_HEADER_AUTH=true` demo remains available only when enabled on both workers.

*[Amended by ADR-0037: seller Payout Accounts remain seller-scoped and optional. Internal Runner proceeds use the Run's Ops-only Pool Settlement Account snapshot, never a pool account exposed through Seller ↔ Runner switching. A Gig Runner's personal resolve-then-save Payout Account is required before the first buyer-location auction offer and receives post-PMF Muster proceeds; platform-funded amounts still remain manual unpaid payables rather than automatic provider transfers.]*

## The estimated-delivery caveat

For buyer-paid delivery, the charge amount is goods + **estimated** delivery: the routed floor rate is only known server-side at checkout (OSRM is called there, per ADR-0010's mapping), so the mobile client charges against its own estimate and the CartDO gate cross-checks — a shortfall is refused, not clamped. The recorded follow-up is a public quote endpoint so the client can charge the real number instead of an estimate it has to defend. *[Amended by ADR-0037: when Muster buyer charging is off, the actual buyer delivery component is ₦0; neither an estimated nor routed Floor Rate may be added as a platform subsidy to the buyer's charge.]*

## Follow-ups recorded, not hidden

- **Quote endpoint** — replace the estimated-delivery charge with the routed floor rate (above).
- **Ops dashboard surfacing** — `/ops/api/admin/holds` and `/ops/api/admin/refunds` proxy reads exist; the dashboard UI that surfaces them does not. Money-in is observable by API, not yet by console.
- **Non-card refunds** — `refund-manual` retires when buyer payout details are collected, the same way `DevRecipientResolver` retired.

## Consequences

- ADR-0024's open follow-up is closed: checkout is funded, and the money-in side has the same discipline as money-out — provider-quarantined, idempotent by schema, DLQ'd on failure, honest about gaps.
- ADR-0007 is reinforced from the other direction: the hold funds the cart, the settlement decides, the refund rail executes the buyer leg — no new money decision appeared anywhere in this work.
- The dev posture is unchanged: `PAYMENTS_REQUIRED` off, unpaid checkout, zero secrets. Collection is additive.
- Seller onboarding now carries the payout detail it always needed; the recipient seam ADR-0024 priced as a seam has its real implementation, and the dev resolver is demoted to fallback.
