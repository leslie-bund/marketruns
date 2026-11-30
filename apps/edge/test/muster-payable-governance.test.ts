import { SELF } from "cloudflare:test";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { musterEvidenceDeleteAfter, type PlatformDeliveryPayable } from "@market-runs/proto";
import type { Env } from "../src/config/env.js";
import { createApp } from "../src/app/app.js";
import { requestId } from "../src/app/middleware/request-id.js";
import { payableProxyRoutes } from "../src/app/routes/payable-proxy.js";
import { musterAdminRoutes } from "../src/app/routes/muster-admin.js";
import { coreRegistry } from "../src/registry/index.js";
import { MemoryCoreRegistry } from "../src/registry/memory.js";
import { issueMusterChallenge } from "../src/do/run/delivery-security.js";
import { bindings, readJson, runStub } from "./helpers.js";

async function issuedCollectionChallenge(runId: string): Promise<{ challengeId: string; challenge: string }> {
  const response = await runStub(runId).fetch(new Request(
    `http://do/muster/collection/challenge?operatorId=point-operator&runId=${encodeURIComponent(runId)}`,
  ));
  expect(response.status).toBe(200);
  return (await readJson(response)) as unknown as { challengeId: string; challenge: string };
}

async function postJson(path: string, body: unknown): Promise<Response> {
  return SELF.fetch(new Request(`http://edge${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
}

afterEach(() => vi.restoreAllMocks());

describe("Muster Point governance and privately bound evidence", () => {
  it("scopes point administration, calibrated measurement, and archived participant evidence reads", async () => {
    const suffix = crypto.randomUUID();
    const marketId = `Muster ${suffix}`;
    const registry = coreRegistry(bindings);
    await registry.upsertMarket({
      id: marketId,
      name: marketId,
      opensAt: "08:00",
      closesAt: "18:00",
      geofence: { center: { latitude: 6.4541, longitude: 3.3947 }, radiusMeters: 750 },
    });
    const pointInput = {
      marketId,
      name: `Point ${suffix}`,
      location: { latitude: 6.4541, longitude: 3.3947 },
      partnerName: "Partner",
      partnerContactName: "Point Contact",
      partnerContactPhone: "+2348000000000",
      collectionInstructions: "Verify the challenge",
    };
    const outside = await postJson("/ops/api/admin/muster/points", { ...pointInput, location: { latitude: 7, longitude: 4 } });
    expect(outside.status).toBe(400);
    const created = await postJson("/ops/api/admin/muster/points", pointInput);
    expect(created.status).toBe(201);
    const point = (await readJson(created)).point as { id: string };
    const scoped = await SELF.fetch(new Request(`http://edge/ops/api/admin/muster/points/${encodeURIComponent(point.id)}/staff/local-ops`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: "{}",
    }));
    expect(scoped.status).toBe(200);
    const policy = await SELF.fetch(new Request(`http://edge/ops/api/admin/muster/markets/${encodeURIComponent(marketId)}/policy`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ defaultChargePolicy: "platform", gigRunnersEligible: true }),
    }));
    expect(policy.status).toBe(200);
    expect((await readJson(policy)).policy).toMatchObject({ defaultChargePolicy: "platform", gigRunnersEligible: true, updatedBy: "local-ops" });

    const runId = `run:muster:${suffix}`;
    const receiptAt = Date.now() - 1_000;
    await registry.saveMusterPointReceipt({
      runId,
      cartId: `cart:${suffix}`,
      pointId: point.id,
      challengeId: `challenge:receipt:${suffix}`,
      photoCaptureRef: `r2://archive/evidence/runs/${runId}/muster/receipt/challenge:receipt:${suffix}/receipt.jpg`,
      receivedByOperatorId: "local-ops",
      receivedAt: receiptAt,
    });
    const measurementId = `measurement:${suffix}`;
    const uploaded = await SELF.fetch(new Request("http://edge/captures/muster", {
      method: "POST",
      headers: {
        "content-type": "image/jpeg",
        "x-run-id": runId,
        "x-muster-point-id": point.id,
        "x-muster-event-id": measurementId,
        "x-muster-evidence-kind": "scale-display",
      },
      body: new Uint8Array([1, 2, 3, 4]),
    }));
    expect(uploaded.status).toBe(200);
    const capture = await readJson(uploaded);
    const scaleResponse = await postJson(`/ops/api/admin/muster/points/${encodeURIComponent(point.id)}/scales`, {
      assetTag: `SCALE-${suffix}`,
      evidenceRefs: [`evidence:calibration:${suffix}`],
      validUntil: Date.now() + 100_000,
    });
    expect(scaleResponse.status).toBe(201);
    const scale = (await readJson(scaleResponse)).scale as { id: string };

    const wrongRun = await postJson(`/ops/api/admin/muster/runs/${encodeURIComponent(runId)}/measurements`, {
      measurementId,
      packages: [{ packageId: "package:1", actualWeightKg: 1.25 }],
      totalActualWeightKg: 1.25,
      scaleId: scale.id,
      scaleDisplayCaptureRefs: [`r2://archive/evidence/runs/run:other/muster/scale-display/${measurementId}/wrong.jpg`],
    });
    expect(wrongRun.status).toBe(400);
    const measurementInput = {
      measurementId,
      packages: [{ packageId: "package:1", actualWeightKg: 1.25 }],
      totalActualWeightKg: 1.25,
      scaleId: scale.id,
      scaleDisplayCaptureRefs: [capture.ref],
    };
    const measurementPath = `/ops/api/admin/muster/runs/${encodeURIComponent(runId)}/measurements`;
    vi.spyOn(MemoryCoreRegistry.prototype, "saveMusterEvidence").mockResolvedValueOnce();
    const measured = await postJson(measurementPath, measurementInput);
    expect(measured.status).toBe(200);
    expect((await readJson(measured)).measurementPending).toBe(false);
    const exactRetry = await postJson(measurementPath, measurementInput);
    expect(exactRetry.status).toBe(200);
    expect((await readJson(exactRetry)).measurementPending).toBe(false);
    const rewritten = await postJson(measurementPath, { ...measurementInput, notes: "Attempted replacement" });
    expect(rewritten.status).toBe(409);
    const evidence = await registry.listMusterEvidence(runId);
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({ captureRef: capture.ref, kind: "scale-display", receiptAt, deleteAfter: musterEvidenceDeleteAfter(receiptAt) });

    const opsRead = await SELF.fetch(new Request(`http://edge${String(capture.url).replace("/captures/", "/ops/api/captures/")}`));
    expect(opsRead.status).toBe(200);
    expect(opsRead.headers.get("cache-control")).toBe("private, no-store");

    const archiveService = {
      fetch: async () => Response.json({
        carts: [],
        sales: [],
        runs: [{
          kind: "archived",
          runId,
          cartId: `cart:${suffix}`,
          market: marketId,
          buyerId: `buyer:${suffix}`,
          runnerId: `runner:${suffix}`,
          status: "closed",
          floorRateKobo: 100_000,
          startedAt: receiptAt - 10_000,
          finalDeliveryAt: receiptAt,
          closedAt: receiptAt + 10_000,
        }],
      }),
    } as Fetcher;
    const env = new Proxy(bindings, {
      get: (target, property, receiver) => {
        if (property === "ARCHIVE_SERVICE") return archiveService;
        if (property === "OPS_ARCHIVE_URL") return "https://archive.example.test";
        if (property === "ARCHIVE_INTERNAL_TOKEN") return "test-archive-token";
        return Reflect.get(target, property, receiver);
      },
    }) as Env;
    const buyerRead = await createApp().fetch(new Request(`http://edge${capture.url}`, {
      headers: { "x-participant-id": `buyer:${suffix}`, "x-participant-role": "buyer" },
    }), env);
    expect(buyerRead.status).toBe(200);
    expect(new Uint8Array(await buyerRead.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));

    for (const status of ["held", "deleting", "deleted"] as const) {
      await registry.saveMusterEvidence({
        ...evidence[0]!,
        status,
        ...(status === "held" ? { holdReason: "Ops review", heldBy: "local-ops", heldAt: Date.now() } : {}),
        ...(status === "deleted" ? { deletedAt: Date.now() } : {}),
      });
      const lifecycleRetry = await postJson(measurementPath, measurementInput);
      expect(lifecycleRetry.status).toBe(200);
      expect((await registry.listMusterEvidence(runId))[0]).toMatchObject({
        status,
        ...(status === "held" ? { holdReason: "Ops review", heldBy: "local-ops" } : {}),
        ...(status === "deleted" ? { deletedAt: expect.any(Number) } : {}),
      });
    }
  });
});

describe("post-close global-admin Muster Collection exception", () => {
  it("requires admin auth, durable context, the real challenge and fresh bound evidence, with exact replay", async () => {
    const suffix = crypto.randomUUID();
    const registry = coreRegistry(bindings);
    const marketId = `Retired Muster ${suffix}`;
    const pointId = `muster-point:retired:${suffix}`;
    const runId = `run:retired:${suffix}`;
    const buyerId = `buyer:retired:${suffix}`;
    const adminId = "local-ops";
    const receivedAt = Date.now() - 10_000;
    await registry.upsertMarket({
      id: marketId, name: marketId, opensAt: "08:00", closesAt: "18:00",
      geofence: { center: { latitude: 6.4541, longitude: 3.3947 }, radiusMeters: 750 },
    });
    await registry.saveMusterPoint({
      id: pointId, marketId, name: "Retired Point", location: { latitude: 6.4541, longitude: 3.3947 },
      partnerName: "Partner", partnerContactName: "Contact", partnerContactPhone: "+2348000000000",
      collectionInstructions: "Verify the buyer", active: true, createdAt: receivedAt - 20_000, updatedAt: receivedAt - 20_000,
    });
    await registry.saveMusterPointStaffScope({
      id: `muster-staff:retired:${suffix}`, pointId, operatorId: "point-operator", active: true,
      scopedBy: adminId, createdAt: receivedAt - 20_000,
    });
    await registry.saveMusterPointReceipt({
      runId, cartId: `cart:retired:${suffix}`, pointId, challengeId: `receipt:retired:${suffix}`,
      photoCaptureRef: `r2://archive/evidence/runs/${runId}/muster/receipt/receipt:retired:${suffix}/receipt.jpg`,
      receivedByOperatorId: "point-operator", receivedAt,
    });
    await registry.appendGovernanceAudit({
      id: `muster-run-receipt:${runId}`, actorId: "point-operator", entityType: "muster-point", entityId: pointId,
      action: "muster-run-receipt", evidenceRefs: [], metadata: { runId, buyerId }, occurredAt: receivedAt,
    });
    const expected = await issuedCollectionChallenge(runId);
    const captureKey = `evidence/runs/${runId}/muster/collection/${expected.challengeId}/collection.jpg`;
    await bindings.ARCHIVE_BUCKET.put(captureKey, new Uint8Array([1, 2, 3, 4]), {
      httpMetadata: { contentType: "image/jpeg" },
      customMetadata: {
        mediaPurpose: "run-evidence", mediaKind: "image", runId, musterPointId: pointId,
        musterEvidenceKind: "collection", musterEventId: expected.challengeId, capturedByOperatorId: adminId,
      },
    });
    const captureRef = `r2://archive/${captureKey}`;
    const input = {
      event: "collection", pointId, challengeId: expected.challengeId, challenge: expected.challenge,
      photoCaptureRef: captureRef, reason: "Buyer arrived after the Run retired", collectedByParticipantId: buyerId,
    };
    const path = `/ops/api/admin/muster/runs/${encodeURIComponent(runId)}/custody-exception`;

    const operatorApp = new Hono<{ Bindings: Env }>();
    operatorApp.use("*", requestId());
    operatorApp.use("*", async (c, next) => {
      c.set("opsIdentity", { id: adminId, email: "operator@example.test", name: "Operator", role: "operator", mustChangePassword: false });
      await next();
    });
    operatorApp.route("/ops/api", musterAdminRoutes());
    const forbidden = await operatorApp.fetch(new Request(`http://edge${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
    }), bindings);
    expect(forbidden.status).toBe(403);
    expect(await registry.buyerCollection(runId)).toBeNull();

    const invalidChallenge = await postJson(path, { ...input, challenge: "invalid-challenge" });
    expect(invalidChallenge.status).toBe(409);
    expect(await registry.buyerCollection(runId)).toBeNull();

    const wrongAdminKey = `evidence/runs/${runId}/muster/collection/${expected.challengeId}/wrong-admin.jpg`;
    await bindings.ARCHIVE_BUCKET.put(wrongAdminKey, new Uint8Array([1]), {
      httpMetadata: { contentType: "image/jpeg" },
      customMetadata: {
        mediaPurpose: "run-evidence", mediaKind: "image", runId, musterPointId: pointId,
        musterEvidenceKind: "collection", musterEventId: expected.challengeId, capturedByOperatorId: "another-admin",
      },
    });
    const wrongAdmin = await postJson(path, { ...input, photoCaptureRef: `r2://archive/${wrongAdminKey}` });
    expect(wrongAdmin.status).toBe(403);
    expect(await registry.buyerCollection(runId)).toBeNull();

    const uploaded = await bindings.ARCHIVE_BUCKET.head(captureKey);
    expect(uploaded).not.toBeNull();
    const staleNow = vi.spyOn(Date, "now").mockReturnValue(uploaded!.uploaded.getTime() + 5 * 60 * 1000 + 1);
    const stale = await postJson(path, input);
    expect(stale.status).toBe(409);
    expect((await readJson(stale)).error).toBe("fresh-photo-required");
    expect(await registry.buyerCollection(runId)).toBeNull();
    expect(await registry.listMusterEvidence(runId)).toHaveLength(0);
    staleNow.mockRestore();

    const collected = await postJson(path, input);
    expect(collected.status).toBe(200);
    const first = (await readJson(collected)).collection as { collectedAt: number };
    expect(first).toMatchObject({ runId, pointId, challengeId: expected.challengeId, collectedByParticipantId: buyerId, confirmedByOperatorId: adminId });
    const replayed = await postJson(path, input);
    expect(replayed.status).toBe(200);
    expect((await readJson(replayed)).collection).toEqual(first);
    expect((await registry.listMusterEvidence(runId)).filter((entry) => entry.kind === "collection")).toHaveLength(1);
    const exceptionAudits = (await registry.listGovernanceAudit("muster-point", pointId)).filter((entry) => entry.action === "muster-custody-exception");
    expect(exceptionAudits).toHaveLength(1);
    expect(exceptionAudits[0]).toMatchObject({ actorId: adminId, occurredAt: first.collectedAt, metadata: { runId, event: "collection", reason: input.reason } });

    const rewritten = await postJson(path, { ...input, reason: "Rewrite the audited reason" });
    expect(rewritten.status).toBe(409);
    expect((await registry.listGovernanceAudit("muster-point", pointId)).filter((entry) => entry.action === "muster-custody-exception")).toHaveLength(1);
  });

  it("expires post-close challenges, requires rotation, and replays a fresh retry without duplicates", async () => {
    const suffix = crypto.randomUUID();
    const registry = coreRegistry(bindings);
    const pointId = `muster-point:expired:${suffix}`;
    const runId = `run:expired:${suffix}`;
    const buyerId = `buyer:expired:${suffix}`;
    const receivedAt = Date.now() - 2 * 60 * 60 * 1000;
    await registry.saveMusterPoint({
      id: pointId, marketId: "Balogun", name: "Expired Point", location: { latitude: 6.4541, longitude: 3.3947 },
      partnerName: "Partner", partnerContactName: "Contact", partnerContactPhone: "+2348000000000",
      collectionInstructions: "Verify the buyer", active: true, createdAt: receivedAt, updatedAt: receivedAt,
    });
    await registry.saveMusterPointStaffScope({
      id: `muster-staff:expired:${suffix}`, pointId, operatorId: "point-operator", active: true,
      scopedBy: "local-ops", createdAt: receivedAt,
    });
    await registry.saveMusterPointReceipt({
      runId, cartId: `cart:expired:${suffix}`, pointId, challengeId: `receipt:expired:${suffix}`,
      photoCaptureRef: `r2://archive/evidence/runs/${runId}/muster/receipt/receipt:expired:${suffix}/receipt.jpg`,
      receivedByOperatorId: "point-operator", receivedAt,
    });
    await registry.appendGovernanceAudit({
      id: `muster-run-receipt:${runId}`, actorId: "point-operator", entityType: "muster-point", entityId: pointId,
      action: "muster-run-receipt", evidenceRefs: [], metadata: { runId, buyerId }, occurredAt: receivedAt,
    });
    const expiredAt = Date.now() - 60 * 60 * 1000 - 1;
    const expired = await issueMusterChallenge(
      bindings, runId, "collection", expiredAt, `collection:${expiredAt}:${suffix}`,
    );
    await registry.appendGovernanceAudit({
      id: `muster-collection-challenge:${runId}:${expired.challengeId}`,
      actorId: "point-operator", entityType: "muster-point", entityId: pointId,
      action: "muster-collection-challenge-issued", evidenceRefs: [],
      metadata: { runId, issuedAt: expiredAt, challengeId: expired.challengeId, challengeHash: expired.challengeHash },
      occurredAt: expiredAt,
    });
    const captureKey = `evidence/runs/${runId}/muster/collection/${expired.challengeId}/collection.jpg`;
    await bindings.ARCHIVE_BUCKET.put(captureKey, new Uint8Array([1, 2, 3, 4]), {
      httpMetadata: { contentType: "image/jpeg" },
      customMetadata: {
        mediaPurpose: "run-evidence", mediaKind: "image", runId, musterPointId: pointId,
        musterEvidenceKind: "collection", musterEventId: expired.challengeId, capturedByOperatorId: "local-ops",
      },
    });
    const input = {
      event: "collection", pointId, challengeId: expired.challengeId, challenge: expired.challenge,
      photoCaptureRef: `r2://archive/${captureKey}`, reason: "Expired challenge must rotate", collectedByParticipantId: buyerId,
    };
    const path = `/ops/api/admin/muster/runs/${encodeURIComponent(runId)}/custody-exception`;
    const expiredResponse = await postJson(path, input);
    expect(expiredResponse.status).toBe(409);
    expect((await readJson(expiredResponse)).error).toBe("challenge-expired");

    const rotated = await issuedCollectionChallenge(runId);
    expect(rotated.challengeId).not.toBe(expired.challengeId);
    expect(rotated.challenge).not.toBe(expired.challenge);
    const oldAfterRotation = await postJson(path, input);
    expect(oldAfterRotation.status).toBe(409);
    expect((await readJson(oldAfterRotation)).error).toBe("invalid-challenge");
    expect(await registry.buyerCollection(runId)).toBeNull();
    expect(await registry.listMusterEvidence(runId)).toHaveLength(0);
    expect((await registry.listGovernanceAudit("muster-point", pointId))
      .filter((entry) => entry.action === "muster-custody-exception")).toHaveLength(0);

    const freshCaptureKey = `evidence/runs/${runId}/muster/collection/${rotated.challengeId}/collection.jpg`;
    await bindings.ARCHIVE_BUCKET.put(freshCaptureKey, new Uint8Array([1, 2, 3, 4]), {
      httpMetadata: { contentType: "image/jpeg" },
      customMetadata: {
        mediaPurpose: "run-evidence", mediaKind: "image", runId, musterPointId: pointId,
        musterEvidenceKind: "collection", musterEventId: rotated.challengeId, capturedByOperatorId: "local-ops",
      },
    });
    const freshInput = {
      ...input, challengeId: rotated.challengeId, challenge: rotated.challenge,
      photoCaptureRef: `r2://archive/${freshCaptureKey}`,
    };
    const collected = await postJson(path, freshInput);
    expect(collected.status).toBe(200);
    const first = (await readJson(collected)).collection;
    expect(first).toMatchObject({ runId, pointId, challengeId: rotated.challengeId, photoCaptureRef: freshInput.photoCaptureRef });
    const replayed = await postJson(path, freshInput);
    expect(replayed.status).toBe(200);
    expect((await readJson(replayed)).collection).toEqual(first);
    expect(await registry.buyerCollection(runId)).toEqual(first);
    expect(await registry.listMusterEvidence(runId)).toHaveLength(1);
    expect((await registry.listGovernanceAudit("muster-point", pointId))
      .filter((entry) => entry.action === "muster-custody-exception")).toHaveLength(1);
  });

  it("refuses evidence captured before the durable receipt even when its bindings and challenge match", async () => {
    const suffix = crypto.randomUUID();
    const registry = coreRegistry(bindings);
    const pointId = `muster-point:fresh:${suffix}`;
    const runId = `run:fresh:${suffix}`;
    const receivedAt = Date.now() + 60_000;
    await registry.saveMusterPoint({
      id: pointId, marketId: "Balogun", name: "Fresh Point", location: { latitude: 6.4541, longitude: 3.3947 },
      partnerName: "Partner", partnerContactName: "Contact", partnerContactPhone: "+2348000000000",
      collectionInstructions: "Verify the buyer", active: true, createdAt: Date.now(), updatedAt: Date.now(),
    });
    await registry.saveMusterPointStaffScope({
      id: `muster-staff:fresh:${suffix}`, pointId, operatorId: "point-operator", active: true, scopedBy: "local-ops", createdAt: Date.now(),
    });
    await registry.saveMusterPointReceipt({
      runId, cartId: `cart:fresh:${suffix}`, pointId, challengeId: `receipt:fresh:${suffix}`,
      photoCaptureRef: `r2://archive/evidence/runs/${runId}/muster/receipt/receipt:fresh:${suffix}/receipt.jpg`,
      receivedByOperatorId: "point-operator", receivedAt,
    });
    await registry.appendGovernanceAudit({
      id: `muster-run-receipt:${runId}`, actorId: "point-operator", entityType: "muster-point", entityId: pointId,
      action: "muster-run-receipt", evidenceRefs: [], metadata: { runId, buyerId: "buyer:fresh" }, occurredAt: receivedAt,
    });
    const expected = await issuedCollectionChallenge(runId);
    const captureKey = `evidence/runs/${runId}/muster/collection/${expected.challengeId}/collection.jpg`;
    await bindings.ARCHIVE_BUCKET.put(captureKey, new Uint8Array([1, 2, 3, 4]), {
      httpMetadata: { contentType: "image/jpeg" },
      customMetadata: {
        mediaPurpose: "run-evidence", mediaKind: "image", runId, musterPointId: pointId,
        musterEvidenceKind: "collection", musterEventId: expected.challengeId, capturedByOperatorId: "local-ops",
      },
    });
    const captureRef = `r2://archive/${captureKey}`;
    const response = await postJson(`/ops/api/admin/muster/runs/${encodeURIComponent(runId)}/custody-exception`, {
      event: "collection", pointId, challengeId: expected.challengeId, challenge: expected.challenge,
      photoCaptureRef: captureRef, reason: "Stale evidence must not pass", collectedByParticipantId: "buyer:fresh",
    });
    expect(response.status).toBe(409);
    expect(await registry.buyerCollection(runId)).toBeNull();
  });
});

describe("Platform Delivery Payable admin proxy", () => {
  it("accepts no amount, recipient, or Settlement edits and resolves only with write-once evidence", async () => {
    const suffix = crypto.randomUUID();
    const registry = coreRegistry(bindings);
    const payable: PlatformDeliveryPayable = {
      id: `payable:${suffix}`,
      settlementRecordId: `settlement:${suffix}`,
      runId: `run:${suffix}`,
      runnerId: `runner:${suffix}`,
      runnerKind: "internal",
      poolId: `pool:${suffix}`,
      recipient: {
        kind: "pool",
        runnerKind: "internal",
        runnerId: `runner:${suffix}`,
        poolId: `pool:${suffix}`,
        poolSettlementAccount: {
          id: `account:${suffix}`,
          poolId: `pool:${suffix}`,
          bankCode: "001",
          accountNumber: "0123456789",
          accountName: "Pool Account",
          resolvedAt: Date.now(),
          createdBy: "ops:test",
          createdAt: Date.now(),
        },
      },
      amountKobo: 90_000,
      status: "unpaid",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await registry.savePlatformDeliveryPayable(payable);
    const listed = await SELF.fetch(new Request("http://edge/ops/api/admin/platform-delivery-payables"));
    const detail = await SELF.fetch(new Request(`http://edge/ops/api/admin/platform-delivery-payables/${encodeURIComponent(payable.id)}`));
    expect(listed.status).toBe(200);
    expect(detail.status).toBe(200);
    expect(JSON.stringify(await readJson(listed))).not.toContain("0123456789");
    const maskedDetail = await readJson(detail);
    expect(maskedDetail.payable).toMatchObject({ recipient: { poolSettlementAccount: { accountNumber: "******6789" } } });
    expect(JSON.stringify(maskedDetail)).not.toContain("0123456789");
    const path = `/ops/api/admin/platform-delivery-payables/${encodeURIComponent(payable.id)}/resolution`;
    const resolution = {
      externalReference: `external:${suffix}`,
      evidenceRef: `evidence:payment:${suffix}`,
      note: "Reviewed external transfer receipt",
    };
    const edited = await postJson(path, { ...resolution, amountKobo: 1, recipient: null, settlementRecordId: "settlement:other" });
    expect(edited.status).toBe(400);
    expect((await registry.platformDeliveryPayable(payable.id))?.status).toBe("unpaid");

    const operatorApp = new Hono<{ Bindings: Env }>();
    operatorApp.use("*", requestId());
    operatorApp.use("*", async (c, next) => {
      c.set("opsIdentity", { id: "ops:operator", email: "operator@example.test", name: "Operator", role: "operator", mustChangePassword: false });
      await next();
    });
    operatorApp.route("/ops/api", payableProxyRoutes());
    const forbidden = await operatorApp.fetch(new Request(`http://edge${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(resolution),
    }), bindings);
    expect(forbidden.status).toBe(403);

    const resolved = await postJson(path, resolution);
    expect(resolved.status).toBe(200);
    const body = await readJson(resolved);
    expect(body.payable).toMatchObject({ id: payable.id, amountKobo: payable.amountKobo, status: "resolved", settlementRecordId: payable.settlementRecordId });
    expect(body.payable.resolution).toMatchObject({ ...resolution, resolvedBy: "local-ops" });
    expect(body.payable.recipient.poolSettlementAccount.accountNumber).toBe("******6789");
    expect(JSON.stringify(body)).not.toContain("0123456789");
    const rewritten = await postJson(path, { ...resolution, evidenceRef: "evidence:replacement" });
    expect(rewritten.status).toBe(409);
    expect((await registry.platformDeliveryPayable(payable.id))?.resolution?.evidenceRef).toBe(resolution.evidenceRef);
  });
});


describe("deployed payable service binding", () => {
  it("forwards only evidence fields and injects the authenticated admin identity", async () => {
    const suffix = crypto.randomUUID();
    const now = Date.now();
    let seenBody: unknown;
    let seenHeaders = new Headers();
    const payable = {
      id: `payable:service:${suffix}`,
      settlementRecordId: `settlement:${suffix}`,
      runId: `run:${suffix}`,
      runnerId: `runner:${suffix}`,
      runnerKind: "gig",
      recipient: {
        kind: "participant",
        runnerKind: "gig",
        runnerId: `runner:${suffix}`,
        payoutAccount: { bankCode: "001", accountNumber: "0123456789", accountName: "Runner", verifiedAt: now },
      },
      amountKobo: 90_000,
      status: "resolved",
      createdAt: now,
      updatedAt: now,
      resolution: {
        payableId: `payable:service:${suffix}`,
        externalReference: `external:${suffix}`,
        evidenceRef: `evidence:${suffix}`,
        note: "Reviewed externally",
        resolvedBy: "ops:admin-service",
        resolvedAt: now,
      },
    };
    const service = {
      fetch: async (_url: URL | string, init?: RequestInit) => {
        seenHeaders = new Headers(init?.headers);
        seenBody = JSON.parse(String(init?.body));
        return Response.json({ outcome: "applied", payable });
      },
    } as Fetcher;
    const app = new Hono<{ Bindings: Env }>();
    app.use("*", requestId());
    app.use("*", async (c, next) => {
      c.set("opsIdentity", { id: "ops:admin-service", email: "admin@example.test", name: "Admin", role: "admin", mustChangePassword: false });
      await next();
    });
    app.route("/ops/api", payableProxyRoutes());
    const env = new Proxy(bindings, {
      get: (target, property, receiver) => {
        if (property === "PAYMENTS_SERVICE") return service;
        if (property === "PAYMENTS_INTERNAL_TOKEN") return "service-secret";
        return Reflect.get(target, property, receiver);
      },
    }) as Env;
    const response = await app.fetch(new Request(`http://edge/ops/api/admin/platform-delivery-payables/${encodeURIComponent(payable.id)}/resolution`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ externalReference: `external:${suffix}`, evidenceRef: `evidence:${suffix}`, note: "Reviewed externally" }),
    }), env);
    expect(response.status).toBe(200);
    expect(seenBody).toEqual({ externalReference: `external:${suffix}`, evidenceRef: `evidence:${suffix}`, note: "Reviewed externally" });
    expect(seenHeaders.get("x-ops-role")).toBe("admin");
    expect(seenHeaders.get("x-ops-operator-id")).toBe("ops:admin-service");
    expect(seenHeaders.get("x-payments-internal")).toBe("service-secret");
    const projected = (await readJson(response)).payable as Record<string, any>;
    expect(projected.recipient.payoutAccount.accountNumber).toBe("******6789");
    expect(JSON.stringify(projected)).not.toContain("0123456789");
    expect(projected).toMatchObject({ id: payable.id, status: "resolved", resolution: payable.resolution });
  });
});
