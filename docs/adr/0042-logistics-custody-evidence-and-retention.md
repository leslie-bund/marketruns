# Append-only logistics custody and finite operational retention

**Status: accepted target architecture; not an implementation or deployment claim.**

Every logistics transfer is an evidence-gated custody transition across Products, Carts, and logical Pallets. The replacement removes seller-silence and all other custody auto-confirmation, supports offline capture without treating it as server confirmation, and gives each Cart its own final dispute clock.

## Append-only, scope-aware Custody Events

A Custody Event is append-only and identifies the applicable Product, Cart, and/or Pallet scope, from/to parties or points, Delivery Leg, challenge, evidence, actor, and server observation time. A later event may annotate, dispute, or correct interpretation, but never update or delete the historical fact it supersedes.

Every handoff requires both:

- a fresh QR challenge **or one-time short code** bound to that transfer; and
- a fresh photograph bound to the same transfer.

A scan/code check alone records only that check. Photo capture alone is not confirmation. Server acceptance of the complete evidence pair confirms the transfer; elapsed time, seller silence, buyer silence, point staff silence, and previously used evidence never do. This supersedes the legacy pickup auto-confirm as well as the Muster-specific receipt/collection split.

Offline clients may queue an evidence submission and display **pending sync**. Offline capture is not confirmed custody, does not start a dispute clock, and does not authorize downstream custody. Reconnection submits the same idempotency key and evidence binding; conflicts remain pending for review rather than being resolved by overwriting history.

There is **no designated receiver feature**. Final handoff is to the buyer under the applicable challenge/photo flow; an account-less or buyer-nominated alternate recipient is not a supported role or authorization shortcut.

## Sortation, sealing, and exceptions

Sortation records actual package/cart weighing and sealing as operational evidence linked to the whole Cart. Reference/declared values and actual measurements coexist. Weighing or sealing does not reprice the paid quote under ADR-0041 and does not itself prove the next handoff.

At every stop of a multi-stop Second-Mile Runner Trip, the manifest identifies each whole Cart as unloaded, loaded, or remaining onboard. Unloading and loading require their applicable evidence-gated custody transitions; remaining onboard creates no transfer. A group stop or Pallet event cannot confirm Carts outside its explicit subject scope. Weight and volume are rechecked for the following segment after each exchange.

A nonoperational Sortation or Consolidation Point cannot be selected for a new quote or OSRM candidate. Goods already at the point remain associated with it and retain their custody state. Recovery can append authorized movement/exception events, but closure never fabricates an onward handoff or makes goods disappear.

Admin triage may attach notes, review flags, dispute outcomes, and narrowly authorized correction events with actor/reason audit. It cannot create a confirmation that did not occur, substitute an actor, backdate fresh evidence, rewrite a challenge/photo binding, or convert pending offline evidence into confirmed custody. Human intervention is not an evidence bypass.

## Final handoff and per-Cart dispute clocks

At Buyer Delivery Group handoff, each contained Cart starts its own **30-minute final dispute clock** from that Cart's confirmed final handoff. Grouping does not collapse the clocks into one group-wide dispute or make one Cart's dispute automatically decide another Cart's outcome. The fast Settlement pause does not limit statutory consumer rights or later lawful complaints.

A group-level operational event may provide shared context, but Settlement and dispute records retain Cart identity. No final handoff or dispute clock starts from an offline-pending event.

## Retention and account deletion

| Record/media class | Target retention |
|---|---|
| Seller Listing media | For the life of the Seller Listing, until listing deletion; then delete subject to a specific lawful/evidence hold |
| Ordinary custody evidence | 90 days after the applicable final handoff |
| Sortation/Consolidation property documents | While the point is active plus 90 days after closure |
| Runner breadcrumbs | 7 days |
| Biometric enrollment source/template | Existing identity rules: replacement or account deletion, subject to law and safe outstanding obligations |

The old seven-day unaccepted/expired Product/Intent schedule, sold-Product 90-day-from-Run-close schedule, and receipt-anchored Muster evidence schedule are not the replacement defaults. Ordinary custody evidence uses the final-handoff anchor above, including evidence created earlier in the Delivery Legs. Specific incident/legal holds pause deletion of only the held item and preserve its original deadline on release.

Account deletion must remove or anonymize data that is no longer required without breaking payment, tax, dispute, safety, custody, fraud-prevention, or other lawful obligations. Records that must remain are minimized, access-restricted, and detached from reactivated marketplace identity where possible. Deletion never falsifies ledger/custody history, deletes another participant's evidence, or silently leaves a retained enrollment selfie/template behind.

## Consequences

- ADR-0020's photo requirement survives, but its pickup silence auto-confirm does not; ADR-0036's Muster custody/measurement model and ADR-0031's legacy media schedules are superseded for the replacement.
- Event storage, upload bindings, idempotency, authorization, and retention jobs must enforce these rules server-side. Buyer-safe and operator-safe schemas must not enumerate evidence outside their scope.
- Ops must be able to distinguish offline-pending, confirmed, disputed, exception-pending, and corrected-by-later-event states without editing history.
- Retention periods require privacy/contract review and environment-specific deletion tests. This ADR does not claim that capture, offline sync, cleanup, or account-deletion propagation has shipped.
