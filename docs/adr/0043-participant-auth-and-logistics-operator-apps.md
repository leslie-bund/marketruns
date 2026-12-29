# Better Auth augments Participants; dedicated Muster and Ops applications share edge authority

**Status: accepted target architecture; not an implementation or deployment claim.**

Participant authentication adds conventional and social sign-in without replacing the canonical Participant, biometric assurance, or the edge authorization seam. A new Muster operator application operates sortation/consolidation points, while the existing Ops application remains the global administration surface. Neither application becomes a second domain authority.

## Participant authentication and identity separation

Better Auth augments Participant authentication with:

- email and password;
- email magic link;
- Google sign-in; and
- Apple sign-in.

Every method resolves to the same canonical Participant id. The existing HMAC bearer session verification at the edge and device-key model remain the marketplace authorization contract; Better Auth does not create a parallel participant id or a second role/ownership model. `resolveParticipant` remains the edge seam and must continue to distinguish authenticated participant identity from capabilities and operational roles.

Sessions rotate on authentication, trusted-device changes, recovery, and credential/security transitions. Rotation revokes or supersedes the applicable prior session rather than accumulating indefinitely valid bearer tokens. Device keys remain participant-bound and protected by the platform's secure storage.

A participant first completes account/profile onboarding, then completes post-onboarding Smile ID enrollment/identity verification. Credential or social sign-in alone does not satisfy KYC. The existing hybrid biometric constraints remain: post-onboarding Smile ID establishes enrollment/liveness/legal-identity binding, while trusted-device addition and recovery require a **fresh face** through participant-specific local liveness and 1:1 comparison. Email, magic-link, social-provider, password, or Ops assertion alone is not recovery evidence.

A Participant's **Profile** is separate from their **Legal Identity**. Display/contact/preferences and marketplace capabilities are not legal-name/document fields and cannot silently overwrite verified identity attributes. Legal Identity changes follow the identity-verification process, not ordinary profile editing. Biometric consent remains distinct from Consumer Policy Acceptance.

Existing participants and new participants must affirmatively accept the current Consumer Policy before transacting. Authentication, KYC completion, trusted-device recovery, and policy acceptance are separate gates; success at one does not forge receipts for the others.

## Muster operator application

There is one **Next.js Muster operator app** for sortation/consolidation operations. It has its own backend-for-frontend (BFF), which mediates browser requests rather than exposing edge credentials or letting the browser write logistics tables directly.

Muster staff authenticate through Better Auth Organizations with organization membership and point-scoped roles. Those roles authorize staff within the Muster BFF, but the **edge remains domain authority** for network state, custody commands, evidence bindings, quotes, and cross-domain invariants. The BFF validates the session/organization/point context and calls authenticated edge contracts; it does not independently decide custody, payment, or Settlement.

A linked mobile device supplies camera confirmation for challenges and fresh photographs. A desktop browser or BFF session is not a substitute camera-evidence channel. Offline mobile submissions remain pending under ADR-0042 and cannot be confirmed by the Muster BFF while disconnected from the edge.

The Muster dashboard exposes scoped exchange-plan coordination, destination approvals, estimated trip costs, multi-stop manifests, Runner capacity checks, and manual offer publication. It also surfaces Pallet-readiness and Market-close automation and allows authorized staff to pause automation or handle unresolved candidates. Automatic offers and edge validation do not transfer domain authority to the browser or BFF.

## Existing Ops application

The existing dedicated Ops app remains. It adds:

- a mapped logistics network with Markets, Sortation/Consolidation Points, operational state, Route Restrictions, Delivery Groups, legs, Pallets, and actual/proposed route geometry;
- versioned, effective-dated Runner contract history with inactivation controls and preserved quote/offer snapshots;
- finance views for upfront quotes, automatic weekly First/Last-Mile execution, automatic same-day Second-Mile execution, Runner Worksheets and discrepancy review, monthly consolidation volume-days, external sortation invoice/payroll references, and separate Seller Penalties; and
- monitoring for Pallet readiness, Market-close release, offer/assignment state, outbox/queue/cron health, offline-pending evidence, unassigned trips, route-cache failures, nonoperational points with goods, custody exceptions, retention, and auth/security events.

Ops does not become the Muster point app's organization database or a direct database administration client. Existing money/evidence restrictions continue: triage and finance review are narrow audited transitions, never arbitrary ledger amounts, fabricated custody, client-supplied Settlement legs, or evidence replacement.

## Consequences

- ADR-0022's no-credential, face-first-only onboarding and ADR-0027's Better-Auth-ops-only decision are superseded for the replacement. Canonical Participant ids, local HMAC verification, hybrid biometric custody, and 1:1-only comparison survive.
- ADR-0017 remains the historical basis for dedicated Ops, but its live-Run/legacy-console model is superseded by the logistics network, finance, and monitoring scope here and by ADR-0039's Postgres read model.
- The no-designated-receiver rule in ADR-0042 removes ADR-0036's alternate-recipient concept from both participant and Muster/operator contracts.
- Local auth acceptance must cover every sign-in method resolving to one Participant, session rotation, wrong-face recovery rejection, fresh-face trusted-device addition/recovery, separate Profile/Legal Identity behavior, and Consumer Policy enforcement.
- Better Auth Organization configuration, the Next.js app/BFF, linked-camera flow, social providers, and new Ops surfaces are target work, not existing capabilities.
