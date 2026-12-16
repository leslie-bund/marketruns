# Production identity, presence, notifications, and operations decisions

> **Superseded in part for the replacement by ADR-0039 through ADR-0043.** Buyer auctions/Muster assignment, Better-Auth-ops-only, email-only off-session participant notification, legacy recovery, and RunDO operations are replaced as specified there. Production KYC gating, hybrid 1:1 biometrics, least-privilege internal reads, money/evidence immutability, dedicated Ops, and Consumer Policy separation survive. Push plus in-app/email and no SMS are the target notification channels; none of the replacement is thereby claimed deployed.

This ADR records a set of owner decisions made together before production launch. They refine ADR-0013's MVP posture and supersede conflicting interim or amended implementation notes without rewriting the historical record. The boundary remains the one set by ADR-0007 through ADR-0012: identity and payment vendors stay behind seams, money moves only through settlement, and each kind of state has one home.

## Verification states and the production KYC gate

**Decision:** `preverified` and `verified` are distinct states. `preverified` is a staging convenience that permits controlled non-production testing; it is not evidence that identity verification succeeded and must never be presented as verified. Production transactions are gated on `verified` KYC. A participant who is absent, pending, rejected, expired, or merely preverified cannot transact in production.

**Rationale:** a test shortcut must not silently become a production assurance level. Keeping the states distinct makes audit output and authorization checks honest.

## Hybrid face custody and comparison

**Decision:** production uses a hybrid biometric design. Smile ID Biometric KYC performs enrollment liveness and identity binding and supplies a `providerRef`. We compute our own embedding with the **same model** used for subsequent comparisons solely from the recent submitted device selfie, store that embedding encrypted in our own Postgres record, and retain exactly one current approved enrollment selfie in identity-owned private R2 until replacement or account deletion. Provider-returned images never create embeddings. Rejected, failed, or expired pending captures are promptly deleted rather than enrolled.

Authentication is participant-keyed **1:1** comparison against the enrolled encrypted embedding. We do not perform **1:N** identification or population search. The provider reference supports verification lifecycle and vendor operations; it does not replace our local template. Encryption at rest, access controls, consent, retention, and deletion propagation apply to the template as sensitive personal data.

**Rationale:** the owner chooses local control of repeat authentication while retaining vendor identity verification and liveness. Same-model recomputation avoids treating embeddings from different models as interchangeable. This decision supersedes the vendor-held-only posture in ADR-0022's amendment; ADR-0022 remains unchanged as history.

**Constraints:** pending capture retention is bounded by terminal cleanup, ten-minute job expiry, and scheduled sweeping. Routine login/recovery stays local; vendor SmartSelfie Authentication is reserved for a separately implemented high-risk step-up policy. Matching thresholds and liveness performance still require production benchmarking. No claim is made that liveness or matching is infallible.

## Runner assignment preserves exclusive ownership

> **Superseded in part by ADR-0034.** This section originally made an atomic Internal Runner claim the general launch assignment model and deferred Trip Auction to v2. Buyer-location Runs now use private Internal and Gig Runner offers followed by explicit buyer selection; Muster Point Runs remain internally assigned. The original rationale—preventing two Runners from believing they own the same Run—still stands.

**Decision:** every Run has exactly one assigned Runner, and a Runner has at most one active Run. Buyer selection or internal Muster Point assignment must transition the Run exclusively and idempotently; competing selections or claims cannot acquire it. Internal Runners have one active pool per Market, and each Run permanently snapshots its pool. Presence, battery, privacy, and the initially disabled post-PMF Gig Muster eligibility switch follow ADR-0034.

**Rationale:** assignment exclusivity is independent of how the Runner was chosen. Buyer-judged auctions and internal Muster Point assignment can both preserve one-Runner-per-cart without automatic reassignment when telemetry becomes stale.

## Seller presence uses a 60-second heartbeat

**Decision:** sellers emit presence heartbeats every **60 seconds** while active. Heartbeats are deduplicated so retries and repeated delivery do not create duplicate presence transitions, notifications, or durable records. Presence is derived from the accepted heartbeat window and expires when heartbeats stop.

**Rationale:** seller availability needs a lightweight liveness signal, not a continuously growing event log or an assertion that a device is reachable at every instant.

## Markets are database-backed and initially CLI-seeded

**Decision:** markets are durable database records, not configuration-file-only entries. The initial market catalogue is seeded through a controlled CLI workflow. Runtime reads use the database-backed registry; subsequent administration must preserve stable market identity and auditability.

**Rationale:** market identity anchors stores, discovery, runs, and archive records. A real registry is needed before those references can have consistent operational ownership. The founder still supplies the launch market name; this ADR does not choose it.

## Better Auth is ops-only

**Decision:** Better Auth may protect the operations console and operations identities only. It is not the participant authentication system and does not replace participant sessions, device credentials, face verification, or recovery. Its admin plugin provides the admin-only operator invitation, role-assignment, and session-revocation surface; public sign-up, impersonation, and other unlisted admin routes remain closed, self-role changes are refused, and successful mutations enter the ops audit.

**Rationale:** staff administration and participant authentication have different trust and recovery models. Sharing a library must not collapse that boundary.

## Internal worker reads require service authentication

**Decision:** the archive's `/reputation` and `/admin/*` reads and the notification worker's participant read/delivery routes require independent internal credentials, not merely privacy through the Ops proxy. `ARCHIVE_INTERNAL_TOKEN`, `NOTIFICATION_INTERNAL_TOKEN`, and the other deployed service secrets fail closed when absent; wrong or missing credentials are rejected. Health checks remain public, and tokenless access exists only in the explicit local header-auth demo. Edge proxies and active-run discovery inject the configured credentials rather than forwarding client-supplied internal headers.

**Rationale:** an authenticated Ops console does not make a directly reachable internal worker safe. Deployed authorization must hold at each worker boundary, with least privilege and no development-secret fallback.

## Notifications are durable in-app, realtime WebSocket, and email

**Decision:** notifications have durable in-app records, realtime delivery over authenticated WebSocket connections, and transactional email through Resend. WebSocket delivery is best-effort when connected; disconnection does not erase the durable in-app record. Email covers receipts, security notices, and approved service communications. **Expo Push is not integrated yet**, and no push-delivery guarantee is made.

**Rationale:** important events need a durable destination rather than depending on an open socket. Email adds a useful off-session channel without prematurely adding mobile-push tokens and providers.

## Recovery requires participant identifier and face

**Decision:** participant recovery requires the participant identifier plus a successful face verification against that participant's enrolled template, followed by the applicable credential/session revocation controls. Email is for receipts, security notices, and support—not a standalone recovery or credential-reset channel.

**Rationale:** possession of an email inbox is not sufficient evidence to restore a face-first account. Keying recovery to the participant also preserves 1:1 comparison and avoids biometric population search.

## Expanded operations management and telemetry preserve money and evidence

**Decision:** the operations surface expands to cover the participant, market, run, payment, notification, and service-management workflows needed for launch. Durable Object telemetry may expose object identity, lifecycle, timers, queue/alarm health, state transitions, and bounded operational metrics required for diagnosis.

Operations privileges do not permit arbitrary mutation of money or evidence. Settlement amounts, ledger effects, payment records, handoff photographs/references, QR scan/confirmation facts, and dispute evidence are immutable through the console: corrections require controlled append-only records or the existing settlement/dispute process, with actor, timestamp, reason, and before/after audit context where applicable. Telemetry must not dump raw biometrics, BVN/NIN, secrets, full evidence payloads, or unbounded live state.

**Rationale:** launch operations need leverage and observability without creating a back door around ADR-0007, ADR-0019, or ADR-0020. “Immutable” here governs operational mutation; it does not override a lawful deletion obligation.

## Public mobile catalogue and dedicated operator app

**Decision:** mobile market selection uses anonymous `GET /markets/catalog`. This intentionally exposes only the registry fields needed by the picker: market id, name, opening hours, and online-seller count. Geofence coordinates and radius are not part of this public contract; the existing full `/markets` response is unchanged. The catalogue may be filtered by `?market=` but requires no participant session or development identity headers.

The dedicated `apps/ops` React application uses the existing ops-only Better Auth database, roles, and edge authorization. Its Cloudflare Worker keeps auth and API calls same-origin and reaches the staging edge through a service binding, avoiding unsupported same-zone Worker-to-Worker HTTP fetches over `workers.dev`. The edge's ops proxies likewise use `ARCHIVE_SERVICE`, `PAYMENTS_SERVICE`, and `IDENTITY_SERVICE` for downstream reads and actions; their public HTTPS URLs remain configuration for local development and client/provider flows, not deployed Worker-to-Worker ops transport. The redundant embedded edge HTML console has been removed; the edge retains only the authenticated operator API, Better Auth handlers, and controlled CLI. Invited operators at any role can request ten-minute single-use magic links delivered through Resend; self-registration and delivery to unknown addresses remain disabled. The staging administrator address is `founder@marketruns.org`; passwords and Resend credentials remain secret and are never stored in the app or documentation.

**Rationale:** unonboarded participant devices need a minimal registry before choosing a market, while operational credentials must remain separate from participant identity. A dedicated app provides a maintainable operator surface without splitting the identity or authorization model.

## Consequences

- Production authorization must treat `preverified` as insufficient, while staging configuration and test fixtures must label that bypass explicitly.
- ADR-0022's amended vendor-held-only biometric posture is superseded by the hybrid local encrypted embedding + `providerRef` design. The launch blockers recorded there still require closure or an explicit new owner decision.
- Privacy copy, consent capture, deletion workflows, and vendor contracts must reflect one-current-selfie retention, transit-only login/recovery, 1:1-only matching, and biometric retention through replacement or account deletion subject to law. Account-deletion propagation remains an implementation requirement recorded in ADR-0028.
- Runner assignment, seller presence, market administration, notification delivery, and recovery need tests for retries, duplicate delivery, expiry, and wrong-participant access.
- Initial market seeding does not decide the open launch-market name in ADR-0013.
- Better Auth credentials are operations credentials; participant authorization remains behind `resolveParticipant` and the identity worker.
- No Expo Push dependency or push token collection is implied. Adding push later requires an additive notification decision and privacy-notice update.
- Operations expansion must be reviewed against least privilege and audit requirements. It cannot introduce direct money edits, evidence replacement, or telemetry endpoints that expose sensitive payloads.
