# Muster Point custody and measurement

> **Superseded for the replacement by ADR-0040 through ADR-0043.** Sortation/Consolidation Points, whole-Cart logical Pallets, and Buyer Delivery Groups replace the Muster Run topology. All custody requires fresh challenge/code plus photo with no auto-confirm; there is no designated receiver. Final dispute clocks are per Cart, and retention follows ADR-0042. The separate Muster operator app in ADR-0043 is a point-operations surface, not a continuation of the legacy Muster Point Run described here.

The owner has confirmed that a Muster Point Run ends when authorized point staff receive the goods, while Buyer Collection remains a later custody event. Point configuration, delivery charging, evidence, and measurement preserve that boundary: operations can resolve real-world exceptions without rewriting the Run or moving money outside the established Settlement decision. The current code implements these controls; this ADR does not claim deployment or live staging verification.

## Points, assignment, and quotes

A Muster Point is a named GPS point inside its Market geofence. Its operator-managed record includes partner identity and contact details, collection instructions, and active state. Ops create, read, update, and deactivate points through audited CRUD with map-based validation that the coordinates lie inside the Market geofence. Each Run snapshots its point, coordinates, and charge policy so later configuration changes do not alter the existing Run.

Every Muster Point Run is internally assigned without buyer Runner selection and is visible in Ops. At launch, only Internal Runners are eligible, with assignment through an Internal Runner Pool. ADR-0034 records the prepositioned, Ops-controlled per-Market switch that may admit eligible Gig Runners after product-market fit without adding buyer Runner selection.

The Floor Rate route terminates at the Muster Point rather than the Buyer's location. Whether the Buyer or platform funds that delivery charge is controlled by an audited Market default with an optional per-point override. Changes apply only to new quotes. Goods, delivery charge, and total are itemized; a platform-funded delivery charge is shown explicitly as **₦0**, not hidden. ADR-0037 owns the charge mechanics; this ADR does not change payment or Settlement formulas.

## Receipt and Buyer Collection are distinct custody events

**Muster Point Receipt** is the Runner-to-point transfer. Only authorized Ops staff scoped to that point can confirm it, using a fresh per-transfer challenge and a fresh photo. It never auto-confirms. Confirmation completes the Run and starts its dispute window and Settlement process.

**Buyer Collection** is the later point-to-Buyer transfer. It requires its own per-transfer challenge and fresh photo, also with no auto-confirm. It neither reopens nor rewrites the completed Run, its receipt, or its measurement history. Only global administrators may make audited custody exceptions. An account-less designated receiver may be identified for collection, but that designation is not proof of point custody and cannot replace point-scoped staff confirmation at receipt.

Receipt immediately notifies the Buyer that collection is ready. An uncollected cart produces a reminder after 24 hours and an Ops escalation after 72 hours, measured from receipt. Elapsed time never automatically discards, returns, resells, or marks the goods collected.

## Measurement is evidence, not repricing

Measurement may be recorded during Muster Point Receipt or afterwards. A complete record contains each package's actual weight in kilograms and the total actual weight, package count, optional dimensions and notes, the calibrated scale identity, operator identity, timestamp, and fresh scale-display images. Missing measurements remain pending or absent: zero and estimates must never be entered as actual measurements.

Post-receipt measurement may remain **measurement-pending** without invalidating the Handoff or Settlement, but the pending state remains visible in Ops. Scale calibration requires Ops revalidation and alerts. Declared and measured values coexist with their sources; neither overwrites the other, and discrepancies go to human review only.

The Buyer and Runner can see measurements and their source, and the Buyer is notified when measurement is recorded. Measurements may inform future price prediction only. They never retroactively change the current Cart's quote, delivery charge, or Settlement.

## Custody and scale evidence has a receipt-anchored finite life

Muster Point Receipt, Buyer Collection, and scale-display images remain in private evidence storage for **90 days from Muster Point Receipt**. Later Buyer Collection or measurement images inherit that same receipt timestamp and deletion deadline; their capture time does not restart the clock. This schedule is separate from the seven-day unaccepted/expired and 90-day sold Product/Intent schedules in ADR-0031.

A documented incident/legal hold pauses deletion of a specific evidence item and records its reason, operator, and hold time. Releasing the hold restores the existing receipt-anchored deadline rather than granting a new 90-day period. Scheduled cleanup deletes the private object bytes, retries failed deletion, and retains evidence metadata after byte deletion. Holds never rewrite custody, measurement, Run, or Settlement history.

## Consequences

- ADR-0019's evidence wire and ADR-0020's photo requirement extend to both Muster Point custody events, but buyer-silence auto-confirm does not.
- Receipt, collection, and scale-display images follow the 90-day receipt-anchored private evidence schedule above and in ADR-0031, not the Product/Intent retirement schedule.
- Ops oversight must include Muster Point Runs, collection escalation, measurement-pending state, calibration revalidation, discrepancies, and audited exceptions.
- Buyer Collection and measurement can remain operationally incomplete after Run close without silently altering the historical Run or its money decisions.
