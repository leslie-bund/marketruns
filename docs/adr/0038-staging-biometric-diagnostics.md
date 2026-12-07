# ADR-0038 — Staging biometric diagnostics live in authenticated Ops

**Status: accepted.**

## Context

Hybrid enrollment can succeed while subsequent local 1:1 sign-in or recovery fails. Correlated numeric scores distinguish liveness rejection from face mismatch, but they do not show what the models received. The enrollment self-check can prove that the retained selfie and stored encrypted embedding agree without exposing either one. Inspecting an actual sign-in/recovery capture requires a deliberately bounded diagnostic path.

## Decision

Add an admin-only **Biometric Diagnostic Session** to the dedicated Ops dashboard. An administrator enters a participant ID and attests that the participant explicitly consented to temporary diagnostic capture and display. The next sign-in or recovery attempt for that participant claims one awaiting session atomically; no mobile/APK change or public diagnostic route is introduced.

Identity owns the session and private artifacts. Biometrics remains stateless and exposes enrollment/authentication embeddings, liveness results, and exact resized model-input previews only through its bearer-protected, explicitly enabled non-production diagnostics endpoint. The same inspection result drives the actual authentication decision; a separate diagnostic-only pass cannot approve access. Diagnostic failure falls back to the normal authentication path.

Ops displays:

- Enrollment and authentication source images
- Enrollment and authentication ArcFace 112×112 inputs
- Authentication MiniFASNet 80×80 input
- Liveness and similarity scores, active thresholds, score-minus-threshold, outcome, model version, operation, and request ID

Diagnostic source/model-input artifacts expire after **10 minutes**, may be deleted earlier by an admin, and are served only through authenticated admin proxies with private no-store/image-only responses. The original retained enrollment object is never deleted by diagnostic cleanup. Numeric/status metadata expires after **7 days**. No images or embeddings enter application logs or the diagnostic Postgres row.

The capture window is five minutes. A newer session supersedes an older awaiting session for the same participant. Scheduled Identity cleanup expires stale sessions and deletes expired artifacts/metadata.

## Boundaries

- `BIOMETRICS_DIAGNOSTICS=true` is required on both Identity and Biometrics and is valid only in staging/development/test. Production configuration rejects it.
- Only Ops administrators may create, list, inspect, or delete sessions. The server derives `requestedBy` from the authenticated Ops identity.
- The consent checkbox is an auditable admin attestation of consent obtained outside the app, not direct participant cryptographic proof.
- No eligible-participant picker is added; the existing Participants-page copy action remains the lookup path.
- This is not a liveness or matching accuracy benchmark and does not authorize threshold changes.
- Native face cropping/auto-capture remains separate future work.

## Consequences

Migration `0032_biometric_diagnostic_sessions` stores bounded session metadata and private object references, never image bytes or embeddings. Existing enrollment capture retention and ordinary transit-only sign-in/recovery remain unchanged when no diagnostic session is active. The feature is reusable for future staging investigations while imposing finite retention and explicit authorization on the new exception.
