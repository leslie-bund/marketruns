import { Hono, type Context } from "hono";
import { RetainedMediaHoldRequestSchema } from "@market-runs/proto";
import { optionalFilter, parseListParams } from "../admin.js";
import { withArchiveDatabase, type ArchiveHttpEnvironment } from "../http/database.js";
import {
  listRetainedMedia,
  parseRetainedMediaStatus,
  setRetainedMediaHold,
} from "../media-retention.js";
import {
  listMusterEvidence,
  parseMusterEvidenceKind,
  parseMusterEvidenceStatus,
  setMusterEvidenceHold,
} from "../muster-retention.js";

async function holdInput(c: Context<ArchiveHttpEnvironment>, action: "hold" | "release") {
  if (action === "release") return { data: undefined, response: undefined };
  const parsed = RetainedMediaHoldRequestSchema.safeParse(await c.req.json().catch(() => null));
  return parsed.success
    ? { data: parsed.data, response: undefined }
    : { data: undefined, response: Response.json({ error: "invalid-body", message: "hold reason and actor are required" }, { status: 400 }) };
}

export function retentionRoutes(): Hono<ArchiveHttpEnvironment> {
  const app = new Hono<ArchiveHttpEnvironment>();

  app.get("/admin/muster-evidence", async (c) => {
    const url = new URL(c.req.url);
    const params = parseListParams(url);
    if (params instanceof Response) return params;
    const status = parseMusterEvidenceStatus(optionalFilter(url, "status"));
    if (status instanceof Response) return status;
    const kind = parseMusterEvidenceKind(optionalFilter(url, "kind"));
    if (kind instanceof Response) return kind;
    const list = await withArchiveDatabase(c, async (db) => db.transaction(async (tx) => listMusterEvidence(tx, {
      status,
      kind,
      runId: optionalFilter(url, "runId"),
    }, params)));
    return Response.json(list);
  });

  const musterHold = (action: "hold" | "release") => async (c: Context<ArchiveHttpEnvironment>) => {
    const input = await holdInput(c, action);
    if (input.response) return input.response;
    const result = await withArchiveDatabase(c, async (db) => db.transaction(async (tx) =>
      setMusterEvidenceHold(tx, c.req.param("id") ?? "", action, input.data),
    ));
    if (result === "not-found") return Response.json({ error: "unknown-muster-evidence" }, { status: 404 });
    if (result === "deleted") return Response.json({ error: "muster-evidence-deleted" }, { status: 409 });
    if (result === "cleanup-in-progress") return Response.json({ error: "muster-evidence-cleanup-in-progress" }, { status: 409 });
    if (result === "not-held") return Response.json({ error: "muster-evidence-not-held" }, { status: 409 });
    return Response.json({ evidence: result });
  };
  app.post("/admin/muster-evidence/:id/hold", musterHold("hold"));
  app.post("/admin/muster-evidence/:id/release", musterHold("release"));

  app.get("/admin/retained-media", async (c) => {
    const url = new URL(c.req.url);
    const params = parseListParams(url);
    if (params instanceof Response) return params;
    const status = parseRetainedMediaStatus(optionalFilter(url, "status"));
    if (status instanceof Response) return status;
    const subjectType = optionalFilter(url, "subjectType");
    if (subjectType !== null && subjectType !== "product" && subjectType !== "intent") {
      return Response.json({ error: "invalid-query", message: "subjectType must be product or intent" }, { status: 400 });
    }
    const list = await withArchiveDatabase(c, async (db) => db.transaction(async (tx) => listRetainedMedia(tx, {
      status,
      subjectType,
      subjectId: optionalFilter(url, "subjectId"),
      runId: optionalFilter(url, "runId"),
    }, params)));
    return Response.json(list);
  });

  const mediaHold = (action: "hold" | "release") => async (c: Context<ArchiveHttpEnvironment>) => {
    const input = await holdInput(c, action);
    if (input.response) return input.response;
    const result = await withArchiveDatabase(c, async (db) => db.transaction(async (tx) =>
      setRetainedMediaHold(tx, c.req.param("id") ?? "", action, input.data),
    ));
    if (result === "not-found") return Response.json({ error: "unknown-retained-media" }, { status: 404 });
    if (result === "deleted") return Response.json({ error: "retained-media-deleted" }, { status: 409 });
    if (result === "cleanup-in-progress") return Response.json({ error: "retained-media-cleanup-in-progress" }, { status: 409 });
    if (result === "not-held") return Response.json({ error: "retained-media-not-held" }, { status: 409 });
    return Response.json({ media: result });
  };
  app.post("/admin/retained-media/:id/hold", mediaHold("hold"));
  app.post("/admin/retained-media/:id/release", mediaHold("release"));

  return app;
}
