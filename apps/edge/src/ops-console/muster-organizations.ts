import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../config/env.js";
import { errorResponse } from "../do/runtime/index.js";
import { correlationHeaders } from "../app/middleware/request-id.js";
import { requireOpsRole } from "./auth.js";

const InviteOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80),
  ownerEmail: z.string().trim().email().max(320),
  resend: z.boolean().default(false),
}).strict();

export function musterOrganizationRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.post("/organizations/invite", requireOpsRole("admin"), async (c) => {
    const parsed = InviteOrganizationSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(400, "invalid-request", "Organization invitation failed validation", { issues: parsed.error.issues });
    const base = c.env.IDENTITY_URL ?? "http://localhost:8789";
    const headers = correlationHeaders(c, {
      "content-type": "application/json",
      ...(c.env.IDENTITY_INTERNAL_TOKEN ? { "x-identity-internal": c.env.IDENTITY_INTERNAL_TOKEN } : {}),
    });
    const response = await (c.env.IDENTITY_SERVICE ?? { fetch }).fetch(new URL("/participant-auth/internal/organizations", base), {
      method: "POST",
      headers,
      body: JSON.stringify(parsed.data),
    }).catch(() => null);
    if (!response) return errorResponse(503, "identity-unavailable", "Participant identity service did not respond");
    return new Response(response.body, {
      status: response.status,
      headers: {
        "content-type": response.headers.get("content-type") ?? "application/json",
        "x-request-id": response.headers.get("x-request-id") ?? c.get("requestId"),
      },
    });
  });
  return app;
}
