# Market Runs

An on-demand errand marketplace: buyers post intents, sellers respond with ephemeral offers, and runners aggregate a buyer's accepted offers into a single delivery trip. Nigeria is the launch geography.

## Language

### Participants

**Participant**:
A person with a single marketplace identity, verified before transacting. Buying is available by default after verification. Seller onboarding remains open, but switching between Seller and Runner capabilities requires active Internal Runner Pool membership. Each capability has its own admission, history, and suspension, and a person never needs separate participant identities for different roles.
_Avoid_: user, account

**Buyer**:
A person who posts intents, accepts offers, and pays for goods + delivery. Goods commission and delivery margin are deducted from seller and runner proceeds at settlement, never added to the buyer's checkout bill.
_Avoid_: customer, user

**Seller**:
A participant who responds to intents with offers, either trading individually or representing a registered business. The verified person remains accountable for the Seller capability. A seller operates one or more stores.
_Avoid_: vendor, merchant, shop

**Runner**:
A person who executes a Run: collecting all items in a cart from their sellers and delivering them. May be an independently onboarded Gig Runner or an Internal Runner.
_Avoid_: delivery agent, rider, runs person

**Gig Runner**:
An independently onboarded runner who may offer to fulfill buyer-location delivery Runs without joining a Rider Association or Internal Runner Pool. At launch, Gig Runners do not participate in Muster Point Runs; after product-market fit, Ops may extend Muster Point eligibility to them. Gig Runners never gain the Internal Runner Pool's Seller ↔ Runner switching privilege.

**Internal Runner Application**:
A request to join the company's internal delivery supply. An applicant cannot receive internal Run offers or assignments; approval requires a contracted Rider Association and admission to an approved Market pool. Gig Runner onboarding does not use this application.

**Runner Referral Code**:
An optional attribution code entered during Seller onboarding to identify the Internal Runner who referred the Seller. It grants no access to the Seller's onboarding draft, identity, credentials, Store, or payouts and never affects Seller eligibility.

**Biometric Diagnostic Session**:
An explicitly consented, admin-requested staging comparison of one participant's retained enrollment with the next sign-in or recovery capture. It records bounded scores/status for seven days and temporary source/model-input images for ten minutes, with earlier admin deletion, no public route, no image/embedding logs, and no production enablement. It never creates a separate authentication decision.

**Mobility Verification**:
Operator approval of vehicle evidence required only when a runner's selected transport mode needs verification. It is distinct from identity verification and from association and pool admission. The approved vehicle status is visible to buyers without exposing the underlying evidence.

**Identity Verified Badge**:
A visual indication that a participant's BVN/NIN and face verification succeeded. It does not by itself indicate Mobility Verification, Reserved Goods Clearance, or good Reputation.

**Rider Association**:
A contracted organization that supplies Internal Runners. A runner belongs to exactly one rider association at a time; an association may operate approved Internal Runner Pools in multiple Markets.

**Internal Runner**:
A runner engaged by the company itself, guaranteeing that every cart has at least one delivery option at the floor rate. At launch, internal runners are members of contracted rider associations rather than employees and require operator approval before receiving Run offers or assignments.

**Internal Runner Pool**:
The company's launch delivery supply in a Market. A runner has exactly one active pool in each Market they serve, and every assigned Run permanently records its pool. Pool transfers affect future Runs only.

**Pool Settlement Account**:
The single operator-configured bank destination for the runner settlement legs earned through one Internal Runner Pool. A current account is required before the pool's runners receive new assignments, and each Run retains the destination configured for its assignment. It is visible only to authorized operators, is distinct from a seller's Payout Account, and does not erase the per-runner attribution of the underlying Runs and settlement legs.

**Runner Contribution**:
The read-only attribution of a runner's Runs and runner settlement legs through an Internal Runner Pool, including their settlement, provider Dispatch, or manual payable states. It is not an editable wallet or proof that the pool has paid the runner.

**Runner Operational Status**:
The buyer-visible facts used to compare runners: current availability, transport mode, Mobility Verification, Reputation, completed-Run count, and current workload. Precise location and private contact details remain withheld until assignment.

### The marketplace

**Market**:
A named geographic zone that locals already recognize (e.g. Balogun, Computer Village), with its own opening and closing times. A cart may only contain products from one market. A zone whose activity outgrows it is subdivided into smaller named zones.

**Store**:
A seller's virtual storefront, registered to a particular market after the seller joins that market. A seller has exactly one store in each market where they trade. The store's registration determines which market it trades in and which sellers an intent can reach. A store with no active Shop Items remains registered but cannot receive Intents or create new Products. Store profile changes require operator approval no earlier than five days after initiation.

**Pickup Location**:
A store's registered physical place for runner collection, carrying an address, GPS pin, and optional instructions within the store's Market. It is distinct from an Exchange Point, which is a custody-transfer event, and from a buyer-facing Muster Point.

**Intent**:
A buyer's expression of demand for specific goods, visible to stores whose shop items match it. An intent carries a required item and Price Band, an optional quantity specification, an optional free-text note, and an optional reference photo or 15-second-maximum video.
_Avoid_: order, request, bid (buyer-side)

**Price Band**:
The buyer's stated price expectation on an intent. It guides matching and negotiation but never caps an offer; sellers may offer above it and the buyer decides.

**Shop Item**:
A persistent catalog entry inside a store, identified by a normalized item name used to match intents to stores. A seller may add and deactivate their own shop items; custom names are usable immediately, while operators control Market-wide normalization, merging, renaming, and deactivation. Variant descriptions and prices belong to the Product and negotiation, not the Shop Item.
_Avoid_: listing, product (for the persistent sense)

**Reserved Goods**:
An operator-managed, platform-wide class of goods requiring seller prequalification. A Shop Item mapped to Reserved Goods cannot receive Intents or be used to create Products without the seller's current Reserved Goods Clearance. Reserved Goods are governance classes, not ephemeral Products.

**Reserved Goods Clearance**:
A seller-scoped, operator-approved qualification for a particular Reserved Goods class, triggered when the seller onboards a mapped Shop Item. Its evidence requirements and revalidation deadline are managed and audited by operators; clearance applies across the seller's Stores while current.

**Product**:
An ephemeral offer created by a seller in response to an intent. It exists only until it is accepted, expired, or withdrawn, and disappears after sale. Its price is explicit; its quantity specification is optional. Its optional photo and 15-second-maximum video become private when the product retires and are retained for a finite support/dispute period. An unaccepted product dies with its intent, and a product released without sale is retired, never resurrected. A product is accepted exactly once.
_Avoid_: listing, seller bid

**Media Hold**:
A documented incident or legal reason that temporarily prevents deletion of a particular retired product's or expired intent's photo or video. It never resurrects the subject, changes a settlement, or applies to unrelated media.
_Avoid_: permanent retention, evidence freeze

**Negotiation**:
The private thread between one buyer and one seller over a single product, in which either side may adjust the price. Only the buyer who posted the intent participates; no other buyers can see or join it.
_Avoid_: auction, bidding war, room

### Fulfillment

**Cart**:
The set of products a buyer has accepted, all belonging to one market, pending checkout. A cart has a single checkout deadline shared by all its products: each new acceptance extends it (up to a fixed ceiling), and on expiry every unbought product retires together.

**Run**:
A single runner's trip collecting every item in one cart from its sellers and delivering them, either to the buyer's location or to a muster point. One runner per cart.
_Avoid_: trip, delivery, dispatch

**Muster Point**:
A named, geolocated location, operated by a partner merchant, where a buyer collects their cart themselves instead of receiving delivery at their own location. The partner is the final exchange point of the Run, and the routed Floor Rate is calculated to that location. At launch, every Muster Point Run is fulfilled internally through an Internal Runner Pool without buyer Runner selection, with its Runner settlement leg paid to the Pool Settlement Account and visible in the Pool's Runner Contribution breakdown. After product-market fit, Ops may extend eligibility to Gig Runners without introducing buyer Runner selection; their Runner settlement legs use their personal Payout Accounts. An operator-controlled charge policy determines whether the buyer pays that delivery charge or the platform funds it; the buyer's quote and receipt always show the delivery charge and total explicitly. A platform-funded net Runner amount remains an unpaid Platform Delivery Payable rather than an automatic provider Dispatch.

**Exchange Point**:
A custody transfer during a run — seller to runner at a pickup, runner to buyer (or muster point) at the end.

**Handoff**:
The confirmation of an exchange point: the runner scans a one-time challenge shown by the other party and attaches photo evidence — the photo is required to confirm; a handoff without it stays pending and is shown to all parties as awaiting photo — and the buyer is notified.
_Avoid_: sign-off, scan

**Muster Point Receipt**:
The custody transfer from a Runner to authorized Muster Point staff, confirmed by a per-transfer challenge and fresh photo evidence. It completes the Run and starts its dispute and settlement clock; it never auto-confirms.

**Muster Point Measurement**:
Operator-observed package weights and Cart details recorded during or after Muster Point Receipt. Scale evidence includes fresh images, the calibrated scale's identity, the operator, and the measurement time. Measurements remain distinct from optional buyer- and seller-declared quantities, appear in the Runner flow, and generate a buyer notification. They inform future pricing models only and never retroactively change the current Cart's quote, charges, or Settlement.

**Buyer Collection**:
The later custody transfer from Muster Point staff to the buyer, confirmed separately by a per-transfer challenge and fresh photo evidence. It never auto-confirms and does not rewrite the completed Run's receipt or measurement history.

**Settlement**:
The computation performed when a run closes that determines seller, runner, platform, refund, and manual payable obligations for completed, partial, aborted, and disputed runs.
_Avoid_: payout, reconciliation

**Dispatch**:
The execution of a settlement's provider-payable legs against payment providers, after the settlement decision. A dispatch carries the settlement record's legs verbatim and never decides money. Reserved for money movement only — never a synonym for a run or delivery. A Platform Delivery Payable is not a Dispatch.

**Payment Hold**:
A buyer's charge confirmed server-side and held against their cart before checkout (`payment_holds`: held → released | partially-refunded | refunded | failed). When payments are required, a checkout must bind a confirmed hold covering goods plus the actual buyer delivery charge; a confirmed hold survives a failed checkout and is reusable on retry. Queue execution and successful Ops replay release it only when required provider Dispatch legs exist and every such leg is sent, queued, or completed; pending or failed provider legs keep it held. An unpaid Platform Delivery Payable neither satisfies nor permanently blocks that provider-leg guard.

**Platform Delivery Payable**:
The durable, explicitly unpaid net runner or pool obligation created when the platform funds a Muster Point delivery. It is committed with Settlement, excluded from automatic provider Dispatch and Flutterwave debit, and shown separately in ledger and Ops breakdowns until a reviewed manual resolution records write-once external payment evidence. It never changes the Settlement amount or becomes buyer money.

**Refund**:
The return of buyer money decided by the settlement, executed by the payments worker after the decision — by provider refund for card charges, an honest `refund-manual` state for methods the system cannot return money through, or `refund-review` when conflicting provider history blocks safe automatic execution. Ambiguous attempts reconcile against provider history before any retry. Admin resolution records write-once evidence and may accept existing provider/manual refunds or permit canonical retry; it never edits the settlement amount. A refund, like a dispatch, never decides money.
_Avoid_: reversal, chargeback

**Consumer Policy Acceptance**:
A participant's affirmative acknowledgement of one immutable version of the consumer, returns and refund policy. It is distinct from identity or biometric consent and does not reduce statutory consumer rights.
_Avoid_: general consent, refund waiver

**Payout Account**:
A seller's or Gig Runner's personal bank destination for settlement payouts, collected resolve-then-save (bank list → provider account-name lookup → save). Resolution at Dispatch is DB-first. Selling is never blocked on having one; a Gig Runner must have one before their first offer. Internal Runner proceeds use the separate, Ops-only Pool Settlement Account.

**Trip Auction**:
After a cart locks, its pending Run remains available to eligible, available runners while the buyer's proposed delivery price stays open. The buyer is advised to start at the Floor Rate; runners use the cart and route details to accept or counteroffer. Each offer is presented to the buyer, who judges price and Runner Operational Status and selects the runner, so the lowest price does not automatically win. The Floor Rate guarantees a delivery option, but no runner is automatically selected. An unselected Run expires ten minutes after checkout or at the Market-close cutoff, whichever comes first.

**Floor Rate**:
The formulaic delivery basis calculated for the routed destination. It advises the buyer's opening Trip Auction price, supplies the standing Internal Runner delivery option, and prices Muster Point delivery when buyer charging is enabled. Platform funding preserves the Runner basis when the Muster Point buyer charge is zero.

**Reputation**:
A participant's standing, computed by the platform from completed trips, abort rates, and dispute outcomes. Reputation is never based on user-entered ratings.
_Avoid_: star ratings, reviews

**Presence**:
A participant's time-bounded, in-Market activity signal, derived from fresh in-geofence GPS and deduplicated heartbeats. Loss of Presence removes new offer eligibility but never removes durable Market membership, Stores, pool membership, or existing Run assignments. Presence is not a guarantee that the participant or device is reachable.
_Avoid_: online status (as a guarantee)

### Communication

**Lead**:
A prospective buyer, seller, runner, or partner who has explicitly asked to receive Market Runs launch and onboarding updates. A lead is not a marketplace participant and has not completed identity verification.
_Avoid_: user, account, Smile ID applicant

**Notification**:
A durable in-app record of a marketplace, payment, security, or service event, optionally delivered in real time while connected or by transactional email. A delivery attempt does not replace the durable record or guarantee receipt.
