import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/config/env.js";
import { secondMileOperatorRoutes, type SecondMileSealInput } from "../src/logistics/second-mile.js";
import type { OperatorScope } from "../src/logistics/repository.js";

const TOKEN = "second-mile-test-muster-token-with-32-characters";
const NOW = 1_800_000_000_000;
const scope: OperatorScope = {
  kind: "operator",
  participantId: "participant:operator",
  userId: "auth-user:operator",
  memberId: "member:operator",
  organizationId: "organization:one",
  pointId: "point:sortation",
  role: "owner",
};
const body = {
  evidence: [{ ref: "r2://archive/seal.jpg", capturedAt: NOW - 1000 }],
};
const measurementBody = {
  actualWeightKg: 12.5,
  actualVolumeCm3: 2400,
  evidence: [{ ref: "r2://archive/measurement.jpg", capturedAt: NOW - 1000 }],
};

function request(input: unknown = body, pointId = "point:sortation", headers: Record<string, string> = {}) {
  return new Request(`http://edge/operator/logistics/points/${pointId}/loads/load:one/seal`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
      "x-muster-user-id": scope.userId,
      "x-muster-organization-id": scope.organizationId,
      "x-muster-point-id": "point:sortation",
      ...headers,
    },
    body: JSON.stringify(input),
  });
}

function app() {
  const resolveScope = vi.fn(async () => scope);
  const sealLoad = vi.fn(async (
    _env: Env,
    actor: OperatorScope,
    pointId: string,
    loadId: string,
    _input: SecondMileSealInput,
    now: number,
  ) => ({
    loadId,
    pointId,
    status: "sealed",
    measuredBy: actor.participantId,
    actualWeightKg: 12.5,
    actualVolumeCm3: 2400,
    sealedAt: now,
    idempotent: false,
  }));
  const measureCart = vi.fn(async () => ({
    cartId: "cart:one", pointId: scope.pointId, actualWeightKg: 12.5, actualVolumeCm3: 2400,
    measuredBy: scope.participantId, measuredAt: NOW, evidenceRefs: ["r2://archive/measurement.jpg"],
    plannedLoadIds: ["load:one"], idempotent: false,
  }));
  const listCarts = vi.fn(async () => ({ carts: [] }));
  const edge = new Hono<{ Bindings: Env }>();
  edge.route("/operator/logistics", secondMileOperatorRoutes({ musterInternalToken: TOKEN, now: () => NOW, resolveScope, sealLoad, measureCart, listCarts }));
  return { edge, resolveScope, sealLoad, measureCart, listCarts };
}

describe("Second-Mile seal route", () => {
  it("mounts the canonical command and derives measuredBy from resolved operator scope", async () => {
    const { edge, resolveScope, sealLoad } = app();
    const response = await edge.fetch(request(), {} as Env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      loadId: "load:one",
      pointId: "point:sortation",
      status: "sealed",
      measuredBy: "participant:operator",
      sealedAt: NOW,
    });
    expect(resolveScope).toHaveBeenCalledWith({}, scope.userId, scope.organizationId, scope.pointId);
    expect(sealLoad).toHaveBeenCalledWith({}, scope, scope.pointId, "load:one", {
      ...body,
      discrepancies: [],
    }, NOW);
  });

  it("requires authenticated proxy credentials and matching path/header Point scope", async () => {
    const { edge, resolveScope, sealLoad } = app();
    const unauthenticated = await edge.fetch(request(body, "point:sortation", { authorization: "Bearer wrong" }), {} as Env);
    expect(unauthenticated.status).toBe(401);
    const wrongPoint = await edge.fetch(request(body, "point:other"), {} as Env);
    expect(wrongPoint.status).toBe(403);
    expect(await wrongPoint.json()).toMatchObject({ error: "proxy-scope-mismatch" });
    expect(resolveScope).not.toHaveBeenCalled();
    expect(sealLoad).not.toHaveBeenCalled();
  });

  it("rejects client-supplied measurer identity and stale-shape requests before scope resolution", async () => {
    const { edge, resolveScope, sealLoad } = app();
    const forged = await edge.fetch(request({ ...body, measuredBy: "participant:forged" }), {} as Env);
    expect(forged.status).toBe(400);
    const invalid = await edge.fetch(request({ ...body, evidence: [] }), {} as Env);
    expect(invalid.status).toBe(400);
    expect(resolveScope).not.toHaveBeenCalled();
    expect(sealLoad).not.toHaveBeenCalled();
  });
});

describe("Second-Mile Cart measurement routes", () => {
  it("lists received Carts awaiting measurement or Pallet assignment", async () => {
    const { edge, listCarts } = app();
    const response = await edge.fetch(new Request("http://edge/operator/logistics/points/point:sortation/second-mile-carts", {
      headers: {
        authorization: `Bearer ${TOKEN}`, "x-muster-user-id": scope.userId,
        "x-muster-organization-id": scope.organizationId, "x-muster-point-id": scope.pointId,
      },
    }), {} as Env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ carts: [] });
    expect(listCarts).toHaveBeenCalledWith({}, scope, scope.pointId);
  });

  it("validates fresh per-Cart measurements and derives operator identity", async () => {
    const { edge, measureCart } = app();
    const measurementRequest = (input: unknown) => new Request("http://edge/operator/logistics/points/point:sortation/carts/cart:one/measurement", {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "x-muster-user-id": scope.userId,
        "x-muster-organization-id": scope.organizationId, "x-muster-point-id": scope.pointId,
      },
      body: JSON.stringify(input),
    });
    const response = await edge.fetch(measurementRequest(measurementBody), {} as Env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ cartId: "cart:one", plannedLoadIds: ["load:one"], idempotent: false });
    expect(measureCart).toHaveBeenCalledWith({}, scope, scope.pointId, "cart:one", measurementBody, NOW);
    expect((await edge.fetch(measurementRequest({ ...measurementBody, measuredBy: "participant:forged" }), {} as Env)).status).toBe(400);
    expect((await edge.fetch(measurementRequest({ ...measurementBody, actualWeightKg: 0 }), {} as Env)).status).toBe(400);
  });
});
