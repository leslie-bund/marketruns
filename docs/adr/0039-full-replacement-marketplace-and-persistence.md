# Full-replacement marketplace architecture with durable logistics records

**Status: accepted target architecture; not an implementation or deployment claim.**

The marketplace, fulfillment, pricing, identity, and operator-model overhaul in ADR-0039 through ADR-0043 is a **full replacement** of the current product architecture, not an incremental migration of the existing auction/Muster Point system. The replacement starts from a clean data model: there will be **no production-data migration** from the legacy marketplace. Existing ADRs and runbooks remain useful history, but an ADR's statement that current code implements an old design is not evidence that the replacement has shipped.

## Reusable listings, fresh Products, and paid Carts

A Seller Listing is persistent and reusable. It owns the seller's durable description, terms, and listing media; a Shop Item links a global dictionary entry to a Store and makes it available for selection in that Market. Intents and Products retain the stable dictionary-entry id. A seller responds to demand by creating a fresh, accept-once Product from a Seller Listing. Acceptance consumes that Product, never the Listing.

When an unpaid Cart releases a Product, the Product is retired. The Seller Listing remains available and may source a **new** Product with a new identity and acceptance lifecycle. Reusing the Listing is not literal resurrection of the retired Product and must not restore its id, prior acceptance, negotiation, or retirement history. ProductDO remains the serialization boundary for negotiation and accept-once behavior; CartDO remains the boundary for each buyer/market Cart and its deadline.

Abandonment is server-authoritative. Clients may report connectivity, presence, or intent, but they cannot declare a Cart, Delivery Leg, or Runner Trip abandoned and thereby rewrite custody, assignment, or money. The server records abandonment through its domain transitions and preserves the evidence needed for human exception handling.

Checkout creates paid, single-Market Carts. A confirmed hold covering the immutable upfront quote is required before fulfillment work begins. Paid Carts belonging to one buyer can then be joined in a multi-Market Buyer Delivery Group under ADR-0040; grouping never turns a Cart into a cross-Market basket or merges its financial identity into another Cart.

## One Postgres, bounded concurrency objects, and an outbox

There is **one Postgres system of record**, including the ledger. It is not sharded. Schemas and migrations are bundled with the domain that owns them rather than centralized as one marketplace-wide migration authority; cross-domain references use stable ids and explicit contracts. This changes ADR-0010's state mapping and the old centralized migration layout without changing ADR-0011's Postgres doctrine.

ProductDO and CartDO are retained only where serialized live concurrency is valuable. The logistics network—points, Buyer Delivery Groups, Delivery Legs, logical Pallets, custody history, Runner Worksheets, finance reviews, and operator reads—is durable Postgres CRUD, **not a Durable Object per object**. Legacy RunDO-centered logistics is not the target model. Postgres records support listing, oversight, reconciliation, and route/network queries directly.

Queues and Cron Triggers own asynchronous execution and scheduled timers; the old rule that every timer must be a Durable Object alarm is superseded. A transactional outbox commits domain records and their outgoing queue messages in one Postgres transaction. Consumers remain idempotent, retries and dead-letter handling remain mandatory, and money emission retains ADR-0029's commit-before-enqueue rule.

Checkout is durable before any live Cart/Product state is deleted. A client timeout, archive delay, or queue redelivery must be able to recover the same paid Cart and its Delivery Group without a second charge or a new fulfillment graph. Retirement after durable checkout is cleanup, not the moment at which the paid order becomes real.

## Buyer safety and communications

Buyer-facing UI and shared API schemas expose the buyer's Carts, charge, delivery progress, current ETA range, and final handoff without exposing the internal supply chain. The explicit multi-Market Sortation convergence selection under ADR-0044 is a narrow checkout contract; it does not expose internal point operations or execution detail. Consolidation operations, logical Pallet composition, Execution Plan changes, other buyers' Carts, internal Runner compensation, finance, and proposed multi-stop Runner routes are never buyer response fields merely because an internal screen needs them. Approved internal replans do not create buyer notifications. This is a server-side schema and authorization boundary, not just hidden mobile presentation.

Notifications use durable in-app records, push, and transactional email. SMS is not a notification channel. Push and email delivery remain best-effort around the durable record.

## Multi-Market from the first release

The replacement supports multiple Markets from its first release, including Buyer Delivery Groups across Markets. There is no single-Market expansion gate and no deferred multi-Market data-model conversion. Local acceptance must exercise at least two Markets. The founder still has not chosen the launch Market name; multi-Market capability does not decide or imply that name.

## Consequences

- ADR-0010, ADR-0013, and implementation-specific portions of ADR-0017 are superseded for the replacement as noted in those records; ADR-0011's single durable Postgres/ledger principle remains.
- Existing production-shaped data is not a compatibility constraint. Cutover planning must provision the replacement cleanly and must not claim to preserve legacy Carts, Runs, auctions, Muster records, or financial projections through a migration that has deliberately been rejected.
- Domain-bundled migrations still require ordered, reviewed application and environment-specific verification. They do not permit independent databases, sharding, or ad-hoc cross-domain table edits.
- New code and tests must distinguish persistent Seller Listings from retired Products, paid Carts from Delivery Groups, and queued work from committed outbox records.
- This ADR records decisions only. Replacement applications, schemas, routes, migrations, UI, deployment, and live verification remain to be implemented.
