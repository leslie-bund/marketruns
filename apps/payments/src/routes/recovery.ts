import { Hono } from "hono";
import { optionalFilter } from "../http/query.js";
import type { PaymentsRouteDeps } from "../http/types.js";
import { listRecovery } from "../recovery.js";

export function recoveryRoutes({ store, options }: PaymentsRouteDeps): Hono {
  const app = new Hono();

  app.get("/recovery", async (c) => {
    if (!options.settlements || !options.collections) {
      return Response.json(
        { error: "recovery-unconfigured", message: "durable settlement and collection reads are required" },
        { status: 503 },
      );
    }
    const now = options.now?.() ?? new Date();
    return Response.json(await listRecovery(
      options.settlements,
      store,
      options.collections.holds,
      options.collections.refunds,
      optionalFilter(new URL(c.req.url), "market"),
      now,
    ));
  });

  return app;
}
