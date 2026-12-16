import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import { errorResponse } from "../do/runtime/index.js";
import type { Env } from "../config/env.js";

export interface OperatorProxyEnvironment {
  MUSTER_INTERNAL_TOKEN?: string;
}

export interface OperatorProxyIdentity {
  userId: string;
  organizationId: string;
  pointId: string;
}

declare module "hono" {
  interface ContextVariableMap {
    operatorProxyIdentity: OperatorProxyIdentity;
  }
}

const IdentityHeadersSchema = z.object({
  userId: z.string().min(1).max(200),
  organizationId: z.string().min(1).max(200),
  pointId: z.string().min(1).max(200),
});

async function tokenMatches(provided: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index]! ^ b[index]!;
  return difference === 0;
}

export function operatorProxyAuth(options: { token?: string } = {}): MiddlewareHandler<{ Bindings: Env & OperatorProxyEnvironment }> {
  return async (c, next) => {
    const token = options.token ?? c.env.MUSTER_INTERNAL_TOKEN;
    if (!token || token.length < 32) {
      return errorResponse(503, "operator-proxy-unconfigured", "MUSTER_INTERNAL_TOKEN must contain at least 32 characters");
    }
    const authorization = c.req.header("authorization");
    if (!authorization?.startsWith("Bearer ") || !(await tokenMatches(authorization.slice(7), token))) {
      return errorResponse(401, "unauthorized", "Authenticated Muster BFF credentials are required");
    }
    const identity = IdentityHeadersSchema.safeParse({
      userId: c.req.header("x-muster-user-id"),
      organizationId: c.req.header("x-muster-organization-id"),
      pointId: c.req.header("x-muster-point-id"),
    });
    if (!identity.success) {
      return errorResponse(400, "participant-identity-required", "Authenticated proxy requests require Participant auth user, Organization, and Point headers");
    }
    c.set("operatorProxyIdentity", identity.data);
    await next();
  };
}

export function operatorProxyIdentity(c: Context): OperatorProxyIdentity {
  const identity = c.get("operatorProxyIdentity");
  if (!identity) throw new Error("operator proxy identity middleware is not mounted");
  return identity;
}
