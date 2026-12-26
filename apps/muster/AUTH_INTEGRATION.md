# Participant and operator auth integration

## Browser

Muster's same-origin `/participant-auth/*` BFF forwards Better Auth cookies and `set-auth-token` with `Cache-Control: no-store`. The browser client uses cookies and never persists the credential bearer. Public credential signup remains available, but public organization creation is disabled. An authenticated user can list organizations only after accepting a valid invitation.

For a browser-cookie exchange, send the fresh Participant face proof as `x-face-authorization: Bearer <face-proof>`. The legacy fallback also accepts `Authorization: Bearer <face-proof>` only when a `Cookie` header is present and `x-face-authorization` is absent. The dedicated header is preferred and required whenever `Authorization` carries a credential bearer.

## Native credential and trusted-device sequence

1. Call `POST /participant-auth/sign-up/email` or `POST /participant-auth/sign-in/email` with JSON credentials.
2. Read the signed credential from the `set-auth-token` response header. Store it in SecureStore, never AsyncStorage, a URL, or logs. The same response retains the browser session cookie.
3. Call `GET /participant-auth/participant` with `Authorization: Bearer <credential>` to resolve the canonical `participantId`.
4. Complete existing `POST /auth/face/verify` with a fresh capture and consent. This returns the short Participant face-proof session.
5. Within two minutes, call `POST /participant-auth/exchange` with:
   - `Authorization: Bearer <credential>`
   - `x-face-authorization: Bearer <face-proof>`
   - an empty JSON body or no body
6. The exchange returns the canonical `participantId` and short Participant bearer. Call existing `POST /auth/device-key/register` with `Authorization: Bearer <participant-session>` and the device-key registration JSON.
7. After registration, existing device-key authentication can issue short Participant sessions. A long credential bearer alone never authorizes exchange or trusted-device registration.

Any edge proxy must forward `Authorization`, `x-face-authorization`, and `set-auth-token` without putting tokens in query strings or request logs.

## Internal Ops organization provisioning

Only an internal caller with `x-identity-internal: <IDENTITY_INTERNAL_TOKEN>` may call:

```http
POST /participant-auth/internal/organizations
content-type: application/json
x-request-id: <operations-correlation-id>

{
  "name": "Amina Logistics",
  "slug": "amina-logistics",
  "ownerEmail": "owner@example.com",
  "resend": false
}
```

The owner does not need a credential account before provisioning. The route provisions a durable credential-less system auth user as inviter, creates or locks the organization by slug, and creates or reuses the owner invitation before sending email. The invited owner subsequently signs up or signs in with the invited email and calls `/participant-auth/organization/accept-invitation` with the opaque invitation ID.

Ops may include an optional `pointId` when it requests the invitation. The identity contract ignores that field; the edge strips it before calling identity, then binds the named Logistics Point to the provisioned Organization through the server-authoritative `logistics_network_points.organization_id` mapping. A Point already mapped to a different Organization is refused with `409 point-organization-conflict`; the Organization and invitation are not rolled back, so Ops must retry with `resend=true` or map the Point in Logistics configuration. Additional Points may be mapped to the same Organization later; the invitation binds only the initial Point.

- Repeating the same slug, name, and owner email returns the same pending invitation without another email unless `resend` is true.
- An expired pending invitation is renewed and resent.
- An accepted invitation is returned with `delivery: "not-required"` and is never rewritten.
- A slug reused with a different organization name returns 409.
- A delivery failure returns 502 with durable `organizationId` and `invitationId`; retry with `resend=true`.
- Validation failures return 400; missing/invalid internal authentication returns 403 or 503 in deployed identity; unexpected storage failures return an audit-correlated 503 without database details.

## Operator logistics BFF

The operator BFF calls the canonical edge base `/operator/logistics`, not the legacy `/operator/points` API. Each same-origin `/api/operator/*` handler requires an authenticated organization membership. The server then forwards `Authorization: Bearer <MUSTER_EDGE_SHARED_SECRET>` and the authenticated user, Organization, and Point headers. `MUSTER_EDGE_SHARED_SECRET` must match the edge `MUSTER_INTERNAL_TOKEN`; neither credential is exposed to the browser.

Muster never accepts a free-text Point ID. `GET /api/operator/points` resolves the signed-in user and selected Organization through the identity session, then calls the organization-scoped edge route `GET /operator/logistics/organization/points`. That route uses the same BFF shared secret and authenticated `x-muster-user-id`/`x-muster-organization-id` headers, requires no Point header, and returns only Points whose `organization_id` is mapped to that Organization and whose member link matches the user. The browser selects from that list. A Point-scoped command still sends `x-muster-point-id`, and the edge continues to enforce the mapping in `resolveOperatorScope`; the BFF cannot widen the list or assert a Point Role.

Organization membership remains invitation-only. Organization roles continue to govern member administration, while operational write controls use the role returned by `GET /points/:pointId/permissions`. The edge resolves and enforces the mapped Organization Point Role; the BFF's forwarded role header is not an authorization assertion.

The supported contracts are dashboard, incoming carts, inventory and movements, routes/runs, runner associations, Trip dispatch offers, packaging discrepancies, Delivery Group readiness lock, permissions, one-time linked-capture creation/status, and custody challenge/verify/confirm/pending. Dispatch sends `tripId`, `runnerId`, and an idempotency key. The returned Runner Offer is not represented as an assignment unless the edge actually returns an assignment ID.

Custody commands use JSON only. Legacy Run IDs, `/custody/receipt`, `/custody/collection`, and multipart Run confirmation are not supported. A challenge binds `action`, Product/Cart/Pallet `subjects`, and optional `tripId`; its QR payload and eight-character code can be verified without confirming custody. Muster creates an expiring one-time session through `POST /points/:pointId/capture-links`, then the linked Participant opens its `marketruns://muster-capture` deep link in the Expo app. The camera-only app uploads JPEG, PNG, or WebP bytes directly to `POST /captures/linked/:captureId`; edge verifies the token, Participant-to-operator link, current Point Role, and session expiry before storing the image privately. Muster polls the operator capture-status route and receives only the private `ref` and server-assigned epoch-millisecond `capturedAt`. Desktop file uploads are not accepted. Confirmation remains disabled until linked capture succeeds. Offline submission calls `/custody/pending` and remains pending; Muster does not maintain a local confirmed state or offline queue.

Property verification is restored through the canonical operator routes. Document and premises list/create contracts use `/points/:pointId/verification/documents` and `/points/:pointId/verification/premises`. Dedicated same-origin multipart BFF routes forward actual PDF, JPEG, PNG, or WebP bytes to the corresponding `/upload` endpoints; document uploads include only the validated kind and lease-validity headers. Private references and submission timestamps come from edge responses. Owners and managers may submit pending evidence, while other Point Roles receive read-only explanations. Muster exposes no document review, premises confirmation, direct-inspection, inspector-identity, or reviewer-identity mutation: those decisions remain independent Ops operations.
