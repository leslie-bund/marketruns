# Participant capabilities, Runner onboarding, and production KYC sequencing

**Status: accepted.**

One person has one Participant identity, with separately governed capabilities rather than separate identities for each role. This ADR records the owner-confirmed capability, Runner admission, referral, badge, and initial-enrollment decisions. The current code implements these controls; this ADR does not claim deployment or live staging verification.

## Participant identity and capabilities

A verified person has exactly one Participant identity. Buyer is the default capability after successful verification, and direct Seller activation remains open. Neither requires Internal Runner Pool membership.

Seller ↔ Runner switching is exclusively available to active Internal Runner Pool members. Switching reuses the same Participant identity; it never creates another identity. Gig Runners do not receive this switching privilege.

Switching never exposes a Pool Settlement Account to the Participant or reuses it as a Seller Payout Account or personal Runner Payout Account. Pool banking remains operator-controlled and separate from the person's own payout details.

Each capability has an independent history and suspension state; Seller and Runner admission is also independent. Suspending one capability does not implicitly suspend another, while the shared Participant identity and universal production verification gate remain intact.

**Rationale:** role-specific accountability should not fragment a person's identity or make a second onboarding flow the price of using another capability. Restricting switching to active pool members preserves Internal Runner governance, and separating payout destinations prevents a capability switch from crossing financial boundaries.

## Runner admission and Mobility Verification

Gig Runners onboard through universal KYC without a Rider Association or Internal Runner Pool. Internal Runners additionally require Ops approval, membership of a contracted Rider Association, and admission to an approved Internal Runner Pool before receiving Runner work.

Mobility Verification is conditional: it applies only to transport modes Ops classifies as requiring vehicle verification. It is separate from identity verification, association membership, and pool admission.

Ops controls Mobility Verification revalidation deadlines. The Participant and Ops receive alerts 30 days, 7 days, and 1 day before expiry, plus an overdue alert. Approvals, deadline changes, revalidation outcomes, and alert events are audit-logged.

**Rationale:** universal KYC keeps independent Runner supply open without weakening identity requirements, while association and pool controls apply only where Internal Runner accountability requires them. Conditional, time-bounded vehicle approval avoids imposing vehicle evidence on transport modes that do not need it.

## Server-issued Runner Referral Codes and Seller attribution

Seller onboarding may accept an optional, write-once Internal Runner referral code and the referring Runner's Participant id. The pair attributes that Seller's onboarding to the referring Internal Runner and nothing more. A Seller who activated without a referral may add one later, but cannot replace an attribution once saved.

The server, not the client or Ops, issues each **Runner Referral Code**. A code has the `MR-` prefix plus 20 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` and is durably unique; each Runner has at most one code. The authenticated Runner's `POST /command/capabilities/:participantId/referral-code` issues or returns that same code, while the corresponding `GET` reads an existing code and returns `referral-code-not-issued` before issuance. Both routes are self-only: the resolved Participant must match `:participantId`. Another Participant or Ops cannot use these participant routes to mint, rotate, or retrieve someone's code.

Issuance and reading require a verified Participant with an admitted, unsuspended Internal Runner capability and membership of an approved active Internal Runner Pool in the requested Market. Gig, pending, rejected, suspended, and pool-ineligible Runners cannot obtain or read a code. Seller attribution independently revalidates the referrer's verified, active Internal Runner status and approved active pool in the Seller's Market.

The supplied code must already be server-issued to the supplied `referrerRunnerId`; an arbitrary, unissued, or wrong-owner code is `invalid-referral`. Self-referral is invalid. An exact replay of the same Seller attribution is idempotent, while a different attribution is `referral-already-attributed`; the durable write also enforces code ownership rather than trusting the request pair.

Migration `0030_runner_referral_codes` is the additive persistence boundary for these rules. It creates `runner_referral_codes` with a primary-key code, a foreign key to the Participant, a unique Runner constraint, and the code-format check. It preserves existing `seller_referral_attributions` rows verbatim and neither invents nor backfills codes for historical rows. Referral-capable edge code therefore requires this migration before deployment; an older edge can continue to run against the additive schema during rollout or rollback.

A referral creates no automatic money reward, changes no Settlement, and does not affect Seller eligibility. It grants the referrer no access to the Seller's onboarding draft, identity, credentials, Store, or payouts.

**Rationale:** lightweight attribution can measure organic Seller acquisition without turning onboarding into an ungoverned payment rail or sharing the Seller's private information. Server issuance and durable ownership prevent a client from attributing a Seller to an arbitrary Runner, while self-only access keeps code administration with the eligible Runner rather than creating an Ops impersonation path.

## Public identity and operational vehicle status

Identity Verified is the only general public identity badge. It means the Participant's document and face verification succeeded; it does not imply Mobility Verification, Reserved Goods Clearance, or good Reputation.

Vehicle status is operational information, not another general identity badge. A buyer may see a Runner's current Mobility Verification status when comparing or receiving delivery supply, without seeing the underlying vehicle evidence.

## Pending Participants may begin initial hybrid enrollment

A pending Participant may receive a narrow initial-enrollment proof so that production onboarding can begin hybrid document/face enrollment before the Participant is verified. The proof authorizes only that Participant's initial enrollment; it is not a session, a general authentication credential, or authorization to transact.

The Participant becomes `verified` only after successful signed hybrid document/face verification and reconciliation of that result to the core Participant. A pending, rejected, expired, failed, or merely `preverified` Participant still cannot transact in production. This repairs enrollment sequencing without weakening ADR-0004's production transaction gate. It supersedes the KYC-before-enrollment description in ADR-0022 and the original verified-only production proof rule in ADR-0028.

**Rationale:** hybrid verification needs an enrollment-bound credential before its signed result can establish `verified`. Narrowing that credential to initial enrollment resolves the circular ordering without treating pending identity as verified identity.

## Consequences

- Capability switching and suspension must preserve one Participant identity, independent role histories, and the prohibition on exposing or reusing pool bank accounts.
- Gig Runner onboarding must not silently require association or pool admission; Internal Runner work remains gated on Ops, association, and pool approval.
- Mobility Verification policy must support Ops-classified transport modes, controlled revalidation, 30/7/1/overdue alerts, and auditability without turning vehicle status into an identity badge.
- Referral reporting may use the immutable attribution, but referral codes must be server-issued, self-only, ownership-checked, and eligibility-gated; they must not create settlement legs, automatic rewards, self-referral, or Seller-data access.
- Migration `0030` must reach the target database before referral-capable edge code. Rollback must not reverse it automatically, rewrite historical attributions, or manufacture codes for them.
- Production onboarding may issue the narrow proof to a pending Participant, but every production transaction gate must continue to require `verified`.
- Current implementation and tests cover these controls. Deployment, native-device permission checks, and live staging rehearsal remain separate operational verification, not claims made by this ADR.
