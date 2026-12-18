import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../config/env.js";
import { errorResponse } from "../do/runtime/index.js";
import { correlationHeaders } from "../app/middleware/request-id.js";
import { createLogisticsDatabase, logisticsDatabaseConfigured } from "../logistics/db.js";
import { LogisticsError, PostgresLogisticsRepository } from "../logistics/repository.js";
import { LogisticsService } from "../logistics/service.js";
import { requireOpsRole } from "./auth.js";

const InviteOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80),
  ownerEmail: z.string().trim().email().max(320),
  resend: z.boolean().default(false),
  pointId: z.string().trim().min(1).max(200).optional(),
}).strict();

export interface MusterOrganizationRouteOptions {
  bindPoint?: (input: { pointId: string; organizationId: string; actorId: string }) => Promise<unknown>;
}

async function bindPointForInvitation(env: Env, actorId: string, pointId: string, organizationId: string) {
  if (!logisticsDatabaseConfigured(env)) {
    throw new LogisticsError(503, "logistics-database-unconfigured", "Configure HYPERDRIVE or local DATABASE_URL for logistics");
  }
  const resources = createLogisticsDatabase(env);
  try {
    const service = new LogisticsService({ repository: new PostgresLogisticsRepository(resources.db) });
    return await service.bindPointToOrganization(actorId, pointId, organizationId);
  } finally {
    await resources.client.end().catch(() => undefined);
  }
}

function inviteResponse(body: unknown, status: number, requestId: string): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store", "x-request-id": requestId },
  });
}

export function musterOrganizationRoutes(options: MusterOrganizationRouteOptions = {}): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.post("/organizations/invite", requireOpsRole("admin"), async (c) => {
    const parsed = InviteOrganizationSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(400, "invalid-request", "Organization invitation failed validation", { issues: parsed.error.issues });
    const base = c.env.IDENTITY_URL ?? "http://localhost:8789";
    const headers = correlationHeaders(c, {
      "content-type": "application/json",
      ...(c.env.IDENTITY_INTERNAL_TOKEN ? { "x-identity-internal": c.env.IDENTITY_INTERNAL_TOKEN } : {}),
    });
    const identityInput = {
      name: parsed.data.name,
      slug: parsed.data.slug,
      ownerEmail: parsed.data.ownerEmail,
      resend: parsed.data.resend,
    };
    const response = await (c.env.IDENTITY_SERVICE ?? { fetch }).fetch(new URL("/participant-auth/internal/organizations", base), {
      method: "POST",
      headers,
      body: JSON.stringify(identityInput),
    }).catch(() => null);
    if (!response) return errorResponse(503, "identity-unavailable", "Participant identity service did not respond");
    const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
    const requestId = response.headers.get("x-request-id") ?? c.get("requestId");
    if (!response.ok) {
      return inviteResponse(
        payload ?? { error: "identity-request-failed", message: "Participant identity service did not return a JSON response" },
        response.status,
        requestId,
      );
    }
    if (!parsed.data.pointId) {
      return inviteResponse(payload ?? {}, response.status, requestId);
    }
    const organization = payload?.organization;
    const organizationId = organization && typeof organization === "object" && "id" in organization
      ? (organization as { id?: unknown }).id
      : null;
    if (typeof organizationId !== "string" || !organizationId) {
      return errorResponse(502, "organization-id-missing", "Participant identity service did not return the provisioned Organization id");
    }
    const actorId = c.get("opsIdentity")?.id ?? "ops";
    try {
      const point = await (options.bindPoint ?? ((input: { pointId: string; organizationId: string; actorId: string }) =>
        bindPointForInvitation(c.env, input.actorId, input.pointId, input.organizationId)))({
        pointId: parsed.data.pointId,
        organizationId,
        actorId,
      });
      return inviteResponse({ ...payload, point }, response.status, requestId);
    } catch (cause) {
      const status = cause instanceof LogisticsError ? cause.status : 502;
      const code = cause instanceof LogisticsError ? cause.code : "point-binding-failed";
      const message = cause instanceof Error ? cause.message : "The Point could not be bound to the Organization.";
      return errorResponse(
        status,
        code,
        `${message} The Organization invitation was created; retry with resend=true or map the Point in Logistics configuration.`,
        {
          organization: payload?.organization,
          invitation: payload?.invitation,
          pointId: parsed.data.pointId,
          requestId,
        },
      );
    }
  });
  return app;
}
