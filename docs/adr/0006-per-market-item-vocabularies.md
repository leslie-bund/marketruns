# Item vocabularies grow per market, not from a central catalog

The shared vocabulary that structured intents match against is grown per market from the shop items sellers actually register; the platform curates normalization and synonyms, not a canon of items. We rejected a centrally governed global catalog because it cannot keep pace with what individual Nigerian markets actually sell, and freeform text because it breaks the matching filter that bounds intent fan-out.

**Amended by ADR-0035:** Sellers may publish custom Shop Item names immediately and deactivate their own items, while Ops owns audited Market-wide renaming, merging, and deactivation. Universal Reserved Goods classes and their name/alias mappings are a governance layer over this vocabulary, not a centrally governed item catalog: they restrict which cleared Sellers may receive Intents and create Products without displacing market-local item growth.

## Consequences

- A new market bootstraps its vocabulary from its first sellers' shop items.
- Synonym curation is an ongoing operational cost, budgeted per market.
- Vocabulary operations need an audit trail, and Reserved Goods mappings must take effect for existing Shop Items as well as newly added ones.
