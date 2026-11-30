import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildPaymentDispatchRequest,
  buildPaymentRefundRequest,
  computeReputation,
  settle,
} from "@market-runs/domain";
import { resolveIntegrationDatabase } from "@market-runs/test-db";
import {
  archivedProducts,
  disputes,
  ledgerEntries,
  liveRuns,
  musterEvidence,
  platformDeliveryPayables,
  retainedMedia,
  runsArchive,
  settlementRecords,
} from "../../../infra/drizzle/schema.js";
import { musterEvidenceDeleteAfter } from "@market-runs/proto";
import { listAdminDisputes, listAdminRuns } from "../src/admin.js";
import { createDatabase } from "../src/db.js";
import consumer from "../src/index.js";
import { loadReputation } from "../src/reputation.js";
import { loadParticipantHistory } from "../src/history.js";
import { cleanupExpiredRetainedMedia, setRetainedMediaHold } from "../src/media-retention.js";
import { cleanupExpiredMusterEvidence, setMusterEvidenceHold } from "../src/muster-retention.js";

/**
 * Functional integration test for the archive pipeline — first-class: it runs
 * by default against the dedicated `market_runs_test` database in the dev
 * Postgres container (localhost:54322), created and migrated on first use, and
 * fails with an actionable message when the database is unreachable. It never
 * touches `market_runs`, where live-session settlement/ledger evidence lives —
 * this suite TRUNCATEs its five tables. Set ARCHIVE_TEST_DATABASE_URL to point
 * at a different database. The durable record is asserted for real: queue batch
 * → consumer → Postgres rows → reputation.
 */
let url: string;
beforeAll(async () => {
  url = await resolveIntegrationDatabase({ envVar: "ARCHIVE_TEST_DATABASE_URL" });
}, 6 * 60_000);

describe("archive consumer against real Postgres", () => {
  let sql: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  beforeAll(async () => {
    sql = postgres(url, { max: 1, prepare: false });
    db = drizzle(sql);
    // Hermetic start: a crashed prior run must not leak rows into the
    // unfiltered assertions below (the suite still truncates on exit too).
    await sql`TRUNCATE runs_archive, settlement_records, archived_products, carts_archive, archive_queue_messages, retained_media, muster_evidence, ledger_entries, live_runs CASCADE`;
  });
  afterAll(async () => {
    await sql`TRUNCATE runs_archive, settlement_records, archived_products, carts_archive, archive_queue_messages, retained_media, muster_evidence, ledger_entries, live_runs CASCADE`;
    await sql.end();
  });

  const now = Date.now();
  const noopPaymentQueue = {
    send: async () => undefined,
    sendBatch: async () => undefined,
  } as unknown as Queue;
  const batch = [
    {
      id: "m-1",
      body: JSON.stringify({
        type: "run.retired",
        runId: "itest-run-1",
        cartId: "itest-cart-1",
        market: "Balogun",
        buyerId: "itest-buyer",
        runnerId: "runner:internal",
        status: "closed",
        floorRateKobo: 170_000,
        delivery: { kind: "plus-code", plusCode: "6FR5+8X Lagos" },
        stops: [],
        mode: "completed",
        settlementLegs: [{ sellerId: "itest-seller", amountKobo: 148_500 }],
        runnerKobo: 160_000,
        platformKobo: 26_500,
        buyerRefundKobo: 0,
        platformLossKobo: 0,
        closedAt: now,
      }),
      ack: () => undefined,
      retry: () => undefined,
    } as unknown as Message,
    {
      id: "m-2",
      body: JSON.stringify({
        type: "settlement.released",
        runId: "itest-run-1",
        buyerId: "itest-buyer",
        runnerId: "runner:internal",
        mode: "completed",
        sellers: [{ sellerId: "itest-seller", amountKobo: 148_500 }],
        runnerKobo: 160_000,
        platformKobo: 26_500,
        buyerRefundKobo: 0,
        platformLossKobo: 0,
        releasedAt: now,
        inputs: {
          mode: "completed",
          sellers: [{ sellerId: "itest-seller", amountKobo: 165_000, stopCompleted: true }],
          deliveryPriceKobo: 170_000,
          deliveryMarginKobo: 10_000,
          goodsCommissionBps: 1_000,
        },
      }),
      ack: () => undefined,
      retry: () => undefined,
    } as unknown as Message,
    {
      id: "m-3",
      body: JSON.stringify({
        type: "product.retired",
        productId: "itest-product-1",
        intentId: "itest-intent-1",
        reason: "sold",
        retiredAt: now,
        market: "Balogun",
        buyerId: "itest-buyer",
        snapshot: {
          id: "itest-product-1",
          intentId: "itest-intent-1",
          shopItem: "Tomatoes",
          quantity: 2,
          unit: "kg",
          priceKobo: 165_000,
          sellerName: "itest-seller",
          storeId: "itest-store-1",
          exchangePoint: "Stall B14",
          expiresAt: now,
          status: "retired",
        },
      }),
      ack: () => undefined,
      retry: () => undefined,
    } as unknown as Message,
  ];

  it("persists runs, settlements, ledger legs, and products; redelivery replays", async () => {
    const env = { DATABASE_URL: url, PAYMENT_QUEUE: noopPaymentQueue };
    await consumer.queue({ messages: batch, queue: "archive-snapshots", retryAll: () => undefined } as unknown as MessageBatch<unknown>, env);
    await consumer.queue({ messages: batch, queue: "archive-snapshots", retryAll: () => undefined } as unknown as MessageBatch<unknown>, env);

    const [run] = await db.select().from(runsArchive).where(eq(runsArchive.id, "itest-run-1"));
    expect(run?.buyerId).toBe("itest-buyer");
    expect(run?.marketId).toBe("Balogun");

    const [settlement] = await db.select().from(settlementRecords).where(eq(settlementRecords.runId, "itest-run-1"));
    expect(settlement?.goodsTotalKobo).toBe(165_000);
    expect(settlement?.platformKobo).toBe(26_500);

    // Double-entry: exactly one balanced set of legs despite the redelivery.
    const legs = await db.select().from(ledgerEntries).where(eq(ledgerEntries.settlementRecordId, "itest-run-1:settlement"));
    expect(legs.length).toBe(4);
    const debited = legs.reduce((sum, leg) => sum + Number(leg.debitKobo), 0);
    const credited = legs.reduce((sum, leg) => sum + Number(leg.creditKobo), 0);
    expect(debited).toBe(credited);
    expect(debited).toBe(335_000);

    const [product] = await db.select().from(archivedProducts).where(eq(archivedProducts.id, "itest-product-1"));
    expect(product?.retirementReason).toBe("accepted");
    expect(product?.storeId).toBe("itest-store-1");
  });

  it("persists run.started store_ids and filters /admin/runs by store", async () => {
    const started = (runId: string, storeIds: string[]) =>
      ({
        id: `m-started-${runId}`,
        body: JSON.stringify({
          type: "run.started",
          runId,
          market: "Balogun",
          status: "assigned",
          runnerId: `runner:${runId}`,
          buyerId: "itest-buyer",
          startedAt: now,
          stopCount: storeIds.length,
          storeIds,
        }),
        ack: () => undefined,
        retry: () => undefined,
      }) as unknown as Message;
    const env = { DATABASE_URL: url, PAYMENT_QUEUE: noopPaymentQueue };
    const batch = [started("itest-live-1", ["itest-seller"]), started("itest-live-2", ["someone-else"])];
    await consumer.queue({ messages: batch, queue: "archive-snapshots", retryAll: () => undefined } as unknown as MessageBatch<unknown>, env);

    const [live] = await db.select().from(liveRuns).where(eq(liveRuns.runId, "itest-live-1"));
    expect(live?.storeIds).toEqual(["itest-seller"]);

    const { db: qdb, client } = createDatabase({ DATABASE_URL: url });
    try {
      const forSeller = await qdb.transaction(async (tx) =>
        listAdminRuns(tx, { market: "Balogun", status: null, runnerId: null, storeId: "itest-seller", kind: null }, { limit: 50, offset: 0 }),
      );
      expect(forSeller.items.map((item) => item.runId)).toEqual(["itest-live-1"]);

      const forOther = await qdb.transaction(async (tx) =>
        listAdminRuns(tx, { market: "Balogun", status: null, runnerId: null, storeId: "someone-else", kind: null }, { limit: 50, offset: 0 }),
      );
      expect(forOther.items.map((item) => item.runId)).toEqual(["itest-live-2"]);

      // No filters = unchanged behavior: both live runs and the archived one.
      const all = await qdb.transaction(async (tx) =>
        listAdminRuns(tx, { market: "Balogun", status: null, runnerId: null, storeId: null, kind: null }, { limit: 50, offset: 0 }),
      );
      expect(all.total).toBe(3);
    } finally {
      await client.end();
    }
  });

  const queueMessage = (
    id: string,
    value: unknown,
    ack: () => void = () => undefined,
    retry: (options?: { delaySeconds?: number }) => void = () => undefined,
  ) => ({ id, body: JSON.stringify(value), ack, retry }) as unknown as Message;

  it("makes the committed canonical dispatch visible to another connection before send", async () => {
    const runId = "itest-payment-commit";
    const retired = {
      ...JSON.parse(batch[0]!.body as string),
      runId,
      cartId: `${runId}-cart`,
      buyerId: "itest-payment-buyer",
      settlementLegs: [{ sellerId: "itest-payment-seller", amountKobo: 148_500 }],
    };
    const released = {
      ...JSON.parse(batch[1]!.body as string),
      runId,
      buyerId: "itest-payment-buyer",
      requestId: "req-archive-payment-commit",
      sellers: [{ sellerId: "itest-payment-seller", amountKobo: 148_500 }],
      inputs: {
        ...JSON.parse(batch[1]!.body as string).inputs,
        sellers: [{ sellerId: "itest-payment-seller", amountKobo: 165_000, stopCompleted: true }],
      },
    };
    const bodies: unknown[] = [];
    let visibleBeforeSend: unknown;
    const paymentQueue = {
      send: async () => undefined,
      sendBatch: async (messages: Array<{ body: unknown }>) => {
        // This connection is independent of the consumer's transaction. Seeing
        // the joined row here proves the commit happened before queue emission.
        const rows = await db
          .select({
            settlementId: settlementRecords.id,
            market: runsArchive.marketId,
            buyerId: runsArchive.buyerId,
            runnerId: runsArchive.runnerId,
          })
          .from(settlementRecords)
          .innerJoin(runsArchive, eq(settlementRecords.runId, runsArchive.id))
          .where(eq(settlementRecords.runId, runId));
        visibleBeforeSend = rows[0];
        bodies.push(...messages.map((message) => message.body));
      },
    } as unknown as Queue;

    await consumer.queue(
      { messages: [queueMessage("m-payment-run", retired), queueMessage("m-payment-settlement", released)], queue: "archive-snapshots", retryAll: () => undefined } as unknown as MessageBatch<unknown>,
      { DATABASE_URL: url, PAYMENT_QUEUE: paymentQueue },
    );

    expect(visibleBeforeSend).toEqual({
      settlementId: `${runId}:settlement`,
      market: "Balogun",
      buyerId: "itest-payment-buyer",
      runnerId: "runner:internal",
    });
    expect(bodies).toEqual([
      buildPaymentDispatchRequest(
        {
          sellers: released.sellers,
          runnerKobo: released.runnerKobo,
          platformKobo: released.platformKobo,
          buyerRefundKobo: released.buyerRefundKobo,
          platformLossKobo: released.platformLossKobo,
        },
        { runId, market: "Balogun", runnerId: "runner:internal", requestId: released.requestId },
      ),
    ]);
  });

  it("retries failed payment emission without rollback and replays identical dispatch and refund bodies", async () => {
    const runId = "itest-payment-retry";
    const retired = {
      ...JSON.parse(batch[0]!.body as string),
      runId,
      cartId: `${runId}-cart`,
      buyerId: "itest-payment-buyer",
      status: "aborted",
      mode: "aborted",
      settlementLegs: [{ sellerId: "itest-payment-seller", amountKobo: 0 }],
    };
    const released = {
      ...JSON.parse(batch[1]!.body as string),
      runId,
      buyerId: "event-buyer-must-not-be-used",
      runnerId: "event-runner-must-not-be-used",
      requestId: "req-archive-payment-retry",
      mode: "aborted",
      sellers: [{ sellerId: "itest-payment-seller", amountKobo: 0 }],
      runnerKobo: 32_500,
      platformKobo: 27_000,
      buyerRefundKobo: 275_500,
      inputs: {
        ...JSON.parse(batch[1]!.body as string).inputs,
        mode: "aborted",
        sellers: [{ sellerId: "itest-payment-seller", amountKobo: 165_000, stopCompleted: false }],
      },
    };
    await consumer.queue(
      { messages: [queueMessage("m-retry-run", retired)], queue: "archive-snapshots", retryAll: () => undefined } as unknown as MessageBatch<unknown>,
      { DATABASE_URL: url, PAYMENT_QUEUE: noopPaymentQueue },
    );

    const deliveries: unknown[][] = [];
    let failNextSend = true;
    const paymentQueue = {
      send: async () => undefined,
      sendBatch: async (messages: Array<{ body: unknown }>) => {
        deliveries.push(messages.map((message) => message.body));
        if (failNextSend) {
          failNextSend = false;
          throw new Error("payment queue unavailable");
        }
      },
    } as unknown as Queue;
    let firstAcks = 0;
    const retries: Array<{ delaySeconds?: number } | undefined> = [];
    const env = { DATABASE_URL: url, PAYMENT_QUEUE: paymentQueue };

    // Standalone redelivery: market/buyer/runner must come from runs_archive,
    // not from this event's deliberately stale identity fields.
    await consumer.queue(
      {
        messages: [queueMessage("m-retry-settlement", released, () => { firstAcks += 1; }, (options) => { retries.push(options); })],
        queue: "archive-snapshots",
        retryAll: () => undefined,
      } as unknown as MessageBatch<unknown>,
      env,
    );

    expect(firstAcks).toBe(0);
    expect(retries).toEqual([{ delaySeconds: 30 }]);
    const [committed] = await db.select().from(settlementRecords).where(eq(settlementRecords.runId, runId));
    expect(committed?.id).toBe(`${runId}:settlement`);
    const legsAfterFailure = await db.select().from(ledgerEntries).where(eq(ledgerEntries.settlementRecordId, `${runId}:settlement`));
    expect(legsAfterFailure.length).toBeGreaterThan(0);

    let secondAcks = 0;
    await consumer.queue(
      { messages: [queueMessage("m-retry-settlement", released, () => { secondAcks += 1; })], queue: "archive-snapshots", retryAll: () => undefined } as unknown as MessageBatch<unknown>,
      env,
    );

    expect(secondAcks).toBe(1);
    expect(deliveries).toHaveLength(2);
    expect(deliveries[1]).toEqual(deliveries[0]);
    const outcome = {
      sellers: released.sellers,
      runnerKobo: released.runnerKobo,
      platformKobo: released.platformKobo,
      buyerRefundKobo: released.buyerRefundKobo,
      platformLossKobo: released.platformLossKobo,
    };
    expect(deliveries[0]).toEqual([
      buildPaymentDispatchRequest(outcome, {
        runId,
        market: "Balogun",
        runnerId: "runner:internal",
        requestId: released.requestId,
      }),
      buildPaymentRefundRequest(outcome, {
        runId,
        buyerId: "itest-payment-buyer",
        requestId: released.requestId,
      }),
    ]);
    const settlements = await db.select().from(settlementRecords).where(eq(settlementRecords.runId, runId));
    const legsAfterReplay = await db.select().from(ledgerEntries).where(eq(ledgerEntries.settlementRecordId, `${runId}:settlement`));
    expect(settlements).toHaveLength(1);
    expect(legsAfterReplay).toHaveLength(legsAfterFailure.length);
  });

  it("serves durable cart, sale, and run history to the correct participants", async () => {
    const cartId = "itest-history-cart";
    const runId = "itest-history-run";
    const productId = "itest-history-product";
    const product = {
      id: productId, intentId: "itest-history-intent", shopItem: "Tomatoes", quantity: 2, unit: "kg",
      priceKobo: 100_000, sellerName: "History Store", sellerParticipantId: "itest-history-seller",
      exchangePoint: "History Point", expiresAt: now + 60_000,
    };
    await consumer.queue({
      messages: [
        queueMessage("m-history-run", { ...JSON.parse(batch[0]!.body as string), runId, cartId, buyerId: "itest-history-buyer" }),
        queueMessage("m-history-product", {
          type: "product.retired", productId, intentId: product.intentId, reason: "sold", retiredAt: now,
          market: "Balogun", buyerId: "itest-history-buyer", cartId,
          snapshot: { ...product, status: "retired" },
        }),
        queueMessage("m-history-cart", {
          type: "cart.retired", cartId, market: "Balogun", reason: "checked-out", retiredAt: now,
          snapshot: {
            id: cartId, market: "Balogun", products: [{ ...product, status: "accepted" }],
            firstAcceptedAt: now - 60_000, acceptanceCount: 1, deadline: now + 60_000,
            status: "checked-out", buyerId: "itest-history-buyer",
          },
        }),
      ], queue: "archive-snapshots", retryAll: () => undefined,
    } as unknown as MessageBatch<unknown>, { DATABASE_URL: url, PAYMENT_QUEUE: noopPaymentQueue });

    const buyer = await db.transaction(async (tx) => loadParticipantHistory(tx, { participantId: "itest-history-buyer", role: "buyer" }));
    expect(buyer.carts.map((entry) => entry.cartId)).toEqual([cartId]);
    expect(buyer.carts[0]?.runId).toBe(runId);
    expect(buyer.runs.map((entry) => entry.runId)).toEqual([runId]);

    const seller = await db.transaction(async (tx) => loadParticipantHistory(tx, { participantId: "itest-history-seller", role: "seller" }));
    expect(seller.sales.map((entry) => entry.productId)).toEqual([productId]);
    expect(seller.sales[0]?.runId).toBe(runId);
    expect(seller.runs.map((entry) => entry.runId)).toEqual([runId]);

    const runner = await db.transaction(async (tx) => loadParticipantHistory(tx, { participantId: "runner:internal", role: "runner" }));
    expect(runner.runs.some((entry) => entry.runId === runId)).toBe(true);
    const stranger = await db.transaction(async (tx) => loadParticipantHistory(tx, { participantId: "itest-history-stranger", role: "buyer" }));
    expect(stranger).toEqual({ carts: [], sales: [], runs: [] });
  });

  describe("durable dispute resolution", () => {
    type SettlementMode = "completed" | "aborted" | "disputed";

    const archiveEvents = async (...values: unknown[]) => {
      await consumer.queue(
        {
          messages: values.map((value, index) => queueMessage(`m-dispute-${index}-${JSON.stringify(value).length}`, value)),
          queue: "archive-snapshots",
          retryAll: () => undefined,
        } as unknown as MessageBatch<unknown>,
        { DATABASE_URL: url, PAYMENT_QUEUE: noopPaymentQueue },
      );
    };

    const retirementFor = (runId: string, mode: SettlementMode, withDispute: boolean) => {
      const retired = {
        ...JSON.parse(batch[0]!.body as string),
        runId,
        cartId: `${runId}-cart`,
        buyerId: `${runId}-buyer`,
        settlementLegs: [{ sellerId: `${runId}-seller`, amountKobo: 148_500 }],
        status: mode === "aborted" ? "aborted" : "closed",
        mode,
        closedAt: now,
        dispute: {
          reason: "original participant reason",
          raisedByParticipantId: "original-raiser",
          evidenceRefs: ["r2://evidence/original.jpg"],
        },
      };
      if (!withDispute) delete retired.dispute;
      return retired;
    };

    const settlementFor = (
      runId: string,
      mode: SettlementMode,
      disputeInput?: { ambiguous: boolean },
    ) => ({
      ...JSON.parse(batch[1]!.body as string),
      runId,
      buyerId: `${runId}-buyer`,
      sellers: [{ sellerId: `${runId}-seller`, amountKobo: 148_500 }],
      mode,
      platformLossKobo: mode === "disputed" ? 5_000 : 0,
      releasedAt: now + 60_000,
      inputs: {
        ...JSON.parse(batch[1]!.body as string).inputs,
        sellers: [{ sellerId: `${runId}-seller`, amountKobo: 165_000, stopCompleted: true }],
        mode,
        ...(disputeInput ? { dispute: disputeInput } : {}),
      },
    });

    it("resolves an existing dispute without losing its evidence, survives replay, and is listed as resolved", async () => {
      const runId = "itest-dispute-existing";
      const retired = retirementFor(runId, "disputed", true);
      const released = settlementFor(runId, "disputed", { ambiguous: true });

      await archiveEvents(retired, released);
      await archiveEvents(released, retired);
      await archiveEvents(retired);

      const rows = await db.select().from(disputes).where(eq(disputes.runId, runId));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: `${runId}:dispute`,
        runId,
        settlementRecordId: `${runId}:settlement`,
        raisedByParticipantId: "original-raiser",
        reason: "original participant reason",
        evidenceRefs: ["r2://evidence/original.jpg"],
        ambiguous: true,
        absorbedLossKobo: 5_000,
        status: "resolved",
        createdAt: new Date(now),
        resolvedAt: new Date(now + 60_000),
      });

      const resolved = await db.transaction((tx) =>
        listAdminDisputes(tx, { status: "resolved" }, { limit: 50, offset: 0 }),
      );
      expect(resolved.items.find((item) => item.runId === runId)).toMatchObject({
        settlementRecordId: `${runId}:settlement`,
        status: "resolved",
        resolvedAt: now + 60_000,
        ambiguous: true,
        absorbedLossKobo: 5_000,
      });
    });

    it("creates one resolved Ops-originated synthetic dispute for a disputed settlement without a dispute block", async () => {
      const runId = "itest-dispute-synthetic";
      await archiveEvents(
        retirementFor(runId, "disputed", false),
        settlementFor(runId, "disputed"),
      );
      await archiveEvents(settlementFor(runId, "disputed"));

      const rows = await db.select().from(disputes).where(eq(disputes.runId, runId));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: `${runId}:dispute`,
        runId,
        settlementRecordId: `${runId}:settlement`,
        raisedByParticipantId: "unknown",
        reason: "",
        evidenceRefs: [],
        ambiguous: true,
        absorbedLossKobo: 5_000,
        status: "resolved",
        createdAt: new Date(now + 60_000),
        resolvedAt: new Date(now + 60_000),
      });
    });

    it.each([
      { mode: "completed" as const, withDispute: true },
      { mode: "completed" as const, withDispute: false },
      { mode: "aborted" as const, withDispute: true },
      { mode: "aborted" as const, withDispute: false },
    ])("handles $mode settlement with existing dispute=$withDispute", async ({ mode, withDispute }) => {
      const runId = `itest-dispute-${mode}-${withDispute}`;
      await archiveEvents(
        retirementFor(runId, mode, withDispute),
        settlementFor(runId, mode),
      );

      const rows = await db.select().from(disputes).where(eq(disputes.runId, runId));
      if (!withDispute) {
        expect(rows).toEqual([]);
        return;
      }
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        settlementRecordId: `${runId}:settlement`,
        raisedByParticipantId: "original-raiser",
        reason: "original participant reason",
        evidenceRefs: ["r2://evidence/original.jpg"],
        ambiguous: false,
        absorbedLossKobo: 0,
        status: "resolved",
        createdAt: new Date(now),
        resolvedAt: new Date(now + 60_000),
      });
    });
  });

  describe("retained product and intent media", () => {
    it("schedules finite retention, honors holds, and retries failed R2 deletion", async () => {
      const photoKey = "products/captures/itest-media-product.jpg";
      const intentKey = "intents/captures/itest-media-intent.jpg";
      const product = {
        type: "product.retired",
        productId: "itest-media-product",
        intentId: "itest-media-intent-source",
        reason: "sold",
        retiredAt: now,
        cartId: "itest-media-cart",
        market: "Balogun",
        buyerId: "itest-media-buyer",
        snapshot: {
          ...JSON.parse(batch[2]!.body as string).snapshot,
          id: "itest-media-product",
          photoCaptureRef: `r2://archive/${photoKey}`,
        },
      };
      const intent = {
        type: "intent.expired",
        intentId: "itest-media-intent",
        expiredAt: now,
        market: "Balogun",
        buyerId: "itest-media-buyer",
        snapshot: {
          id: "itest-media-intent",
          shopItem: "Tomatoes",
          quantity: 2,
          unit: "kg",
          priceBand: { minKobo: 1000, maxKobo: 2000 },
          market: "Balogun",
          createdAt: now - 1000,
          status: "open",
          buyerId: "itest-media-buyer",
          photoCaptureRef: `r2://archive/${intentKey}`,
        },
      };
      const run = {
        ...JSON.parse(batch[0]!.body as string),
        runId: "itest-media-run",
        cartId: "itest-media-cart",
        buyerId: "itest-media-buyer",
        runnerId: "itest-media-runner",
        settlementLegs: [{ sellerId: "itest-media-seller", amountKobo: 148_500 }],
        closedAt: now + 5000,
      };
      const archive = async (id: string, value: unknown) => consumer.queue(
        { messages: [queueMessage(id, value)], queue: "archive-snapshots", retryAll: () => undefined } as unknown as MessageBatch<unknown>,
        { DATABASE_URL: url, PAYMENT_QUEUE: noopPaymentQueue },
      );
      await archive("itest-media-product-message", product);
      await archive("itest-media-intent-message", intent);
      await archive("itest-media-run-message", run);
      await archive("itest-media-product-message", product);

      let rows = await db.select().from(retainedMedia).orderBy(retainedMedia.id);
      expect(rows).toHaveLength(2);
      expect(rows.find((row) => row.subjectType === "intent")).toMatchObject({
        subjectId: "itest-media-intent",
        ownerId: "itest-media-buyer",
        deleteAfter: new Date(now + 7 * 24 * 60 * 60 * 1000),
        status: "retained",
      });
      expect(rows.find((row) => row.subjectType === "product")).toMatchObject({
        subjectId: "itest-media-product",
        cartId: "itest-media-cart",
        runId: "itest-media-run",
        deleteAfter: new Date(now + 5000 + 90 * 24 * 60 * 60 * 1000),
        status: "retained",
      });

      const held = await db.transaction((tx) => setRetainedMediaHold(tx, "product:itest-media-product:image", "hold", {
        reason: "itest incident review", heldBy: "admin@example.com",
      }));
      expect(typeof held === "object" && held.status).toBe("held");

      const deleted: string[] = [];
      let failIntent = true;
      const bucket = { delete: async (key: string) => {
        if (key === intentKey && failIntent) throw new Error("itest R2 outage");
        deleted.push(key);
      } } as unknown as R2Bucket;
      const failed = await cleanupExpiredRetainedMedia(db, bucket, new Date(now + 8 * 24 * 60 * 60 * 1000));
      expect(failed).toEqual({ claimed: 1, deleted: 0, failed: 1 });
      rows = await db.select().from(retainedMedia).where(eq(retainedMedia.id, "intent:itest-media-intent:image"));
      expect(rows[0]).toMatchObject({ status: "retained" });
      expect(rows[0]?.lastError).toContain("itest R2 outage");

      failIntent = false;
      const retried = await cleanupExpiredRetainedMedia(db, bucket, new Date(now + 8 * 24 * 60 * 60 * 1000));
      expect(retried).toEqual({ claimed: 1, deleted: 1, failed: 0 });
      expect(deleted).toEqual([intentKey]);

      const released = await db.transaction((tx) => setRetainedMediaHold(tx, "product:itest-media-product:image", "release"));
      expect(typeof released === "object" && released.status).toBe("retained");
      const productRow = (await db.select().from(retainedMedia).where(eq(retainedMedia.id, "product:itest-media-product:image")))[0]!;
      const cleaned = await cleanupExpiredRetainedMedia(db, bucket, new Date(productRow.deleteAfter.getTime() + 1));
      expect(cleaned).toEqual({ claimed: 1, deleted: 1, failed: 0 });
      expect(deleted).toEqual([intentKey, photoKey]);
      expect(deleted).not.toContain("evidence/runs/itest-handoff.jpg");
    });
  });

  it("commits an explicit platform payable and split ledger before enqueue, excluding it from provider Dispatch", async () => {
    const runId = "itest-platform-funded-run";
    const runnerId = "itest-platform-funded-runner";
    const settlementRecordId = `${runId}:settlement`;
    const recipient = {
      kind: "pool",
      runnerKind: "internal",
      runnerId,
      poolId: "itest-pool-1",
      poolSettlementAccount: {
        id: "itest-pool-account-1",
        poolId: "itest-pool-1",
        bankCode: "058",
        accountNumber: "0123456789",
        accountName: "Pool One",
        resolvedAt: now - 20_000,
        createdBy: "ops-1",
        createdAt: now - 10_000,
      },
    } as const;
    const payable = {
      id: "itest-platform-payable-1",
      settlementRecordId,
      runId,
      runnerId,
      runnerKind: "internal",
      poolId: "itest-pool-1",
      recipient,
      amountKobo: 1_700,
      status: "unpaid",
      createdAt: now,
      updatedAt: now,
    } as const;
    const deliveryPricing = {
      runnerDeliveryBasisKobo: 2_000,
      buyerDeliveryChargeKobo: 0,
      platformDeliveryFundingKobo: 2_000,
      deliveryMarginKobo: 300,
      netRunnerPayableKobo: 1_700,
    };
    const retired = {
      ...JSON.parse(batch[0]!.body as string),
      runId,
      cartId: `${runId}-cart`,
      buyerId: "itest-funded-buyer",
      runnerId,
      runKind: "muster-point",
      runnerKind: "internal",
      runnerPoolId: "itest-pool-1",
      recipient,
      deliveryPricing,
      delivery: { kind: "muster-point", name: "Test point", musterPointId: "itest-point" },
      settlementLegs: [{ sellerId: "itest-funded-seller", amountKobo: 9_500 }],
      runnerKobo: 1_700,
      platformKobo: 800,
      platformDeliveryPayable: payable,
    };
    const released = {
      ...JSON.parse(batch[1]!.body as string),
      runId,
      buyerId: "itest-funded-buyer",
      runnerId,
      sellers: [{ sellerId: "itest-funded-seller", amountKobo: 9_500 }],
      runnerKobo: 1_700,
      platformKobo: 800,
      buyerRefundKobo: 500,
      excessHoldRefundKobo: 500,
      platformDeliveryPayableKobo: 1_700,
      platformDeliveryRetainedKobo: 0,
      deliveryPricing,
      inputs: {
        mode: "completed",
        sellers: [{ sellerId: "itest-funded-seller", amountKobo: 10_000, stopCompleted: true }],
        runnerDeliveryBasisKobo: 2_000,
        buyerDeliveryChargeKobo: 0,
        platformDeliveryFundingKobo: 2_000,
        buyerHoldKobo: 10_500,
        deliveryMarginKobo: 300,
        goodsCommissionBps: 500,
      },
    };
    const bodies: unknown[] = [];
    let payableVisibleBeforeSend = false;
    const paymentQueue = {
      sendBatch: async (messages: Array<{ body: unknown }>) => {
        bodies.push(...messages.map((message) => message.body));
        const rows = await db.select().from(platformDeliveryPayables).where(eq(platformDeliveryPayables.id, payable.id));
        payableVisibleBeforeSend = rows[0]?.status === "unpaid";
      },
    } as unknown as Queue;
    const messages = [queueMessage("m-funded-run", retired), queueMessage("m-funded-settlement", released)];
    const env = { DATABASE_URL: url, PAYMENT_QUEUE: paymentQueue, ARCHIVE_INTERNAL_TOKEN: "archive-itest" };

    await consumer.queue({ messages, queue: "archive-snapshots", retryAll: () => undefined } as unknown as MessageBatch<unknown>, env);
    await consumer.queue({ messages, queue: "archive-snapshots", retryAll: () => undefined } as unknown as MessageBatch<unknown>, env);

    expect(payableVisibleBeforeSend).toBe(true);
    expect(bodies).toHaveLength(4);
    const dispatch = bodies[0] as ReturnType<typeof buildPaymentDispatchRequest>;
    expect(dispatch.legs.map((leg) => [leg.account, leg.amountKobo])).toEqual([["seller", 9_500], ["platform", 800]]);
    expect(bodies[1]).toMatchObject({ type: "payment.refund-requested", amountKobo: 500 });
    expect(bodies.slice(2)).toEqual(bodies.slice(0, 2));
    const payables = await db.select().from(platformDeliveryPayables).where(eq(platformDeliveryPayables.id, payable.id));
    expect(payables).toHaveLength(1);
    expect(payables[0]).toMatchObject({ status: "unpaid", runnerId, poolId: "itest-pool-1", amountKobo: 1_700 });
    const [settlement] = await db.select().from(settlementRecords).where(eq(settlementRecords.id, settlementRecordId));
    expect(settlement?.outcome).toMatchObject({
      excessHoldRefundKobo: 500,
      platformDeliveryPayableKobo: 1_700,
      platformDeliveryRetainedKobo: 0,
    });
    expect(settlement?.inputs).toMatchObject({ buyerHoldKobo: 10_500, platformDeliveryFundingKobo: 2_000 });
    const ledger = await db.select().from(ledgerEntries).where(eq(ledgerEntries.settlementRecordId, settlementRecordId));
    expect(ledger.find((entry) => entry.account === "buyer_capture")?.debitKobo).toBe(10_500);
    expect(ledger.find((entry) => entry.account === "runner_payable")).toBeUndefined();
    expect(ledger.find((entry) => entry.account === "platform_delivery_payable")?.creditKobo).toBe(1_700);
    expect(ledger.find((entry) => entry.account === "platform_delivery_expense")?.debitKobo).toBe(1_700);
    expect(ledger.reduce((sum, entry) => sum + entry.debitKobo, 0)).toBe(ledger.reduce((sum, entry) => sum + entry.creditKobo, 0));

    const admin = await consumer.fetch(new Request("http://archive/admin/platform-delivery-payables?status=unpaid&poolId=itest-pool-1", {
      headers: { "x-archive-internal": "archive-itest" },
    }), env);
    expect(admin.status).toBe(200);
    expect(await admin.json()).toMatchObject({ total: 1, items: [{ id: payable.id, runnerId, resolution: null }] });
    const history = await db.transaction((tx) => loadParticipantHistory(tx, { participantId: runnerId, role: "runner" }));
    expect(history.runnerContributions).toEqual([expect.objectContaining({
      runId,
      poolId: "itest-pool-1",
      amountKobo: 1_700,
      platformDeliveryPayableId: payable.id,
      platformDeliveryPayableStatus: "unpaid",
      dispatchStatus: null,
    })]);
  });

  it("persists no-work expiry with a canonical expired Settlement and only a buyer-hold refund", async () => {
    const runId = "itest-run-expired";
    const inputs = {
      mode: "expired" as const,
      sellers: [{ sellerId: "itest-expired-seller", amountKobo: 165_000, stopCompleted: false }],
      deliveryPriceKobo: 100_000,
      buyerHoldKobo: 265_000,
      deliveryMarginKobo: 10_000,
      goodsCommissionBps: 1_000,
    };
    const outcome = settle(inputs);
    const messages = [queueMessage("m-expired-started", {
      type: "run.started",
      runId,
      market: "Balogun",
      status: "unassigned",
      runKind: "buyer-location",
      runnerId: null,
      buyerId: "itest-expired-buyer",
      startedAt: now,
      stopCount: 1,
      storeIds: ["itest-store-expired"],
      auctionExpiresAt: now + 10_000,
    }), queueMessage("m-expired-close", {
      type: "run.expired",
      runId,
      cartId: "itest-expired-cart",
      market: "Balogun",
      buyerId: "itest-expired-buyer",
      status: "expired",
      reason: "auction-expired",
      storeIds: ["itest-store-expired"],
      startedAt: now,
      auctionExpiresAt: now + 10_000,
      expiredAt: now + 10_000,
    }), queueMessage("m-expired-retired", {
      type: "run.retired",
      runId,
      cartId: "itest-expired-cart",
      market: "Balogun",
      buyerId: "itest-expired-buyer",
      runnerId: "runner:unassigned",
      status: "expired",
      runKind: "buyer-location",
      floorRateKobo: 100_000,
      delivery: { kind: "plus-code", plusCode: "6FR5+8X Lagos" },
      stops: [],
      startedAt: now,
      mode: "expired",
      settlementLegs: outcome.sellers,
      runnerKobo: 0,
      platformKobo: 0,
      buyerRefundKobo: outcome.buyerRefundKobo,
      platformLossKobo: 0,
      closedAt: now + 10_000,
    }), queueMessage("m-expired-settlement", {
      type: "settlement.released",
      runId,
      buyerId: "itest-expired-buyer",
      runnerId: "runner:unassigned",
      mode: "expired",
      sellers: outcome.sellers,
      runnerKobo: 0,
      platformKobo: 0,
      buyerRefundKobo: outcome.buyerRefundKobo,
      platformLossKobo: 0,
      inputs,
      releasedAt: now + 10_000,
    })];
    const bodies: unknown[] = [];
    const env = {
      DATABASE_URL: url,
      PAYMENT_QUEUE: { sendBatch: async (entries: Array<{ body: unknown }>) => { bodies.push(...entries.map((entry) => entry.body)); } } as unknown as Queue,
    };
    await consumer.queue({ messages, queue: "archive-snapshots", retryAll: () => undefined } as unknown as MessageBatch<unknown>, env);
    await consumer.queue({ messages, queue: "archive-snapshots", retryAll: () => undefined } as unknown as MessageBatch<unknown>, env);

    const [live] = await db.select().from(liveRuns).where(eq(liveRuns.runId, runId));
    expect(live).toMatchObject({ status: "expired", retiredAt: new Date(now + 10_000), runnerId: null });
    expect(await db.select().from(runsArchive).where(eq(runsArchive.id, runId))).toHaveLength(1);
    const settlements = await db.select().from(settlementRecords).where(eq(settlementRecords.runId, runId));
    expect(settlements).toHaveLength(1);
    expect(settlements[0]).toMatchObject({ mode: "expired", runnerKobo: 0, platformKobo: 0, buyerRefundKobo: 265_000 });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ type: "payment.refund-requested", amountKobo: 265_000 });
    expect(bodies[1]).toEqual(bodies[0]);
    expect(JSON.stringify(bodies)).not.toContain("payment.dispatch-requested");
  });

  it("deletes Muster evidence 90 days after receipt, honors holds, retries failures, and serves authorized post-close reads", async () => {
    const runId = "itest-muster-evidence-run";
    const receiptAt = now + 50_000;
    const deleteAfter = musterEvidenceDeleteAfter(receiptAt);
    await db.insert(musterEvidence).values([
      {
        id: "itest-muster-receipt", runId, kind: "receipt", captureRef: "r2://archive/evidence/runs/itest-receipt.jpg",
        capturedAt: new Date(receiptAt), receiptAt: new Date(receiptAt), deleteAfter: new Date(deleteAfter),
      },
      {
        id: "itest-muster-collection", runId, kind: "collection", captureRef: "r2://archive/evidence/runs/itest-collection.jpg",
        capturedAt: new Date(receiptAt + 60_000), receiptAt: new Date(receiptAt), deleteAfter: new Date(deleteAfter), status: "held",
        holdReason: "incident review", heldBy: "ops-1", heldAt: new Date(receiptAt),
      },
      {
        id: "itest-muster-scale", runId, kind: "scale-display", captureRef: "r2://archive/evidence/runs/itest-scale.jpg",
        capturedAt: new Date(receiptAt + 1_000), receiptAt: new Date(receiptAt), deleteAfter: new Date(deleteAfter),
      },
    ]);
    const env = { DATABASE_URL: url, ARCHIVE_INTERNAL_TOKEN: "archive-itest", PAYMENT_QUEUE: noopPaymentQueue };
    const denied = await consumer.fetch(new Request(`http://archive/admin/muster-evidence?runId=${runId}`), env);
    const authorized = await consumer.fetch(new Request(`http://archive/admin/muster-evidence?runId=${runId}`, {
      headers: { "x-archive-internal": "archive-itest" },
    }), env);
    expect(denied.status).toBe(401);
    expect(authorized.status).toBe(200);
    expect(await authorized.json()).toMatchObject({ total: 3 });

    const deleted: string[] = [];
    let failReceipt = true;
    const bucket = { delete: async (key: string) => {
      if (key.endsWith("itest-receipt.jpg") && failReceipt) throw new Error("temporary R2 failure");
      deleted.push(key);
    } } as unknown as R2Bucket;
    const first = await cleanupExpiredMusterEvidence(db, bucket, new Date(deleteAfter + 1));
    expect(first).toEqual({ claimed: 2, deleted: 1, failed: 1 });
    expect((await db.select().from(musterEvidence).where(eq(musterEvidence.id, "itest-muster-receipt")))[0]?.status).toBe("retained");
    expect((await db.select().from(musterEvidence).where(eq(musterEvidence.id, "itest-muster-collection")))[0]?.status).toBe("held");

    failReceipt = false;
    expect(await cleanupExpiredMusterEvidence(db, bucket, new Date(deleteAfter + 1))).toEqual({ claimed: 1, deleted: 1, failed: 0 });
    const released = await db.transaction((tx) => setMusterEvidenceHold(tx, "itest-muster-collection", "release"));
    expect(typeof released === "object" && released.status).toBe("retained");
    expect(await cleanupExpiredMusterEvidence(db, bucket, new Date(deleteAfter + 1))).toEqual({ claimed: 1, deleted: 1, failed: 0 });
    expect(deleted.sort()).toEqual([
      "evidence/runs/itest-collection.jpg",
      "evidence/runs/itest-receipt.jpg",
      "evidence/runs/itest-scale.jpg",
    ]);
    const final = await db.select().from(musterEvidence).where(eq(musterEvidence.runId, runId));
    expect(final.every((row) => row.status === "deleted" && row.deletedAt !== null)).toBe(true);
  });

  it("computes reputation from the durable record", async () => {
    const { db: qdb, client } = createDatabase({ DATABASE_URL: url });
    try {
      const buyer = await qdb.transaction(async (tx) => loadReputation(tx, "itest-buyer", "buyer"));
      expect(JSON.parse(JSON.stringify(buyer))).toEqual(computeReputation("itest-buyer", [
        { runId: "itest-run-1", mode: "completed", role: "buyer" },
      ]));
      expect(buyer.completedTrips).toBe(1);
      expect(buyer.standingBps).toBe(10_000);

      const seller = await qdb.transaction(async (tx) => loadReputation(tx, "itest-seller", "seller"));
      expect(seller.completedTrips).toBe(1);

      const stranger = await qdb.transaction(async (tx) => loadReputation(tx, "nobody", "runner"));
      expect(stranger.completedTrips).toBe(0);
    } finally {
      await client.end();
    }
  });
});
