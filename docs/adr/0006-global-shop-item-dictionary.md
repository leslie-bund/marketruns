# Shop Item names grow in a global dictionary; availability stays per market

**Status: accepted; supersedes the earlier per-Market-only vocabulary decision.**

A global Shop Item Dictionary Entry owns a stable id, display name, normalized search key, active state, curation history, and optional merge target. Ops seeds and curates the dictionary from a dedicated page. During Seller Shop Item creation, the Seller quick-searches this dictionary and selects an entry; when the name is absent, that same flow creates the entry immediately and alerts Ops. Buyers cannot create dictionary names or post freeform item text.

A Store's Shop Item links one dictionary entry to one Store in one Market. The Market vocabulary is the set of active, clearance-eligible dictionary entries linked by its Stores. Buyer Intents are created by quick search and selection from that Market vocabulary and carry the dictionary-entry id, not a seller- or buyer-typed matching string. This supersedes the earlier rejection of a global catalog and removes routine plural, spelling, and synonym mismatches without introducing fuzzy matching.

Ops renames entries without changing their ids. Merging redirects the old id to the target id, updates Store links, and preserves existing Intent matching and Reserved Goods mappings. Ordinary seller-created entries remain active during curation. Reserved Goods classes, aliases, clearance, and revalidation remain universal governance above the dictionary and do not become a separate product catalog.

## Consequences

- Seller-created dictionary entries publish immediately; Ops review is a curation alert, not an approval gate for ordinary goods.
- Seller input can still create duplicates or poor names, so global normalized-name uniqueness, audit history, and timely Ops curation remain operational requirements.
- Buyer selection and server validation use the same active, clearance-eligible Market vocabulary; hiding free text only in the UI is insufficient.
- A dictionary entry is globally reusable, while availability and Intent fan-out remain Market-local.
- Reserved Goods mappings take effect for existing Shop Items and new ones. Rename and merge operations must not bypass clearance.
