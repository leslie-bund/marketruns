import type { MiddlewareHandler } from "hono";
import type { PaymentsAppOptions } from "../options.js";

export function internalServiceAuth(options: PaymentsAppOptions): MiddlewareHandler {
  return async (c, next) => {
    const auth = options.participantAuth;
    if (!auth) return next();
    if (c.req.method === "GET" && c.req.path === "/healthz") return next();
    if (c.req.method === "POST" && (c.req.path === "/webhooks/transfers" || c.req.path === "/webhooks/charges")) {
      return next();
    }
    if (auth.internalToken) {
      if (c.req.header("x-payments-internal") === auth.internalToken) return next();
      return Response.json({ error: "unauthorized", message: "valid internal authentication is required" }, { status: 401 });
    }
    if (auth.allowHeaderAuth === true) return next();
    return Response.json(
      { error: "payments-auth-unconfigured", message: "PAYMENTS_INTERNAL_TOKEN is required" },
      { status: 503 },
    );
  };
}

export function requireAdminOperator(request: Request): string | Response {
  if (request.headers.get("x-ops-role") !== "admin") {
    return Response.json({ error: "forbidden", message: "admin role is required" }, { status: 403 });
  }
  const operator = request.headers.get("x-ops-operator-id")?.trim();
  if (!operator) {
    return Response.json({ error: "unauthorized", message: "authenticated Ops operator identity is required" }, { status: 401 });
  }
  return operator;
}

type PayoutParticipant = { id: string; role: "seller" | "runner" };

export function requirePayoutParticipant(request: Request, options: PaymentsAppOptions): PayoutParticipant | Response {
  const auth = options.participantAuth;
  if (auth?.internalToken) {
    if (request.headers.get("x-payments-internal") !== auth.internalToken) {
      return Response.json({ error: "unauthorized", message: "valid internal authentication is required" }, { status: 401 });
    }
  } else if (auth?.allowHeaderAuth !== true) {
    return Response.json(
      { error: "payments-auth-unconfigured", message: "PAYMENTS_INTERNAL_TOKEN is required" },
      { status: 503 },
    );
  }

  const id = request.headers.get("x-participant-id");
  const role = request.headers.get("x-participant-role");
  if (!id || !role) {
    return Response.json({ error: "unauthorized", message: "resolved participant identity is required" }, { status: 401 });
  }
  if (role !== "seller" && role !== "runner") {
    return Response.json({ error: "forbidden", message: "seller or runner role is required" }, { status: 403 });
  }
  return { id, role };
}

export function requireSameParticipant(resolvedId: string, requestedId: string): Response | null {
  if (resolvedId === requestedId) return null;
  return Response.json({ error: "forbidden", message: "cannot manage another participant's payout account" }, { status: 403 });
}
