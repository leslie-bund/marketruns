import { Hono } from "hono";
import { RequestIdSchema } from "@market-runs/proto";
import { internalServiceAuth } from "./http/auth.js";
import type { PaymentsRouteDeps } from "./http/types.js";
import { collectionRoutes } from "./routes/collections.js";
import { dispatchRoutes } from "./routes/dispatches.js";
import { payableRoutes } from "./routes/payables.js";
import { payoutAccountRoutes } from "./routes/payout-accounts.js";
import { recoveryRoutes } from "./routes/recovery.js";
import { refundResolutionRoutes } from "./routes/refund-resolutions.js";
import { settlementRoutes } from "./routes/settlements.js";
import { webhookRoutes } from "./routes/webhooks.js";

function resolveRequestId(header: string | undefined): string {
  return header !== undefined && RequestIdSchema.safeParse(header).success ? header : crypto.randomUUID();
}

export function createPaymentsHttpApp(deps: PaymentsRouteDeps): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    const started = Date.now();
    const requestId = resolveRequestId(c.req.header("x-request-id"));
    let status = 500;
    try {
      await next();
      status = c.res.status;
      try {
        c.res.headers.set("x-request-id", requestId);
      } catch {
        // Immutable headers still receive the same request log.
      }
    } finally {
      console.log(JSON.stringify({
        requestId,
        method: c.req.method,
        path: c.req.path,
        status,
        ms: Date.now() - started,
      }));
    }
  });

  app.use("*", internalServiceAuth(deps.options));
  app.get("/healthz", () => Response.json({
    ok: true,
    service: "market-runs-payments",
    dispatcher: deps.options.dispatcherKind ?? "custom",
  }));

  app.route("/", recoveryRoutes(deps));
  app.route("/", settlementRoutes(deps));
  app.route("/", dispatchRoutes(deps));
  app.route("/", webhookRoutes(deps));
  app.route("/", collectionRoutes(deps));
  app.route("/", payableRoutes(deps));
  app.route("/", refundResolutionRoutes(deps));
  app.route("/", payoutAccountRoutes(deps));

  app.notFound((c) => Response.json(
    { error: "not-found", message: `no route: ${c.req.method} ${c.req.path}` },
    { status: 404 },
  ));
  return app;
}
