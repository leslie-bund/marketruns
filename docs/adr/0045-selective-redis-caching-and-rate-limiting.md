# Selective Redis caching and distributed rate limiting for Postgres reads

**Status: accepted target architecture; not an implementation or deployment claim.**

ADR-0039 keeps one Postgres system of record and ledger. This ADR adds ephemeral Redis caching and distributed rate limiting around selected reads without moving domain authority, money, custody, permissions, or allocation decisions into Redis. It also preserves Hyperdrive connection pooling and permits its query cache only for explicitly classified staleness-tolerant reads.

## Read classes and freshness

Application reads are divided into explicit freshness classes:

- **Authoritative:** authentication, sessions, Participant capabilities, Organization and point roles, checkout and payment state, custody, allocation acceptance, Settlement, and read-after-write responses. These use Postgres through a cache-disabled fresh Hyperdrive configuration.
- **Bounded-staleness projections:** selected Runner Trip and Buyer Delivery Group display responses. These may use Participant-scoped Redis entries with short fresh and stale windows. Every mutation still revalidates eligibility and state against Postgres.
- **Aggregated observability:** Ops performance responses may use minute-bucketed cache keys and longer documented staleness. Source records, windows, sample counts, and denominators remain unchanged.
- **Reference data:** Bag Categories and static Market/network descriptors may use Hyperdrive query caching with a bounded TTL. Hyperdrive does not invalidate cached reads after writes, so TTL suitability is part of each method's contract.

Cached responses use the existing buyer-, Runner-, Muster-, or Ops-safe schemas and Participant/role-scoped keys. Sharing a cache entry never expands an authorization boundary.

## Epoch invalidation and stampede control

Redis entries include environment and response-schema versions plus applicable Runner, Delivery Group, and shared-configuration epochs. Committed domain mutations increment the affected epochs after Postgres commit. Invalidation covers HTTP and scheduled writes, including other Runners whose offers expire after an acceptance. A failed invalidation is logged and bounded by the entry TTL.

Versioned keys prevent a slow pre-invalidation Postgres read from becoming the value observed by post-invalidation requests. Old-version entries expire naturally; invalidation does not scan or flush the Redis keyspace.

Cache fills combine per-isolate request coalescing with a distributed refresh lease. Stale entries may be served while one lease holder revalidates. Cold-miss followers wait for a leader and re-read Redis rather than issuing identical origin queries. Random ownership tokens, compare-and-delete release, and monotonic fill fences prevent an expired leader from releasing another worker's lease or overwriting a newer result. Deterministic TTL jitter reduces synchronized expiry, and legitimate empty Runner Trip results are cacheable.

Per-key leases are supplemented by a per-endpoint origin-fill budget so a shared-configuration invalidation cannot create simultaneous misses across every Participant key. Ordinary-read Redis failures use a budgeted Postgres fallback with observability; they do not create unlimited origin concurrency.

## Distributed limits before database work

Distributed rate limits run after local bearer verification where available and before Better Auth database access, transaction-role lookups, or repository creation. Limits use Cloudflare's verified connecting IP for unauthenticated traffic, verified Participant ids for authenticated traffic, and dedicated HMAC values for normalized-email login keys. Raw email addresses are not stored in Redis.

Initial policies cover credential sign-in, magic links, face verification/recovery, and consolidated Runner Trip reads. Limits are configurable and validated against observed legitimate client cadence before wider application. Signed provider webhooks and authenticated internal service calls have separate policies. Rejections use HTTP 429 with `Retry-After` and issue no Postgres queries.

Ordinary-read limiter outages fail open to the budgeted origin path with alerting. Credential, magic-link, and biometric limiter outages fail closed with a retryable response while existing durable attempt protections remain in force. Cloudflare's outer IP limits handle obvious floods; Redis supplies identity-aware application limits and atomic sliding windows.

## Operational consequences

- Redis contains disposable derived state. It cannot authorize acceptance, checkout, custody confirmation, payment, Settlement, or any other mutation.
- Cache and limiter metrics include hits, stale responses, coalesced waiters, lease takeover, origin-budget rejection, invalidation failure, Redis latency, rejection count, and avoided Postgres statements.
- Fresh and cached Hyperdrive configurations have an explicit combined origin-connection budget. Introducing Redis does not replace connection pooling or query optimization.
- Validation uses local Postgres for routine tests and an isolated Neon rehearsal with synthetic two-Market data for targeted integration measurements. The previous account is not used for rehearsal traffic.
- A free-tier account exhausting its CU-hours is an operational capacity event, not a production design assumption. Production capacity is provisioned for the expected workload. Any exhausted-account behavior remains a separate availability runbook: pause nonessential origin work, serve last-known cache where possible, and fail authoritative commands rather than representing Redis as the ledger.
- Rollout to an existing account follows rehearsal evidence, bounded cache prewarming, controlled cron resumption, and reviewed migrations. This ADR does not authorize production-data migration.
