import { describe, expect, it } from "vitest";
import { PlatformDeliveryPayableViewSchema, type PlatformDeliveryPayableView } from "@market-runs/proto";
import { createPaymentsApp } from "../src/index.js";
import type { PaymentDispatcher } from "../src/dispatcher.js";
import {
  samePlatformPayableResolution,
  type PlatformPayableListFilter,
  type PlatformPayableResolutionCommand,
  type PlatformPayableResolutionResult,
  type PlatformPayableRow,
  type PlatformPayableStore,
} from "../src/platform-payables.js";
import { InMemoryDispatchStore } from "./helpers.js";

const now = new Date("2027-02-01T12:00:00.000Z");

function payableRow(overrides: Partial<PlatformPayableRow> = {}): PlatformPayableRow {
  return {
    id: "payable-1",
    settlementRecordId: "run-1:settlement",
    runId: "run-1",
    runnerId: "runner-1",
    runnerKind: "internal",
    poolId: "pool-1",
    recipientSnapshot: {
      kind: "pool",
      runnerKind: "internal",
      runnerId: "runner-1",
      poolId: "pool-1",
      poolSettlementAccount: {
        id: "account-1",
        poolId: "pool-1",
        bankCode: "044",
        accountNumber: "0690000032",
        accountName: "Pool One",
        resolvedAt: now.getTime() - 20_000,
        createdBy: "ops-1",
        createdAt: now.getTime() - 10_000,
      },
    },
    amountKobo: 1_700,
    status: "unpaid",
    createdAt: now,
    updatedAt: now,
    resolution: null,
    ...overrides,
  };
}

class InMemoryPlatformPayableStore implements PlatformPayableStore {
  readonly rows = new Map<string, PlatformPayableRow>();

  constructor(rows: PlatformPayableRow[] = [payableRow()]) {
    for (const row of rows) this.rows.set(row.id, structuredClone(row));
  }

  async byId(id: string): Promise<PlatformPayableRow | null> {
    const row = this.rows.get(id);
    return row ? structuredClone(row) : null;
  }

  async list(filter: PlatformPayableListFilter) {
    const items = [...this.rows.values()].filter((row) =>
      (!filter.status || row.status === filter.status)
      && (!filter.runId || row.runId === filter.runId)
      && (!filter.runnerId || row.runnerId === filter.runnerId)
      && (!filter.poolId || row.poolId === filter.poolId)
      && (!filter.settlementRecordId || row.settlementRecordId === filter.settlementRecordId));
    return { items: items.map((row) => structuredClone(row)), total: items.length };
  }

  async resolve(id: string, command: PlatformPayableResolutionCommand): Promise<PlatformPayableResolutionResult> {
    const row = this.rows.get(id);
    if (!row) return { outcome: "not-found", payable: null };
    const expected = { payableId: id, ...command, resolvedAt: command.resolvedAt.getTime() };
    if (row.resolution) {
      return samePlatformPayableResolution(row.resolution, expected)
        ? { outcome: "replayed", payable: structuredClone(row) }
        : { outcome: "conflict", payable: structuredClone(row) };
    }
    for (const other of this.rows.values()) {
      if (other.id !== id && other.resolution?.externalReference === command.externalReference) {
        return { outcome: "conflict", payable: structuredClone(row) };
      }
    }
    if (row.status !== "unpaid") return { outcome: "invalid-state", payable: structuredClone(row) };
    row.resolution = { ...command, payableId: id };
    row.status = "resolved";
    row.updatedAt = command.resolvedAt;
    return { outcome: "applied", payable: structuredClone(row) };
  }
}

const noProviderCalls: PaymentDispatcher = {
  async dispatchTransfer(): Promise<never> {
    throw new Error("manual payable resolution must not call a provider");
  },
};

function appWith(payables: InMemoryPlatformPayableStore, timestamps: Date[] = [now]) {
  return createPaymentsApp(new InMemoryDispatchStore(), noProviderCalls, {
    payables,
    participantAuth: { internalToken: "internal-test-token" },
    now: () => timestamps.shift() ?? new Date(now.getTime() + 60_000),
  });
}

const auth = {
  "x-payments-internal": "internal-test-token",
  "x-ops-role": "admin",
  "x-ops-operator-id": "ops-admin-1",
};
const resolution = {
  externalReference: "bank-receipt-001",
  evidenceRef: "r2://archive/evidence/manual/payable-1.pdf",
  note: "Reviewed against the pool bank statement",
};

function resolveRequest(id = "payable-1", body: unknown = resolution, headers: Record<string, string> = auth) {
  return new Request(`http://payments/payments/platform-delivery-payables/${encodeURIComponent(id)}/resolution`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Platform Delivery Payable admin resolution", () => {
  it("requires service authentication, admin role, and an authenticated operator", async () => {
    const payables = new InMemoryPlatformPayableStore();
    const app = appWith(payables);
    const missingService = await app.fetch(resolveRequest("payable-1", resolution, { ...auth, "x-payments-internal": "wrong" }));
    const operatorRole = await app.fetch(resolveRequest("payable-1", resolution, { ...auth, "x-ops-role": "operator" }));
    const missingOperator = await app.fetch(resolveRequest("payable-1", resolution, Object.fromEntries(Object.entries(auth).filter(([key]) => key !== "x-ops-operator-id"))));

    expect(missingService.status).toBe(401);
    expect(operatorRole.status).toBe(403);
    expect(missingOperator.status).toBe(401);
    expect(payables.rows.get("payable-1")?.status).toBe("unpaid");
  });

  it("writes evidence once, replays identical decisions despite a new worker timestamp, and rejects conflicts", async () => {
    const payables = new InMemoryPlatformPayableStore();
    const app = appWith(payables, [now]);

    const applied = await app.fetch(resolveRequest());
    expect(applied.status).toBe(200);
    const appliedBody = await applied.json() as { outcome: string; payable: unknown };
    expect(appliedBody.outcome).toBe("applied");
    const view = PlatformDeliveryPayableViewSchema.parse(appliedBody.payable);
    expect(view.status).toBe("resolved");
    expect(view.resolution).toEqual({
      payableId: "payable-1",
      ...resolution,
      resolvedBy: "ops-admin-1",
      resolvedAt: now.getTime(),
    });

    const replayed = await app.fetch(resolveRequest());
    expect(replayed.status).toBe(200);
    expect(await replayed.json()).toEqual({ outcome: "replayed", payable: view });

    const conflict = await app.fetch(resolveRequest("payable-1", { ...resolution, note: "different evidence review" }));
    expect(conflict.status).toBe(409);
    expect(payables.rows.get("payable-1")?.resolution?.note).toBe(resolution.note);
  });

  it.each(["amountKobo", "recipient", "runId", "settlementRecordId", "resolvedAt", "resolvedBy", "payableId"])(
    "rejects caller-supplied money, execution, identity, or timestamp field %s",
    async (field) => {
      const payables = new InMemoryPlatformPayableStore();
      const response = await appWith(payables).fetch(resolveRequest("payable-1", { ...resolution, [field]: "forged" }));
      expect(response.status).toBe(400);
      expect(payables.rows.get("payable-1")?.status).toBe("unpaid");
    },
  );

  it("serializes identical concurrent decisions and globally deduplicates an external reference", async () => {
    const payables = new InMemoryPlatformPayableStore([
      payableRow(),
      payableRow({ id: "payable-2", settlementRecordId: "run-2:settlement", runId: "run-2" }),
    ]);
    const app = appWith(payables);

    const concurrent = await Promise.all(Array.from({ length: 8 }, () => app.fetch(resolveRequest())));
    expect(concurrent.map((response) => response.status)).toEqual(Array(8).fill(200));
    const outcomes = await Promise.all(concurrent.map(async (response) => (await response.json() as { outcome: string }).outcome));
    expect(outcomes.filter((outcome) => outcome === "applied")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === "replayed")).toHaveLength(7);

    const duplicateReference = await app.fetch(resolveRequest("payable-2"));
    expect(duplicateReference.status).toBe(409);
    expect(payables.rows.get("payable-2")?.status).toBe("unpaid");
  });

  it("lists unpaid/resolved obligations with immutable recipient and Runner attribution", async () => {
    const payables = new InMemoryPlatformPayableStore();
    const app = appWith(payables);
    const before = await app.fetch(new Request("http://payments/payments/platform-delivery-payables?status=unpaid&poolId=pool-1", { headers: auth }));
    expect(before.status).toBe(200);
    const beforeBody = await before.json() as { total: number; items: PlatformDeliveryPayableView[] };
    expect(beforeBody.total).toBe(1);
    expect(beforeBody.items[0]).toMatchObject({ runnerId: "runner-1", poolId: "pool-1", status: "unpaid", resolution: null });

    await app.fetch(resolveRequest());
    const after = await app.fetch(new Request("http://payments/payments/platform-delivery-payables?status=resolved&runnerId=runner-1", { headers: auth }));
    expect((await after.json() as { total: number }).total).toBe(1);
    expect((await app.fetch(new Request("http://payments/payments/platform-delivery-payables?status=unpaid", { headers: auth })).then((response) => response.json()) as { total: number }).total).toBe(0);
  });

  it("returns 404 without creating evidence for an unknown payable", async () => {
    const payables = new InMemoryPlatformPayableStore();
    const response = await appWith(payables).fetch(resolveRequest("missing"));
    expect(response.status).toBe(404);
    expect(payables.rows.size).toBe(1);
  });
});
