import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app/app.js";
import type { Env } from "../src/config/env.js";
import { HttpCheckoutPayments } from "../src/logistics/checkout.js";
import { bindings } from "./helpers.js";

function withEnv(overrides: Record<string, unknown>): Env {
  return new Proxy(bindings, {
    get: (target, prop, receiver) =>
      typeof prop === "string" && prop in overrides ? overrides[prop] : Reflect.get(target, prop, receiver),
  }) as Env;
}

describe("deployed Worker service bindings", () => {
  it("uses the payments binding while preserving path and internal authentication", async () => {
    let seenUrl = "";
    let seenToken: string | null = null;
    const service = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        seenUrl = String(input);
        seenToken = new Headers(init?.headers).get("x-payments-internal");
        return Response.json({ items: [] });
      },
    } as unknown as Fetcher;
    const env = withEnv({ PAYMENTS_SERVICE: service, PAYMENTS_INTERNAL_TOKEN: "test-service-token" });
    const response = await createApp().fetch(new Request("http://edge/payments/banks"), env);
    expect(response.status).toBe(200);
    expect(seenUrl).toBe(`${env.PAYMENTS_URL}/payments/banks`);
    expect(seenToken).toBe(env.PAYMENTS_INTERNAL_TOKEN);
  });

  it("uses the identity binding for onboarding proof issuance", async () => {
    const participantId = `binding-onboard-${Date.now()}`;
    let seenUrl = "";
    const service = {
      fetch: async (input: RequestInfo | URL) => {
        seenUrl = String(input);
        return Response.json({
          participantId, enrollmentProof: "p".repeat(64), kycStatus: "preverified",
          displayName: "Binding Test", verifiedLegalName: null, expiresAt: Date.now() + 60_000,
        });
      },
    } as unknown as Fetcher;
    const env = withEnv({ IDENTITY_SERVICE: service, IDENTITY_INTERNAL_TOKEN: "test-service-token", ID_DOCUMENT_HMAC_SECRET: "test-document-secret" });
    const response = await createApp().fetch(new Request("http://edge/command", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        type: "participant.onboarded", participantId, role: "buyer", displayName: "Binding Test",
        email: "binding@example.com", consentAt: Date.now(), consentVersion: "kyc-onboarding-v1", consumerPolicyVersion: "consumer-refund-v1",
        idDocumentType: "bvn", idDocument: "12345678901", market: "Balogun",
      }),
    }), env);
    expect(response.status).toBe(200);
    expect((await response.json()).enrollmentProof).toBe("p".repeat(64));
    expect(seenUrl).toBe(`${env.IDENTITY_URL}/auth/enrollment-proof`);
  });

  it("uses the identity binding for provider callbacks", async () => {
    let seenUrl = "";
    const service = {
      fetch: async (input: RequestInfo | URL) => {
        seenUrl = String(input);
        return Response.json({ error: "callback-invalid", message: "invalid callback signature" }, { status: 401 });
      },
    } as unknown as Fetcher;
    const env = withEnv({ IDENTITY_SERVICE: service });
    const response = await createApp().fetch(new Request("http://edge/callbacks/smileid", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    }), env);
    expect(response.status).toBe(401);
    expect(seenUrl).toBe(`${env.IDENTITY_URL}/callbacks/smileid`);
  });

  it("uses the archive binding for ops admin reads with path, query, and authentication intact", async () => {
    let seenUrl = "";
    let seenToken: string | null = null;
    const service = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        seenUrl = String(input);
        seenToken = new Headers(init?.headers).get("x-archive-internal");
        return Response.json({ items: [], total: 0, limit: 40, offset: 0 });
      },
    } as unknown as Fetcher;
    const env = withEnv({ ARCHIVE_SERVICE: service, ARCHIVE_INTERNAL_TOKEN: "test-archive-token" });
    const response = await createApp().fetch(new Request("http://edge/ops/api/admin/runs?kind=live&limit=40&offset=0"), env);
    expect(response.status).toBe(200);
    expect(seenUrl).toBe(`${env.OPS_ARCHIVE_URL}/admin/runs?kind=live&limit=40&offset=0`);
    expect(seenToken).toBe("test-archive-token");
  });

  it("uses the payments binding for checkout hold verification and binding", async () => {
    const calls: Array<{ url: string; method: string; token: string | null; contentType: string | null; body: unknown }> = [];
    const hold = {
      id: "hold:binding", txRef: "pay-binding", providerTxId: "provider:binding", cartId: "cart:binding",
      runId: null, buyerId: "buyer:binding", amountKobo: 12_000, paymentMethod: "card", status: "held",
      createdAt: 1_800_000_000_000, updatedAt: 1_800_000_000_000,
    };
    const service = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({
          url,
          method: init?.method ?? "GET",
          token: new Headers(init?.headers).get("x-payments-internal"),
          contentType: new Headers(init?.headers).get("content-type"),
          body: init?.body === undefined ? null : JSON.parse(String(init.body)),
        });
        if (url.endsWith("/bind")) return new Response(null, { status: 204 });
        return Response.json(hold);
      },
    } as unknown as Fetcher;
    const fetchImpl = vi.fn<typeof fetch>(async () => { throw new Error("URL fetch must not run when the binding is bound"); });
    const env = withEnv({ PAYMENTS_SERVICE: service, PAYMENTS_INTERNAL_TOKEN: "test-payments-token" });
    const payments = new HttpCheckoutPayments(env, fetchImpl);

    expect(await payments.verifyHold("pay-binding")).toEqual(hold);
    await payments.bindHold("pay-binding", { cartId: "cart:binding", deliveryGroupId: "group:binding", planId: "plan:binding" });

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(calls).toEqual([
      { url: `${env.PAYMENTS_URL}/payments/holds/pay-binding`, method: "GET", token: "test-payments-token", contentType: null, body: null },
      {
        url: `${env.PAYMENTS_URL}/payments/holds/pay-binding/bind`, method: "POST", token: "test-payments-token", contentType: "application/json",
        body: { runId: "fulfillment-cart:cart:binding", fulfillmentCartId: "cart:binding", deliveryGroupId: "group:binding", planId: "plan:binding" },
      },
    ]);
  });

  it("falls back to the configured payments URL when no binding is configured", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      seen.push(String(input));
      return Response.json({
        id: "hold:fallback", txRef: "pay-fallback", providerTxId: "provider:fallback", cartId: "cart:fallback",
        runId: null, buyerId: "buyer:fallback", amountKobo: 5_000, paymentMethod: "card", status: "held",
        createdAt: 1_800_000_000_000, updatedAt: 1_800_000_000_000,
      });
    }) as typeof fetch;
    const env = withEnv({ PAYMENTS_SERVICE: undefined, PAYMENTS_INTERNAL_TOKEN: "test-payments-token" });
    const payments = new HttpCheckoutPayments(env, fetchImpl);

    expect((await payments.verifyHold("pay-fallback")).txRef).toBe("pay-fallback");
    expect(seen).toEqual([`${env.PAYMENTS_URL}/payments/holds/pay-fallback`]);
  });

  it("uses the payments binding for ops dispatch reads", async () => {
    let seenUrl = "";
    let seenToken: string | null = null;
    const service = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        seenUrl = String(input);
        seenToken = new Headers(init?.headers).get("x-payments-internal");
        return Response.json({ items: [], total: 0, limit: 40, offset: 0 });
      },
    } as unknown as Fetcher;
    const env = withEnv({ PAYMENTS_SERVICE: service, PAYMENTS_INTERNAL_TOKEN: "test-payments-token" });
    const response = await createApp().fetch(new Request("http://edge/ops/api/admin/payments?limit=40&offset=0"), env);
    expect(response.status).toBe(200);
    expect(seenUrl).toBe(`${env.PAYMENTS_URL}/dispatches?limit=40&offset=0`);
    expect(seenToken).toBe("test-payments-token");
  });

  it("uses the payments binding for ops recovery actions", async () => {
    let seenUrl = "";
    let seenMethod = "";
    const service = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        seenUrl = String(input);
        seenMethod = init?.method ?? "GET";
        return Response.json({ status: "queued" });
      },
    } as unknown as Fetcher;
    const env = withEnv({ PAYMENTS_SERVICE: service, PAYMENTS_INTERNAL_TOKEN: "test-payments-token" });
    const response = await createApp().fetch(new Request("http://edge/ops/api/admin/payments/dispatch-1/replay", { method: "POST" }), env);
    expect(response.status).toBe(200);
    expect(seenUrl).toBe(`${env.PAYMENTS_URL}/dispatches/dispatch-1/replay`);
    expect(seenMethod).toBe("POST");
  });

  it("uses the identity binding for the ops device-reset queue", async () => {
    let seenUrl = "";
    let seenToken: string | null = null;
    const service = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        seenUrl = String(input);
        seenToken = new Headers(init?.headers).get("x-identity-internal");
        return Response.json({ requests: [] });
      },
    } as unknown as Fetcher;
    const env = withEnv({ IDENTITY_SERVICE: service, IDENTITY_INTERNAL_TOKEN: "test-identity-token" });
    const response = await createApp().fetch(new Request("http://edge/ops/api/device-resets?status=pending"), env);
    expect(response.status).toBe(200);
    expect(seenUrl).toBe(`${env.IDENTITY_URL}/auth/device-reset?status=pending`);
    expect(seenToken).toBe("test-identity-token");
  });

  it("uses the archive binding for participant active-run discovery", async () => {
    let seenUrl = "";
    let seenToken: string | null = null;
    const service = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        seenUrl = String(input);
        seenToken = new Headers(init?.headers).get("x-archive-internal");
        return Response.json({
          items: [{
            kind: "live", runId: "run:cart:binding:buyer:1", market: "binding", status: "assigned",
            runnerId: "runner:binding", buyerId: "buyer:1", startedAt: Date.now(), retiredAt: null, stopCount: 1, storeIds: [],
          }],
          total: 1, limit: 200, offset: 0,
        });
      },
    } as Fetcher;
    const env = withEnv({ ARCHIVE_SERVICE: service, ARCHIVE_INTERNAL_TOKEN: "test-archive-token" });
    const response = await createApp().fetch(new Request("http://edge/markets/binding/runs/active", {
      headers: { "x-participant-id": "runner:binding", "x-participant-role": "runner" },
    }), env);
    expect(response.status).toBe(200);
    expect((await response.json() as { runs: unknown[] }).runs).toHaveLength(1);
    expect(seenUrl).toBe(`${env.OPS_ARCHIVE_URL}/admin/runs?market=binding&runnerId=runner%3Abinding&kind=live&limit=200`);
    expect(seenToken).toBe("test-archive-token");
  });
});
