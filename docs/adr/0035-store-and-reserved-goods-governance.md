# Store governance and Reserved Goods clearance

**Status: accepted**

Seller participation remains open after universal identity verification and acceptance of the Seller role commitments. The current code implements this owner-confirmed governance for Stores, Shop Items, and Reserved Goods; this ADR does not claim deployment or live staging verification. Open activation is balanced by operator control over consequential profile changes, global dictionary curation, and restricted-goods eligibility.

## Seller and Store activation

A Seller may trade as an individual or represent a business, but an accountable verified person always stands behind the Seller capability. After joining a Market, the Seller has exactly one Store in that Market. The initial Store activates immediately once it has at least one active Shop Item; activation does not require a separate operator approval queue.

A Store's Pickup Location is its address, GPS pin, and optional collection instructions within its Market. It is the registered place for Runner collection, not an Exchange Point custody-transfer event or a buyer-facing Muster Point.

Later changes to the Store name, Pickup Location, or collection instructions require Ops approval no earlier than 120 elapsed hours after submission. The existing profile remains active during review. Any revision restarts the full waiting period from the latest submission, and approved changes do not rewrite the Store and Pickup Location snapshots retained by existing Runs. This cooling-off period protects pickup continuity and gives Ops time to review changes without introducing an approval barrier to initial selling.

## Shop Items and market vocabulary

Sellers add and deactivate their own Shop Items by selecting global dictionary entries. If quick search finds no suitable entry, the Seller's Shop Item flow creates it immediately in the global dictionary and alerts Ops. Ops owns audited global renaming, merging, deactivation, and review of seller-created entries. A Shop Item links a stable dictionary-entry id to a Store; variants and prices belong to the ephemeral Product, and both buyer and Seller quantity declarations are optional.

Buyer Intents are selection-only. Buyers quick-search the active, clearance-eligible entries linked by Stores in their Market, and the server rejects an Intent whose selected dictionary id is unavailable or ineligible. Buyer free text cannot create dictionary entries or bypass that selection check.

A Store with no active Shop Items persists and retains its Market membership, but receives no Intents and cannot create Products. Removing the last active item therefore stops new work without deleting the Store or its history.

## Reserved Goods and clearance

Ops manages universal Reserved Goods classes across Markets, including mappings from Shop Item names and aliases to those classes. These governance classes sit above the global Shop Item dictionary and preserve their existing clearance behavior. Every mapped class requires seller-scoped, class-specific clearance; no mapped class is exempt. Clearance applies across the Seller's Stores while current. Dictionary rename and merge operations preserve applicable mappings and cannot bypass clearance.

A Seller must hold current clearance before a mapped Shop Item can receive Intents or be used to create Products. Mapping an existing Shop Item applies the same restriction immediately. Ops manages evidence requirements, clearance statuses, revalidation deadlines, expiry alerts, and the audit trail. Clearance expiry or revocation blocks new Intent delivery and Product creation, but does not rewrite historical activity or in-flight Runs.

Reserved Goods clearance has no public trust badge. Clearance state is an eligibility fact for the Seller and Ops, and is separate from the Identity Verified Badge, which never implies Reserved Goods Clearance. When clearance prevents a Seller from responding, the Buyer sees only a concise Reserved Goods response restriction rather than private evidence or internal review details.

## Seller suspension

Seller suspension applies to the Seller role across the participant's Stores, not merely to one Market. It blocks new Seller work and retires unaccepted Products. Accepted Products and in-flight Run obligations receive explicit Ops handling rather than automatic cancellation or historical rewriting, so existing Buyers, Runners, evidence, and settlement obligations remain governed deliberately.

## Consequences

- Immediate initial activation favors open supply, while the 120-hour profile-change delay and Reserved Goods controls place friction at points of higher operational risk.
- Ops must maintain auditable vocabulary and Reserved Goods mappings, clearance evidence and revalidation queues, timely alerts, profile approvals, and explicit handling for suspended Sellers' outstanding obligations.
- Matching and Product creation must enforce current clearance, including when an existing Shop Item becomes mapped, without retroactively changing accepted work or in-flight Runs.
- Global dictionary growth and universal Reserved Goods governance coexist: the dictionary supplies stable identities and searchable names, Market-local Store links bound availability, and clearance determines who may respond.
