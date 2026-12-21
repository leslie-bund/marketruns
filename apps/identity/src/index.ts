import { createDatabase } from "./db.js";
import type { Env } from "./env.js";
import { RequestIdSchema } from "@market-runs/proto";
import { cleanupExpiredEnrollmentCaptures, createIdentityApp } from "./app.js";
import { createR2CaptureStore } from "./capture-store.js";
import { createFaceVerifier, createLocalFaceVerifier } from "./face-verifier.js";
import { createPasskeyVerifier } from "./passkey-verifier.js";
import { createDrizzleStore } from "./store.js";
import { validateIdentityRuntime } from "./runtime-config.js";
import { biometricDiagnosticsEnabled } from "./env.js";
import { createDrizzleBiometricDiagnostics } from "./biometric-diagnostics.js";
import { handleParticipantAuthRequest, participantAuthPath } from "./participant-auth/index.js";
import { enforceIdentityRateLimit } from "./participant-auth/rate-limit.js";

/**
 * The identity worker: owns all credential/biometric state (face enrollment +
 * verification, device credentials, sessions, device resets) in Postgres —
 * the system of record (ADR-0011). The edge NEVER touches this database; it
 * proxies /auth/* here (IDENTITY_URL) exactly the way the ops console proxies
 * reach the archive (OPS_ARCHIVE_URL pattern).
 *
 * Per-request connection lifecycle mirrors apps/archive (postgres-js max: 1,
 * closed in finally) — Worker isolates are short-lived.
 */

/**
 * Request correlation (x-request-id): honor a well-formed inbound id, else
 * generate one; echo it on the response and emit one parseable log line per
 * request — { requestId, method, path, status, ms }. Cheap, no bodies.
 */
function resolveRequestId(header: string | null): string {
  return header !== null && RequestIdSchema.safeParse(header).success ? header : crypto.randomUUID();
}

function requestLogPath(path: string): string {
  return /^\/auth\/face\/job\/.+/.test(path) ? "/auth/face/job/[redacted]" : path;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const started = Date.now();
    const requestId = resolveRequestId(request.headers.get("x-request-id"));
    let status = 500;
    try {
      validateIdentityRuntime(env);
      const url = new URL(request.url);
      let response: Response;
      // Health checks validate deployed configuration without opening Postgres.
      if (request.method === "GET" && url.pathname === "/healthz") {
        response = Response.json({ ok: true, service: "market-runs-identity" });
      } else {
        const rateLimited = await enforceIdentityRateLimit(request, env);
        if (rateLimited) {
          response = rateLimited;
        } else {
          const { db, client } = createDatabase(env);
          try {
            const store = createDrizzleStore(db);
            if (participantAuthPath(url.pathname)) {
              response = await handleParticipantAuthRequest(request, env, db, store);
            } else {
              const diagnostics = biometricDiagnosticsEnabled(env) && env.IDENTITY_CAPTURES ? createDrizzleBiometricDiagnostics(db, env.IDENTITY_CAPTURES) : undefined;
              const app = createIdentityApp({
                store,
                faceVerifier: createFaceVerifier(env),
                localFaceVerifier: createLocalFaceVerifier(env, requestId),
                passkeyVerifier: createPasskeyVerifier(env),
                ...(diagnostics ? { diagnostics } : {}),
              });
              response = await app.fetch(request, env);
            }
          } finally {
            await client.end();
          }
        }
      }
      status = response.status;
      try {
        response.headers.set("x-request-id", requestId);
      } catch {
        /* immutable headers — skip the echo, keep the log line */
      }
      return response;
    } finally {
      console.log(
        JSON.stringify({
          requestId,
          method: request.method,
          path: requestLogPath(new URL(request.url).pathname),
          status,
          ms: Date.now() - started,
        }),
      );
    }
  },
  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    const { db, client } = createDatabase(env);
    const store = createDrizzleStore(db);
    try {
      if (env.IDENTITY_CAPTURES) await cleanupExpiredEnrollmentCaptures(store, createR2CaptureStore(env.IDENTITY_CAPTURES), new Date());
      if (biometricDiagnosticsEnabled(env) && env.IDENTITY_CAPTURES) await createDrizzleBiometricDiagnostics(db, env.IDENTITY_CAPTURES).cleanup();
      await store.deleteResolvedAccessProofs(new Date());
    } finally {
      await client.end();
    }
  },
};
