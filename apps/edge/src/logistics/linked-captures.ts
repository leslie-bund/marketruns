import { sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { Env } from "../config/env.js";
import { errorResponse, jsonResponse } from "../do/runtime/index.js";
import type { Participant } from "../app/middleware/participant.js";
import { createLogisticsDatabase } from "./db.js";
import { operatorProxyAuth, operatorProxyIdentity } from "./operator-auth.js";
import { LogisticsError, PostgresLogisticsRepository, type OperatorScope } from "./repository.js";

const CAPTURE_TTL_MS = 15 * 60 * 1000;
const MAX_CAPTURE_BYTES = 10 * 1024 * 1024;
const CAPTURE_TYPES = new Map([["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"]]);
const IdSchema = z.string().trim().min(1).max(200);
const LinkedCaptureInputSchema = z.object({
  subjectKind: z.enum(["cart", "load", "custody-challenge"]),
  subjectId: IdSchema,
}).strict();

const date = (value: number): string => new Date(value).toISOString();
const millis = (value: unknown): number => value instanceof Date ? value.getTime() : new Date(String(value)).getTime();
const text = (value: unknown): string => String(value);

async function digest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function secret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function projection(row: Record<string, unknown>, captureUrl: string | null = null) {
  return {
    captureId: text(row.id),
    subjectKind: text(row.subject_kind),
    subjectId: text(row.subject_id),
    status: text(row.status),
    captureUrl,
    captureRef: row.capture_ref === null ? null : text(row.capture_ref),
    capturedAt: row.captured_at === null ? null : millis(row.captured_at),
    expiresAt: millis(row.expires_at),
  };
}

function assertScope(scope: OperatorScope, pointId: string): void {
  if (scope.pointId !== pointId || !["owner", "manager", "receiver"].includes(scope.role)) {
    throw new LogisticsError(403, "forbidden", "An owner, manager, or receiver Point Role is required");
  }
}

async function assertSubject(db: ReturnType<typeof createLogisticsDatabase>["db"], pointId: string, input: z.infer<typeof LinkedCaptureInputSchema>): Promise<void> {
  const result = input.subjectKind === "cart"
    ? await db.execute(sql`SELECT cart_id AS id FROM fulfillment_carts WHERE cart_id = ${input.subjectId}`)
    : input.subjectKind === "load"
      ? await db.execute(sql`SELECT id FROM second_mile_loads WHERE id = ${input.subjectId} AND sortation_point_id = ${pointId}`)
      : await db.execute(sql`SELECT id FROM custody_challenges WHERE id = ${input.subjectId} AND subjects->>'pointId' = ${pointId}`);
  const rows = Array.isArray(result) ? result : Array.from(result as unknown as Iterable<unknown>);
  if (rows.length !== 1) throw new LogisticsError(409, "capture-subject-mismatch", "The capture subject does not belong to this Point");
}

export function linkedCaptureOperatorRoutes(options: {
  musterInternalToken?: string;
  now?: () => number;
  resolveScope?: (env: Env, userId: string, organizationId: string, pointId: string) => Promise<OperatorScope>;
} = {}): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", operatorProxyAuth(options.musterInternalToken !== undefined ? { token: options.musterInternalToken } : {}));

  app.post("/points/:pointId/capture-links", async (c) => {
    let resources: ReturnType<typeof createLogisticsDatabase> | undefined;
    try {
      const pointId = IdSchema.parse(c.req.param("pointId"));
      const identity = operatorProxyIdentity(c);
      if (identity.pointId !== pointId) throw new LogisticsError(403, "proxy-scope-mismatch", "Authenticated proxy Point must match the requested Point");
      const input = LinkedCaptureInputSchema.parse(await c.req.json().catch(() => null));
      const scope = options.resolveScope
        ? await options.resolveScope(c.env, identity.userId, identity.organizationId, pointId)
        : await (async () => {
            resources = createLogisticsDatabase(c.env);
            return new PostgresLogisticsRepository(resources.db).resolveOperatorScope(identity.userId, identity.organizationId, pointId);
          })();
      assertScope(scope, pointId);
      if (!resources) resources = createLogisticsDatabase(c.env);
      await assertSubject(resources.db, pointId, input);
      const now = (options.now ?? Date.now)();
      const id = crypto.randomUUID();
      const token = secret();
      await resources.db.execute(sql`
        INSERT INTO linked_capture_sessions (
          id, token_digest, organization_id, point_id, subject_kind, subject_id,
          created_by_user_id, created_by_participant_id, status, expires_at, created_at
        ) VALUES (
          ${id}, ${await digest(token)}, ${identity.organizationId}, ${pointId}, ${input.subjectKind}, ${input.subjectId},
          ${identity.userId}, ${scope.participantId}, 'pending', ${date(now + CAPTURE_TTL_MS)}, ${date(now)}
        )
      `);
      const captureUrl = `marketruns://muster-capture?${new URLSearchParams({ captureId: id, token }).toString()}`;
      return jsonResponse({
        captureId: id, subjectKind: input.subjectKind, subjectId: input.subjectId, status: "pending",
        captureUrl, captureRef: null, capturedAt: null, expiresAt: now + CAPTURE_TTL_MS,
      }, 201);
    } catch (error) {
      if (error instanceof LogisticsError) return errorResponse(error.status, error.code, error.message);
      if (error instanceof z.ZodError) return errorResponse(400, "invalid-request", "Request failed validation", { issues: error.issues });
      return errorResponse(503, "logistics-unavailable", error instanceof Error ? error.message : String(error));
    } finally {
      if (resources) await resources.client.end().catch(() => undefined);
    }
  });

  app.get("/points/:pointId/capture-links/:captureId", async (c) => {
    let resources: ReturnType<typeof createLogisticsDatabase> | undefined;
    try {
      const pointId = IdSchema.parse(c.req.param("pointId"));
      const captureId = IdSchema.parse(c.req.param("captureId"));
      const identity = operatorProxyIdentity(c);
      if (identity.pointId !== pointId) throw new LogisticsError(403, "proxy-scope-mismatch", "Authenticated proxy Point must match the requested Point");
      if (options.resolveScope) assertScope(await options.resolveScope(c.env, identity.userId, identity.organizationId, pointId), pointId);
      resources = createLogisticsDatabase(c.env);
      if (!options.resolveScope) {
        assertScope(await new PostgresLogisticsRepository(resources.db).resolveOperatorScope(identity.userId, identity.organizationId, pointId), pointId);
      }
      const result = await resources.db.execute(sql`
        SELECT * FROM linked_capture_sessions
        WHERE id = ${captureId} AND point_id = ${pointId} AND organization_id = ${identity.organizationId}
          AND created_by_user_id = ${identity.userId}
      `);
      const rows = Array.isArray(result) ? result as Record<string, unknown>[] : Array.from(result as unknown as Iterable<Record<string, unknown>>);
      if (rows.length !== 1) throw new LogisticsError(404, "not-found", "Linked capture session not found");
      return jsonResponse(projection(rows[0]!));
    } catch (error) {
      if (error instanceof LogisticsError) return errorResponse(error.status, error.code, error.message);
      if (error instanceof z.ZodError) return errorResponse(400, "invalid-request", "Request failed validation", { issues: error.issues });
      return errorResponse(503, "logistics-unavailable", error instanceof Error ? error.message : String(error));
    } finally {
      if (resources) await resources.client.end().catch(() => undefined);
    }
  });
  return app;
}

export async function completeLinkedCapture(c: Context<{ Bindings: Env }>, now: () => number = Date.now): Promise<Response> {
  const captureId = IdSchema.parse(c.req.param("captureId"));
  const token = c.req.header("x-capture-token") ?? "";
  if (token.length < 32 || token.length > 200) return errorResponse(401, "capture-token-required", "A valid one-time capture token is required");
  const contentType = (c.req.header("content-type") ?? "").split(";")[0]!.toLowerCase();
  const extension = CAPTURE_TYPES.get(contentType);
  if (!extension) return errorResponse(415, "invalid-capture-type", "Linked capture evidence must be a JPEG, PNG, or WebP image");
  const declared = Number(c.req.header("content-length"));
  if (Number.isFinite(declared) && declared > MAX_CAPTURE_BYTES) return errorResponse(413, "capture-too-large", "Linked capture evidence exceeds 10 MB");
  const who = c.get("participant") as Participant | undefined;
  if (!who || ["anonymous", "unauthenticated"].includes(who.source)) return errorResponse(401, "unauthorized", "The linked Participant must sign in before capturing evidence");
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_CAPTURE_BYTES) return errorResponse(413, "invalid-capture-size", "Linked capture evidence must contain between 1 byte and 10 MB");
  const resources = createLogisticsDatabase(c.env);
  let key = "";
  try {
    return await resources.db.transaction(async (tx) => {
      const result = await tx.execute(sql`SELECT * FROM linked_capture_sessions WHERE id = ${captureId} FOR UPDATE`);
      const rows = Array.isArray(result) ? result as Record<string, unknown>[] : Array.from(result as unknown as Iterable<Record<string, unknown>>);
      const session = rows[0];
      if (!session) throw new LogisticsError(404, "not-found", "Linked capture session not found");
      const capturedAt = now();
      if (session.status !== "pending" || millis(session.expires_at) <= capturedAt || text(session.token_digest) !== await digest(token)) {
        throw new LogisticsError(409, "capture-link-unavailable", "The linked capture session is expired, consumed, or invalid");
      }
      const identity = await tx.execute(sql`
        SELECT link.participant_id, member.role
        FROM participant_auth_participant_link link
        JOIN operator_member member ON member.user_id = link.user_id
        JOIN logistics_network_points point ON point.organization_id = member.organization_id
        WHERE link.user_id = ${text(session.created_by_user_id)} AND link.participant_id = ${who.id}
          AND member.organization_id = ${text(session.organization_id)} AND point.id = ${text(session.point_id)}
      `);
      const identityRows = Array.isArray(identity) ? identity as Record<string, unknown>[] : Array.from(identity as unknown as Iterable<Record<string, unknown>>);
      if (identityRows.length !== 1 || !["owner", "manager", "receiver"].includes(text(identityRows[0]!.role))) {
        throw new LogisticsError(403, "forbidden", "The linked Participant no longer has the required Point Role");
      }
      key = `evidence/linked-captures/${captureId}/${crypto.randomUUID()}.${extension}`;
      await c.env.ARCHIVE_BUCKET.put(key, bytes, {
        httpMetadata: { contentType },
        customMetadata: {
          linkedCaptureId: captureId,
          logisticsPointId: text(session.point_id),
          organizationId: text(session.organization_id),
          capturedByParticipantId: who.id,
          capturedAt: String(capturedAt),
        },
      });
      await tx.execute(sql`
        UPDATE linked_capture_sessions SET status = 'captured', capture_ref = ${`r2://archive/${key}`},
          captured_by_participant_id = ${who.id}, captured_at = ${date(capturedAt)}
        WHERE id = ${captureId} AND status = 'pending'
      `);
      return jsonResponse({ captureId, status: "captured", ref: `r2://archive/${key}`, capturedAt });
    });
  } catch (error) {
    if (key) await c.env.ARCHIVE_BUCKET.delete(key).catch(() => undefined);
    if (error instanceof LogisticsError) return errorResponse(error.status, error.code, error.message);
    throw error;
  } finally {
    await resources.client.end().catch(() => undefined);
  }
}
