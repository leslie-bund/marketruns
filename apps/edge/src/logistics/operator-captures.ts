import { Hono } from "hono";
import type { Env } from "../config/env.js";
import { errorResponse, jsonResponse } from "../do/runtime/index.js";
import { createLogisticsDatabase } from "./db.js";
import { PostgresLogisticsRepository } from "./repository.js";
import { operatorProxyAuth, operatorProxyIdentity } from "./operator-auth.js";

const MAX_CAPTURE_BYTES = 10 * 1024 * 1024;
const CAPTURE_TYPES = new Map([["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"]]);

export function operatorCaptureRoutes(options: {
  resolveScope?: (env: Env, userId: string, organizationId: string, pointId: string) => Promise<{ role: string }>;
} = {}): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", operatorProxyAuth());
  app.post("/captures", async (c) => {
    const contentType = (c.req.header("content-type") ?? "").split(";")[0]!.toLowerCase();
    const extension = CAPTURE_TYPES.get(contentType);
    if (!extension) return errorResponse(415, "invalid-capture-type", "Custody evidence must be a JPEG, PNG, or WebP image");
    const declared = Number(c.req.header("content-length"));
    if (Number.isFinite(declared) && declared > MAX_CAPTURE_BYTES) return errorResponse(413, "capture-too-large", "Custody evidence exceeds 10 MB");
    const identity = operatorProxyIdentity(c);
    let resources: ReturnType<typeof createLogisticsDatabase> | undefined;
    try {
      let scope: { role: string };
      if (options.resolveScope) scope = await options.resolveScope(c.env, identity.userId, identity.organizationId, identity.pointId);
      else {
        resources = createLogisticsDatabase(c.env);
        scope = await new PostgresLogisticsRepository(resources.db).resolveOperatorScope(identity.userId, identity.organizationId, identity.pointId);
      }
      if (!["owner", "manager", "receiver", "dispatcher"].includes(scope.role)) {
        return errorResponse(403, "forbidden", "Point Role cannot capture custody evidence");
      }
      const bytes = await c.req.arrayBuffer();
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_CAPTURE_BYTES) {
        return errorResponse(413, "invalid-capture-size", "Custody evidence must contain between 1 byte and 10 MB");
      }
      const capturedAt = Date.now();
      const key = `evidence/runs/logistics/${encodeURIComponent(identity.pointId)}/${crypto.randomUUID()}.${extension}`;
      await c.env.ARCHIVE_BUCKET.put(key, bytes, {
        httpMetadata: { contentType },
        customMetadata: {
          logisticsPointId: identity.pointId,
          organizationId: identity.organizationId,
          capturedByUserId: identity.userId,
          capturedAt: String(capturedAt),
        },
      });
      return jsonResponse({ ref: `r2://archive/${key}`, capturedAt }, 201);
    } finally {
      if (resources) await resources.client.end().catch(() => undefined);
    }
  });
  return app;
}
