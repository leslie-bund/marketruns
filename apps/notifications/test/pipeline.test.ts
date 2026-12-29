import { describe, expect, it, vi } from "vitest";
import type { NotificationTransition } from "@market-runs/proto";
import { createNotificationsApp } from "../src/app.js";
import { consumeNotificationMessage, type QueueMessageLike } from "../src/consumer.js";
import { MemoryNotificationStore } from "../src/memory-store.js";
import { mapOperationalEvent } from "../src/operational.js";
import type { NotificationProviders } from "../src/provider.js";
import { processScheduledNotifications, type NotificationScheduleSource } from "../src/scheduler.js";
import { NOW, emptyScheduleSnapshot, runnerRiskAlert, sellerSuspension } from "./fixtures.js";

function transition(): NotificationTransition {
  return {
    sourceEventId: "payment.hold-placed:hold:1",
    sourceEventType: "payment.hold-placed",
    recipientId: "buyer:1",
    dedupeKey: "payment.hold-placed:hold:1:buyer:1",
    category: "payment",
    title: "Payment hold confirmed",
    body: "Your payment is held.",
    deepLink: "/buyer/cart",
    data: { cartId: "cart:1" },
    occurredAt: 1000,
    email: "receipt",
  };
}

function message(body: unknown): QueueMessageLike & { ack: ReturnType<typeof vi.fn>; retry: ReturnType<typeof vi.fn> } {
  return { id: "message:1", body, ack: vi.fn(), retry: vi.fn() };
}

describe("notification pipeline", () => {
  it("dedupes source replays across durable and outbox rows", async () => {
    const store = new MemoryNotificationStore();
    const providers: NotificationProviders = {
      websocket: vi.fn(async () => ({ kind: "delivered" as const })),
      email: vi.fn(async () => ({ kind: "delivered" as const, providerRef: "email:1" })),
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const incoming = message(transition());
      await consumeNotificationMessage(store, providers, incoming);
      expect(incoming.ack).toHaveBeenCalledOnce();
    }
    expect(store.notifications.size).toBe(1);
    expect(store.outbox.size).toBe(2);
    expect(providers.websocket).toHaveBeenCalledOnce();
    expect(providers.email).toHaveBeenCalledOnce();
  });

  it("resolves active Ops recipients for the production empty-list mid-Run risk envelope without duplicates or private-field leakage", async () => {
    const store = new MemoryNotificationStore(["ops:operator", "ops:admin", "ops:operator"]);
    const activeOpsRecipientIds = vi.spyOn(store, "activeOpsRecipientIds");
    const providers: NotificationProviders = {
      websocket: vi.fn(async () => ({ kind: "delivered" as const })),
      email: vi.fn(async () => ({ kind: "delivered" as const })),
    };
    const alert = runnerRiskAlert();
    const envelope = {
      sourceEventId: "edge:runner.risk-alerted:production",
      occurredAt: NOW,
      event: {
        type: "runner.risk-alerted",
        alert,
        runnerContactParticipantId: "runner:1",
        opsRecipientIds: [],
        location: { latitude: 6.5244, longitude: 3.3792 },
        participant: { phone: "+234-private-contact" },
        recipient: { poolSettlementAccount: { accountNumber: "0123456789" } },
      },
    };

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const incoming = message(envelope);
      await consumeNotificationMessage(store, providers, incoming);
      expect(incoming.ack).toHaveBeenCalledOnce();
    }
    const source: NotificationScheduleSource = {
      load: async () => ({ ...emptyScheduleSnapshot(), operatorIds: ["ops:operator", "ops:admin"] }),
      recordRevalidationAlerts: async () => {},
    };
    await processScheduledNotifications(source, store, providers, new Date(NOW));
    await store.ingest(mapOperationalEvent("schedule:runner.risk-alerted:risk:1", NOW, {
      ...envelope.event,
      opsRecipientIds: ["ops:operator", "ops:admin"],
    }));

    expect([...store.notifications.values()].map((notification) => notification.recipientId).sort()).toEqual(["ops:admin", "ops:operator", "runner:1"]);
    expect(store.notifications.size).toBe(3);
    expect(store.outbox.size).toBe(3);
    expect(providers.websocket).toHaveBeenCalledTimes(3);
    expect(activeOpsRecipientIds).toHaveBeenCalledTimes(2);
    for (const notification of store.notifications.values()) {
      expect(notification.data).toEqual({ runId: "run:1", runnerId: "runner:1", kind: "battery-below-50", contactParticipantId: "runner:1" });
    }
    const persisted = JSON.stringify([...store.notifications.values()]);
    expect(persisted).not.toContain("6.5244");
    expect(persisted).not.toContain("+234-private-contact");
    expect(persisted).not.toContain("0123456789");
  });

  it("retains explicit Ops risk recipients without resolving a broader fallback audience", async () => {
    const store = new MemoryNotificationStore(["ops:other"]);
    const activeOpsRecipientIds = vi.spyOn(store, "activeOpsRecipientIds");
    const providers: NotificationProviders = {
      websocket: vi.fn(async () => ({ kind: "delivered" as const })),
      email: vi.fn(async () => ({ kind: "delivered" as const })),
    };
    const incoming = message({
      sourceEventId: "edge:runner.risk-alerted:explicit",
      occurredAt: NOW,
      event: {
        type: "runner.risk-alerted",
        alert: runnerRiskAlert(),
        runnerContactParticipantId: "runner:1",
        opsRecipientIds: ["ops:explicit", "ops:explicit"],
      },
    });

    await consumeNotificationMessage(store, providers, incoming);

    expect(incoming.ack).toHaveBeenCalledOnce();
    expect([...store.notifications.values()].map((notification) => notification.recipientId).sort()).toEqual(["ops:explicit", "runner:1"]);
    expect(activeOpsRecipientIds).not.toHaveBeenCalled();
  });

  it("dedupes an operational queue event against scheduled reconciliation", async () => {
    const store = new MemoryNotificationStore(["ops:1"]);
    const providers: NotificationProviders = {
      websocket: vi.fn(async () => ({ kind: "delivered" as const })),
      email: vi.fn(async () => ({ kind: "delivered" as const })),
    };
    const capability = sellerSuspension();
    const incoming = message({
      sourceEventId: "edge:participant-capability.suspended:seller:1",
      occurredAt: NOW,
      event: { type: "participant-capability.suspended", capability, opsRecipientIds: ["ops:1"] },
    });
    await consumeNotificationMessage(store, providers, incoming);
    expect(incoming.ack).toHaveBeenCalledOnce();
    expect(store.notifications.size).toBe(2);

    const source: NotificationScheduleSource = {
      load: async () => ({ ...emptyScheduleSnapshot(), operatorIds: ["ops:1"], sellerSuspensions: [capability] }),
      recordRevalidationAlerts: async () => {},
    };
    await processScheduledNotifications(source, store, providers, new Date(NOW));
    expect(store.notifications.size).toBe(2);
    expect(store.outbox.size).toBe(3);
    expect(providers.websocket).toHaveBeenCalledTimes(2);
    expect(providers.email).toHaveBeenCalledTimes(1);
  });

  it("retries a failed provider without duplicating the notification", async () => {
    const store = new MemoryNotificationStore();
    const providers: NotificationProviders = {
      websocket: vi.fn(async () => ({ kind: "delivered" as const })),
      email: vi.fn()
        .mockResolvedValueOnce({ kind: "retry" as const, error: "sandbox unavailable" })
        .mockResolvedValueOnce({ kind: "delivered" as const }),
    };
    const first = message(transition());
    await consumeNotificationMessage(store, providers, first);
    expect(first.retry).toHaveBeenCalledWith({ delaySeconds: 15 });
    const second = message(transition());
    await consumeNotificationMessage(store, providers, second);
    expect(second.ack).toHaveBeenCalledOnce();
    expect(store.notifications.size).toBe(1);
    expect([...store.outbox.values()].every((row) => row.status === "delivered")).toBe(true);
  });

  it("scopes reads and read-state writes to the recipient", async () => {
    const store = new MemoryNotificationStore();
    await store.ingest([transition()]);
    const app = createNotificationsApp(store, {
      websocket: async () => ({ kind: "skipped", error: "test" }),
      email: async () => ({ kind: "skipped", error: "test" }),
    });
    const list = await app.fetch(new Request("http://worker/notifications", { headers: { "x-participant-id": "buyer:1" } }));
    expect(list.status).toBe(200);
    const body = await list.json() as { items: Array<{ id: string }>; unread: number };
    expect(body.unread).toBe(1);
    const other = await app.fetch(new Request("http://worker/notifications/read", {
      method: "POST",
      headers: { "content-type": "application/json", "x-participant-id": "buyer:2" },
      body: JSON.stringify({ ids: [body.items[0]?.id] }),
    }));
    expect(await other.json()).toEqual({ updated: 0 });
    const own = await app.fetch(new Request("http://worker/notifications/read", {
      method: "POST",
      headers: { "content-type": "application/json", "x-participant-id": "buyer:1" },
      body: JSON.stringify({ ids: [body.items[0]?.id] }),
    }));
    expect(await own.json()).toEqual({ updated: 1 });
  });
});
