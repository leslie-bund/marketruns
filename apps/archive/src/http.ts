import { Hono } from "hono";
import type { Env } from "./env.js";
import type { ArchiveHttpEnvironment } from "./http/database.js";
import { adminRoutes } from "./routes/admin.js";
import { participantRoutes } from "./routes/participants.js";
import { retentionRoutes } from "./routes/retention.js";

function topologyError(env: Env): Response | null {
  if (!env.ARCHIVE_ENV || env.ARCHIVE_ENV === "development" || env.ARCHIVE_ENV === "test") return null;
  if (env.ARCHIVE_ENV !== "staging" && env.ARCHIVE_ENV !== "production") {
    return Response.json(
      { error: "archive-topology-unconfigured", message: "ARCHIVE_ENV must be development, test, staging, or production" },
      { status: 503 },
    );
  }
  if (!env.ARCHIVE_INTERNAL_TOKEN) {
    return Response.json(
      { error: "archive-topology-unconfigured", message: `ARCHIVE_INTERNAL_TOKEN is required when ARCHIVE_ENV=${env.ARCHIVE_ENV}` },
      { status: 503 },
    );
  }
  return null;
}

export function createArchiveApp(): Hono<ArchiveHttpEnvironment> {
  const app = new Hono<ArchiveHttpEnvironment>();

  app.use("*", async (c, next) => {
    const invalid = topologyError(c.env);
    if (invalid) return invalid;
    return next();
  });

  app.use("*", async (c, next) => {
    const protectedPath = c.req.path === "/reputation"
      || c.req.path === "/participant/history"
      || c.req.path.startsWith("/admin/");
    if (!protectedPath) return next();
    if (c.env.ARCHIVE_INTERNAL_TOKEN) {
      if (c.req.header("x-archive-internal") !== c.env.ARCHIVE_INTERNAL_TOKEN) {
        return Response.json({ error: "unauthorized", message: "valid internal authentication is required" }, { status: 401 });
      }
    } else if (c.env.ALLOW_HEADER_AUTH !== "true") {
      return Response.json(
        { error: "archive-auth-unconfigured", message: "ARCHIVE_INTERNAL_TOKEN is required" },
        { status: 503 },
      );
    }
    return next();
  });

  app.get("/healthz", () => Response.json({ ok: true, service: "market-runs-archive" }));
  app.route("/", participantRoutes());
  app.route("/", adminRoutes());
  app.route("/", retentionRoutes());
  app.notFound((c) => Response.json(
    { error: "not-found", message: `no route: ${c.req.method} ${c.req.path}` },
    { status: 404 },
  ));
  return app;
}
