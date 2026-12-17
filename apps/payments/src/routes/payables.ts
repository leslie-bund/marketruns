import { Hono } from "hono";
import { PlatformDeliveryPayableResolutionSchema } from "@market-runs/proto";
import { requireAdminOperator } from "../http/auth.js";
import { optionalFilter, parseListParams, readOptionalJson } from "../http/query.js";
import { payablesUnavailable } from "../http/responses.js";
import type { PaymentsRouteDeps } from "../http/types.js";
import { parsePlatformPayableStatus, platformPayableView } from "../platform-payables.js";

const PlatformPayableResolutionRequestSchema = PlatformDeliveryPayableResolutionSchema.pick({
  externalReference: true,
  evidenceRef: true,
  note: true,
}).strict();

export function payableRoutes({ options }: PaymentsRouteDeps): Hono {
  const app = new Hono();

  app.get("/payments/platform-delivery-payables", async (c) => {
    if (!options.payables) return payablesUnavailable();
    const url = new URL(c.req.url);
    const params = parseListParams(url);
    if (params instanceof Response) return params;
    const status = parsePlatformPayableStatus(optionalFilter(url, "status"));
    if (status instanceof Response) return status;
    const { items, total } = await options.payables.list({
      status,
      runId: optionalFilter(url, "runId"),
      runnerId: optionalFilter(url, "runnerId"),
      poolId: optionalFilter(url, "poolId"),
      settlementRecordId: optionalFilter(url, "settlementRecordId"),
    }, params);
    return Response.json({ items: items.map(platformPayableView), total, ...params });
  });

  app.post("/payments/platform-delivery-payables/:id/resolution", async (c) => {
    if (!options.payables) return payablesUnavailable();
    const operator = requireAdminOperator(c.req.raw);
    if (operator instanceof Response) return operator;
    const parsed = PlatformPayableResolutionRequestSchema.safeParse(await readOptionalJson(c.req.raw));
    if (!parsed.success) {
      return Response.json({
        error: "invalid-request",
        message: "Platform Delivery Payable resolution failed validation",
        issues: parsed.error.issues,
      }, { status: 400 });
    }
    const payableId = c.req.param("id") ?? "";
    const result = await options.payables.resolve(payableId, {
      ...parsed.data,
      resolvedBy: operator,
      resolvedAt: options.now?.() ?? new Date(),
    });
    if (result.outcome === "not-found") {
      return Response.json({ error: "not-found", message: `Platform Delivery Payable ${payableId} is unknown` }, { status: 404 });
    }
    if (result.outcome === "conflict") {
      return Response.json({
        error: "resolution-conflict",
        message: "a different resolution or external reference is already recorded",
        payable: platformPayableView(result.payable),
      }, { status: 409 });
    }
    if (result.outcome === "invalid-state") {
      return Response.json({
        error: "invalid-state",
        message: `Platform Delivery Payable is ${result.payable.status}`,
        payable: platformPayableView(result.payable),
      }, { status: 409 });
    }
    return Response.json({ outcome: result.outcome, payable: platformPayableView(result.payable) });
  });

  return app;
}
