# Market Runs

A multi-market errand marketplace: buyers accept fresh seller offers into paid, market-specific Carts, and a coordinated runner and logistics-point network consolidates those Carts for final delivery. Nigeria is the launch geography. This is the target domain language for the replacement architecture in ADR-0039 through ADR-0044, not a claim that it has shipped.

## Language

### Participants

**Participant**:
A person with one canonical marketplace identity. Buying, selling, and running are separate capabilities with their own admission, history, and suspension; a person never needs separate Participant identities for different roles.
_Avoid_: user, account

**Buyer**:
A Participant who posts Intents, accepts Products, pays for goods and the upfront Delivery Quote, and receives the final handoff.
_Avoid_: customer, user, designated receiver

**Seller**:
A Participant who publishes Seller Listings and creates fresh Products in response to demand, either individually or for a registered business. The verified person remains accountable for the Seller capability and its Stores.
_Avoid_: vendor, merchant, shop

**Runner**:
A Participant who accepts and executes Delivery Legs or optimized Runner Trips. A Runner may be an Internal Runner or a Gig Runner.
_Avoid_: delivery agent, rider, runs person

**Internal Runner**:
A Runner engaged through the company's approved internal supply and admitted to an Internal Runner Pool. Internal supply is the default delivery channel until Gig Runner participation is explicitly enabled.

**Gig Runner**:
An independently onboarded Runner with a personal Payout Account who may accept eligible Delivery Legs only where Gig participation has been enabled. Gig Runners never gain the Internal Runner Pool's Seller ↔ Runner switching privilege.

**Internal Runner Application**:
A request to join the company's internal delivery supply. Approval requires a contracted Rider Association and admission to an approved Market pool before internal work can be received.

**Rider Association**:
A contracted organization that supplies Internal Runners. A Runner belongs to exactly one Rider Association at a time; an association may operate approved Internal Runner Pools in multiple Markets.

**Internal Runner Pool**:
The company's internal delivery supply in a Market. A Runner has exactly one active pool in each Market they serve, and every applicable Delivery Leg permanently records its pool.

**Runner Referral Code**:
An optional attribution code entered during Seller onboarding to identify the Internal Runner who referred the Seller. It grants no access to the Seller's identity, credentials, Store, onboarding draft, or payouts and never affects Seller eligibility.

**Sortation Partner**:
An organization compensated through external payroll or invoices for sortation work, wholly outside Settlement and Dispatch. Its staff may hold Muster Organization and Point Roles without becoming payees in a marketplace money leg.

**Mobility Verification**:
Operator approval of vehicle evidence required when a Runner's selected transport mode needs verification. It is distinct from identity verification, association/pool admission, and Reputation.

**Identity Verified Badge**:
A visual indication that a Participant's legal-identity and face verification succeeded. It does not by itself indicate Mobility Verification, Reserved Goods Clearance, or good Reputation.

### Identity and access

**Profile**:
A Participant's editable marketplace presentation, contact details, and preferences, kept separate from verified Legal Identity. Profile changes do not rewrite legal-name or identity-document facts.

**Legal Identity**:
The verified legal-name and identity attributes bound to a Participant through the identity-verification process. It is not an editable display profile and is not created by password, magic-link, or social sign-in alone.

**Trusted Device**:
A device holding a Participant-bound credential after the required fresh-face addition or recovery check. Adding or recovering one rotates applicable sessions and does not create another Participant.

**Biometric Diagnostic Session**:
An explicitly consented, admin-requested staging comparison of one Participant's retained enrollment with a later sign-in or recovery capture. It has bounded retention, no public route, no production enablement, and never creates a separate authentication decision.

**Muster Organization**:
An operational organization whose members staff one or more Sortation or Consolidation Points through the Muster operator app. Membership and Point Roles authorize operations but do not make the organization a domain authority or a Participant.

**Point Role**:
A Muster Organization member's scoped operational permission at a specific logistics point. It does not authorize arbitrary custody, money, or cross-point administration.

### The marketplace

**Market**:
A named geographic zone with its own operating configuration and seller/runner supply. Every Cart belongs to exactly one Market, while a Buyer Delivery Group may coordinate paid Carts from multiple Markets.

**Store**:
A Seller's virtual storefront registered to a particular Market. A Seller has exactly one Store in each Market where they trade; Store registration determines which Intents and Seller Listings belong to that Market.

**Pickup Location**:
A Store's registered physical place for First-Mile Runner collection or the origin of a seller self-submission. It is distinct from a Sortation Point, Consolidation Point, and Custody Event.

**Intent**:
A Buyer's expression of demand for specific goods, created by selecting an active, clearance-eligible Shop Item Dictionary Entry linked by Stores in that Market. It carries the stable dictionary-entry id and Price Band, optional quantity/note, and optional reference media; freeform item names are not accepted.
_Avoid_: order, request, bid (buyer-side)

**Price Band**:
The Buyer's stated price expectation on an Intent. It guides matching and negotiation but never caps a Product; the Buyer decides whether to accept.

**Shop Item Dictionary Entry**:
A global, Ops-curated product-name identity with a stable id, display name, normalized search key, active state, and optional merge target. Seller Shop Item creation may add a missing entry immediately and alert Ops; Buyers cannot create entries.
_Avoid_: product, Seller Listing

**Shop Item**:
A Store's active link to a Shop Item Dictionary Entry, making that entry available for Intent selection in the Store's Market. It is distinct from the Seller Listing's sellable content and the fresh Product's accept-once offer.
_Avoid_: product, Seller Listing

**Seller Listing**:
A Seller's persistent, reusable description and terms for goods, including its listing media. A Listing survives unpaid Cart release and can source successive fresh Products without reviving any retired Product.
_Avoid_: Product, Shop Item

**Reserved Goods**:
An operator-managed class of goods requiring Seller prequalification. A mapped Shop Item or Seller Listing cannot receive new Intents or create new Products without the Seller's current Reserved Goods Clearance.

**Reserved Goods Clearance**:
A Seller-scoped, operator-approved qualification for a particular Reserved Goods class. Its evidence and revalidation are governed by operators and apply across the Seller's Stores while current.

**Product**:
A fresh, accept-once offer created from a Seller Listing in response to an Intent. Acceptance, expiry, withdrawal, or unpaid Cart release retires that Product permanently; later availability comes from a new Product with a new identity, never literal resurrection.
_Avoid_: Seller Listing, seller bid

**Negotiation**:
The private thread between one Buyer and one Seller over a single Product. Only the Buyer who posted the Intent participates, and negotiation history does not transfer to a replacement Product.
_Avoid_: auction, bidding war, room

**Cart**:
A Buyer-owned set of accepted Products from exactly one Market, with a shared pre-payment deadline. Checkout binds a confirmed full-quote Payment Hold and makes it a paid Cart; later grouping does not merge its Market, payment, custody, dispute, or Settlement identity with another Cart.

**Cart Release**:
The atomic release of all unpaid Products when a Cart expires or checkout is abandoned before payment. Every released Product retires; its Seller Listing remains reusable through a fresh Product.

**Abandonment**:
An authoritative server-recorded state for unpaid checkout or fulfillment work that cannot proceed under the domain rules. Client connectivity, presence, or a client assertion cannot by itself abandon work or rewrite custody, assignment, or money.

### Fulfillment

**Buyer Delivery Group**:
The coordination of one Buyer's paid Carts, potentially from multiple Markets, toward one final delivery. Each Cart remains whole and separately identifiable for payment, custody, disputes, and Settlement.
_Avoid_: order, merged cart, pallet

**Delivery Leg**:
One movement in the logistics network: First Mile, Second Mile, or optional Last Mile. A Second-Mile Runner Trip may join an ordered sequence of facility-to-facility Delivery Legs into one accepted piece of work.
_Avoid_: Run, Trip Auction, Dispatch

**First Mile**:
The Delivery Leg from a Seller to the Cart's selected operational local Sortation Point, performed by a Runner or by Seller self-submission. Self-submission enters the same receiving process but creates no fictional Runner movement.

**Second Mile**:
A facility-to-facility Delivery Leg on a Cart Path, including Sortation-to-Sortation transfer and Sortation-to-Consolidation movement, carrying logical Pallets of whole Carts. One accepted multi-stop Runner Trip has one fixed Runner payable, while its Runner Worksheet preserves actual operational values.
_Avoid_: middle mile (in canonical identifiers)

**Quoted Delivery Plan**:
The buyer-selected checkout choice, movement assumptions, points, ETA range, and cost inputs snapshotted as the immutable Delivery Quote basis. It does not guarantee the physical path later used for execution.

**Execution Plan**:
The versioned operational plan of Delivery Legs and Runner Trips used to fulfill a paid Delivery Group. Muster-controlled changes may diverge from the Quoted Delivery Plan without changing its customer charge or custody history.

**Route Restriction**:
An Ops-controlled prohibition on movement from one Logistics Point to another. It constrains new Quoted Delivery Plans and Execution Plans without requiring a preconfigured route catalogue or rewriting existing goods, quotes, assignments, or custody.

**Cart Path**:
One Cart's acyclic sequence of facility-to-facility movements within a Quoted Delivery Plan or Execution Plan, from its local Sortation Point to its final Consolidation Point. The execution sequence may differ from the quoted sequence under Muster-controlled replanning.

**Last Mile**:
The optional Delivery Leg from a Consolidation Point to the Buyer's home. Its customer quote is standalone per Buyer Delivery Group, while an optimized multi-group Runner Trip has one Runner Floor Rate.

**Sortation Point**:
A logistics point that receives First-Mile goods or sortation transfers, weighs and seals whole Carts, and releases them into Second-Mile Pallets. Nonoperational status prevents new quotes/routes, including paths where it is an intermediate node, but does not erase goods already in its custody.

**Second-Mile Trip**:
A Runner Trip executing an ordered sequence of Second-Mile Delivery Legs. Each stop identifies whole Carts or Pallets unloaded, loaded, or left onboard, and custody changes apply per Cart rather than implicitly to the whole trip.

**Consolidation Point**:
A logistics point that receives Second-Mile Pallets, stores whole Carts, and releases optional Last-Mile Runner Trips. Each Buyer Delivery Group has an eligible final Consolidation Point toward which its Carts terminate; its property documents and actual volume-days support operations and monthly finance review.

**Logistics Point**:
A Sortation Point or Consolidation Point in the mapped network. Its operational state constrains new work without rewriting existing goods, quotes, or custody.

**Pallet**:
A logical Second-Mile grouping containing whole Carts, including during a sortation transfer. A Cart cannot be split between Pallets or lose its identity within one, and a Pallet is neither a buyer order nor a money owner.
_Avoid_: physical pallet requirement, merged cart

**Pallet Readiness**:
The state in which a nonempty Pallet reaches a Market-configured weight, volume, or optional Cart/Bag-count limit, or cannot accept the next whole Cart without exceeding one. An oversized Cart cannot make an empty Pallet ready. Ready Pallets become eligible for automatic routing and Runner offers.

**Market Close**:
The Market operating transition that releases every remaining full or partial Pallet in that Market for automatic routing and Runner offers.

**Runner Trip**:
A Runner's accepted route, potentially containing multiple stops and Delivery Legs. A Second-Mile trip has one fixed accepted payable; an optimized Last-Mile trip has one Floor Rate even though each Delivery Group retains its standalone customer quote.

**Route Proposal**:
The complete stop sequence, manifests, distance/duration, map geometry, and compensation basis presented to an eligible Runner before Second-Mile or Last-Mile acceptance. It is an internal supply-chain view and is not buyer-safe response content.

**Right of First Refusal**:
The preferred eligible Runner's initial two-minute opportunity to accept the offered First-Mile Delivery Leg or complete Second/Last-Mile Runner Trip before it opens to all enabled supply channels for eight minutes. It is not a buyer auction or automatic award.

**Custody Event**:
An append-only, Product/Cart/Pallet-aware record of a logistics transfer or exception. Confirmation requires a fresh QR challenge or one-time short code plus a fresh bound photograph; offline submissions remain pending and no custody event auto-confirms.
_Avoid_: sign-off, scan, admin adjustment

**Final Handoff**:
The confirmed delivery of a Buyer Delivery Group's goods to the Buyer, with each contained Cart starting its own 30-minute dispute clock. There is no designated-receiver feature.
_Avoid_: designated receiver, Muster Point Receipt, Buyer Collection

**Runner Contract**:
A versioned, effective-dated record of a Runner's compensation terms and eligibility. Inactive or ineligible versions are excluded from new estimates and offers without rewriting existing quote, offer, or trip snapshots.

**Runner Worksheet**:
The Second-Mile record of actual weight, actual distance, actual volume, route, and contract terms alongside the accepted whole-trip payable and contract snapshot. It supports completion evidence, discrepancy review, and variance reconciliation without repricing a paid Cart or changing the accepted payable.

**Property Document**:
Evidence of a Sortation or Consolidation Point's right and ability to operate. It is retained while the point is active and for 90 days after closure, subject to a specific lawful hold.

### Money

**Delivery Quote**:
The immutable upfront price for a Buyer Delivery Group: fixed Consignment Fees, Sortation Bag Charges, Second Mile calculated over the Quoted Delivery Plan, first 24 hours of Consolidation Storage, any allocated standalone Last-Mile Floor Rate, and fixed-plus-basis-points platform margin. A confirmed hold is required before work; later actuals and Execution Plan changes never reprice it.

**Consignment Fee**:
The fixed upfront charge for a First-Mile seller consignment. It is independent of later measured Second-Mile weight or distance.

**Sortation Bag Charge**:
The upfront charge for sortation bag handling. It does not represent Sortation Partner compensation, which remains outside Settlement and Dispatch.

**Consolidation Storage**:
The storage component whose first 24 hours are included in the upfront Delivery Quote. Actual volume-days are reviewed monthly for partner compensation without changing the paid quote.

**Demurrage**:
The separately reported consequence of chargeable storage beyond the included Consolidation Storage period. Its accrual does not rewrite the original paid Delivery Quote.

**Floor Rate**:
The formulaic runner-payable basis for a standalone Last-Mile Delivery Group quote or one optimized multi-stop Runner Trip. The platform absorbs variance between allocated customer quotes and the single optimized-trip payable.

**Platform Logistics Variance**:
The platform-absorbed difference between quoted or allocated customer logistics charges and actual or optimized logistics obligations. Last-Mile standalone-charge versus one-trip-payable variance remains separately identifiable from Cart Path and point-cost variance; neither reprices a paid Cart.

**Settlement**:
The canonical computation of Seller, Runner, platform, refund, and reviewed logistics obligations for paid Carts and Delivery Legs. Sortation Partner compensation and Seller Penalties are explicit exceptions outside Settlement.
_Avoid_: payout, reconciliation

**Dispatch**:
Provider execution of a Settlement's automatic payment legs, carrying those legs verbatim and never deciding money. First/Last-Mile Runner obligations Dispatch weekly; evidence-valid Second-Mile Runner Trips Dispatch individually on the same day. Consolidation, sortation, Seller Penalty, and held-discrepancy processes do not create synthetic Dispatch rows.

**Payment Hold**:
A server-confirmed buyer charge covering the complete upfront Delivery Quote and goods before fulfillment begins. It survives safe checkout retries, and actual operational discrepancies never create a post-payment top-up or reprice.

**Manual Logistics Payable**:
A durable consolidation or Second-Mile discrepancy obligation released only through the applicable monthly or exception review and write-once payment evidence. Ordinary evidence-valid Second-Mile trips use same-day Dispatch instead. Manual review never changes the buyer's paid quote or an accepted Runner payable.

**Seller Penalty**:
An Ops-reviewed entry in a separate ledger for a Seller sanction. It is not an ad-hoc Settlement deduction, buyer charge, or balancing entry for logistics variance.

**Refund**:
The return of buyer money decided by canonical Settlement and executed through the provider or an honest reviewed manual rail. Ambiguous provider outcomes are reconciled before retry; a refund never decides money.

**Payout Account**:
A Seller's or Gig Runner's personal provider-resolved bank destination. Internal Runner proceeds use the separate Ops-only Pool Settlement Account.

**Pool Settlement Account**:
The operator-configured bank destination for Internal Runner Pool proceeds, snapshotted for the applicable assignment while retaining per-Runner attribution. It is never exposed as a Participant's personal account.

**Runner Contribution**:
The read-only attribution of a Runner's Delivery Legs and resulting payment states through an Internal Runner Pool. It is not a wallet or proof that the pool has paid the Runner.

**Consumer Policy Acceptance**:
A Participant's affirmative acknowledgement of one immutable consumer, returns, and refund policy version. It is separate from authentication, identity/biometric consent, and Trusted Device recovery and never reduces statutory rights.

### Operations and communication

**Reputation**:
A Participant's platform-computed standing based on fulfillment and dispute outcomes. It never uses user-entered star ratings or reviews.

**Presence**:
A time-bounded availability signal derived from fresh permitted telemetry. Loss of Presence affects new-work eligibility but never proves Abandonment, removes durable membership, or rewrites an accepted Delivery Leg.

**Notification**:
A durable in-app record of a marketplace, payment, security, or service event, with best-effort push and transactional email delivery. SMS is not a delivery channel, and an attempted delivery does not replace the durable record.

**Evidence Hold**:
A documented incident or legal reason that pauses deletion of one specific listing, custody, property, or identity artifact. It never changes custody or money and does not grant a new retention period on release.
_Avoid_: permanent retention, evidence freeze
