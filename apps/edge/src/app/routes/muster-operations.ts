import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { PackageMeasurementSchema } from "@market-runs/proto";
import type { Env } from "../../config/env.js";
import { errorResponse } from "../../do/runtime/index.js";
import { internalPost } from "../../do/transport.js";
import { correlationHeaders } from "../middleware/request-id.js";
import { requireOpsRole } from "../../ops-console/auth.js";
import { coreRegistry } from "../../registry/index.js";

const ReceiptInput = z.object({
  challengeId: z.string().min(1),
  challenge: z.string().min(6).max(1000),
  photoCaptureRef: z.string().min(1),
}).strict();

const CollectionInput = z.object({
  challengeId: z.string().min(1),
  challenge: z.string().min(6).max(1000),
  photoCaptureRef: z.string().min(1),
  collectedByParticipantId: z.string().min(1).nullable().optional(),
  designatedReceiverName: z.string().trim().min(1).max(100).nullable().optional(),
}).strict().refine((input) => input.collectedByParticipantId != null || input.designatedReceiverName != null, {
  message: "Buyer Collection requires a buyer or designated receiver",
});

const MeasurementInput = z.object({
  id: z.string().min(1),
  pointId: z.string().min(1),
  packages: z.array(PackageMeasurementSchema).min(1),
  totalActualWeightKg: z.number().finite().positive(),
  scaleId: z.string().min(1),
  scaleDisplayCaptureRefs: z.array(z.string().min(1)).min(1),
  notes: z.string().trim().min(1).max(2000).optional(),
}).strict();

type EdgeContext = Context<{ Bindings: Env }>;

function runId(c: EdgeContext): string {
  return decodeURIComponent(c.req.param("runId") ?? "");
}

function runStub(c: EdgeContext): DurableObjectStub {
  return c.env.RUN_DO.get(c.env.RUN_DO.idFromName(runId(c)));
}

function recoveryHeaders(c: EdgeContext): Headers {
  return correlationHeaders(c, { "x-run-id": runId(c) });
}

function challenge(c: EdgeContext, event: "receipt" | "collection"): Promise<Response> {
  const target = new URL(`http://do/muster/${event}/challenge`);
  target.searchParams.set("operatorId", c.get("opsIdentity").id);
  target.searchParams.set("runId", runId(c));
  return runStub(c).fetch(new Request(target, { headers: recoveryHeaders(c) }));
}

async function input<S extends z.ZodTypeAny>(c: EdgeContext, schema: S): Promise<z.output<S> | Response> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  return parsed.success
    ? parsed.data
    : errorResponse(400, "invalid-body", "Muster operation failed validation", { issues: parsed.error.issues });
}

async function pointReadAllowed(c: EdgeContext): Promise<Response | null> {
  const receipt = await coreRegistry(c.env).musterPointReceipt(runId(c));
  if (!receipt) return errorResponse(404, "unknown-muster-receipt", "Muster Point Receipt is unknown");
  const identity = c.get("opsIdentity");
  if (identity.role === "admin") return null;
  const scoped = (await coreRegistry(c.env).listMusterPointStaff(receipt.pointId)).some((scope) =>
    scope.operatorId === identity.id && scope.active && scope.revokedAt == null);
  return scoped ? null : errorResponse(403, "forbidden", "point-scoped staff or global admin required");
}

export function musterOperationRoutes(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", async (c, next) => {
    if (!new URL(c.req.url).pathname.includes("/muster/")) return next();
    return requireOpsRole("operator")(c, next);
  });

  app.get("/:runId/muster/receipt/challenge", (c) => challenge(c, "receipt"));
  app.post("/:runId/muster/receipt", async (c) => {
    const parsed = await input(c, ReceiptInput);
    if (parsed instanceof Response) return parsed;
    return runStub(c).fetch(internalPost("/muster/receipt", {
      ...parsed,
      receivedByOperatorId: c.get("opsIdentity").id,
    }, recoveryHeaders(c)));
  });

  app.get("/:runId/muster/collection/challenge", (c) => challenge(c, "collection"));
  app.post("/:runId/muster/collection", async (c) => {
    const parsed = await input(c, CollectionInput);
    if (parsed instanceof Response) return parsed;
    return runStub(c).fetch(internalPost("/muster/collection", {
      ...parsed,
      confirmedByOperatorId: c.get("opsIdentity").id,
    }, recoveryHeaders(c)));
  });

  app.get("/:runId/muster/measurements", async (c) => {
    const denied = await pointReadAllowed(c);
    if (denied) return denied;
    const target = new URL("http://do/muster/measurements");
    target.searchParams.set("runId", runId(c));
    return runStub(c).fetch(new Request(target, { headers: recoveryHeaders(c) }));
  });
  app.post("/:runId/muster/measurements", async (c) => {
    const parsed = await input(c, MeasurementInput);
    if (parsed instanceof Response) return parsed;
    return runStub(c).fetch(internalPost("/muster/measurements", {
      ...parsed,
      measuredByOperatorId: c.get("opsIdentity").id,
    }, recoveryHeaders(c)));
  });
  app.get("/:runId/muster", async (c) => {
    const denied = await pointReadAllowed(c);
    if (denied) return denied;
    const target = new URL("http://do/muster");
    target.searchParams.set("runId", runId(c));
    return runStub(c).fetch(new Request(target, { headers: recoveryHeaders(c) }));
  });

  return app;
}
