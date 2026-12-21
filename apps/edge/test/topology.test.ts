import { describe, expect, it } from "vitest";
import { createApp } from "../src/app/app.js";
import type { Env } from "../src/config/env.js";
import { bindings, readJson } from "./helpers.js";

const URLS = {
  OPS_ARCHIVE_URL: "https://archive-staging.example.com",
  IDENTITY_URL: "https://identity-staging.example.com",
  PAYMENTS_URL: "https://payments-staging.example.com",
  NOTIFICATIONS_URL: "https://notifications-staging.example.com",
};

const AUTH_SECRETS = {
  PAYMENTS_INTERNAL_TOKEN: "topology-payments-internal-test-token",
  ARCHIVE_INTERNAL_TOKEN: "topology-archive-internal-test-token",
  NOTIFICATION_INTERNAL_TOKEN: "topology-notification-internal-test-token",
  ID_DOCUMENT_HMAC_SECRET: "topology-document-hmac-test-secret",
  IDENTITY_SESSION_SECRET: "topology-identity-session-test-secret",
  IDENTITY_INTERNAL_TOKEN: "topology-identity-internal-test-token",
  OPS_AUTH_SECRET: "topology-ops-auth-test-secret-at-least-32-chars",
  CUSTODY_CHALLENGE_SECRET: "topology-custody-challenge-test-secret-at-least-32-chars",
  MUSTER_INTERNAL_TOKEN: "topology-muster-internal-test-token-at-least-32-chars",
  RECOMMERCE_INTERNAL_TOKEN: "topology-recommerce-internal-test-token-at-least-32-chars",
};

describe("deployed edge topology", () => {
  it("fails fast when deployed service URLs are missing", async () => {
    const response = await createApp().fetch(new Request("http://edge/healthz"), {
      ...bindings, ALLOW_HEADER_AUTH: "false", ...AUTH_SECRETS, EDGE_ENV: "staging",
    } as Env);
    expect(response.status).toBe(503);
    expect((await readJson(response)).error).toBe("edge-topology-unconfigured");
  });

  it.each(["staging", "production"])("requires payments service auth in %s", async (EDGE_ENV) => {
    const response = await createApp().fetch(new Request("http://edge/healthz"), {
      ...bindings, ALLOW_HEADER_AUTH: "false", ...URLS, ...AUTH_SECRETS, EDGE_ENV, PAYMENTS_INTERNAL_TOKEN: undefined,
    } as Env);
    expect(response.status).toBe(503);
    const body = await readJson(response);
    expect(body.error).toBe("edge-topology-unconfigured");
    expect(body.message).toContain("PAYMENTS_INTERNAL_TOKEN is required");
  });

  it.each(Object.keys(AUTH_SECRETS))("requires %s in staging", async (secret) => {
    const response = await createApp().fetch(new Request("http://edge/healthz"), {
      ...bindings,
      ALLOW_HEADER_AUTH: "false",
      ...URLS,
      ...AUTH_SECRETS,
      EDGE_ENV: "staging",
      [secret]: undefined,
    } as Env);
    expect(response.status).toBe(503);
    const body = await readJson(response);
    expect(body.error).toBe("edge-topology-unconfigured");
    expect(body.message).toContain(`${secret} is required`);
  });

  it.each(["staging", "production"])("rejects development header auth in %s", async (EDGE_ENV) => {
    const response = await createApp().fetch(new Request("http://edge/healthz"), {
      ...bindings, ...URLS, ...AUTH_SECRETS, EDGE_ENV, ALLOW_HEADER_AUTH: "true",
    } as Env);
    expect(response.status).toBe(503);
    const body = await readJson(response);
    expect(body.error).toBe("edge-topology-unconfigured");
    expect(body.message).toContain("ALLOW_HEADER_AUTH cannot be enabled");
  });

  it("rejects inherited loopback URLs and accepts an explicit HTTPS topology", async () => {
    const app = createApp();
    const loopback = await app.fetch(new Request("http://edge/healthz"), {
      ...bindings, ALLOW_HEADER_AUTH: "false", ...URLS, ...AUTH_SECRETS, EDGE_ENV: "production", IDENTITY_URL: "http://localhost:8789",
    } as Env);
    expect(loopback.status).toBe(503);

    const valid = await app.fetch(new Request("http://edge/healthz"), {
      ...bindings, ALLOW_HEADER_AUTH: "false", ...URLS, ...AUTH_SECRETS, EDGE_ENV: "production",
    } as Env);
    expect(valid.status).toBe(200);
  });

  it("requires a complete Upstash pair and HMAC secret when deployed limiting is enabled", async () => {
    const base = { ...bindings, ALLOW_HEADER_AUTH: "false", ...URLS, ...AUTH_SECRETS, EDGE_ENV: "production" } as Env;
    const partial = await createApp().fetch(new Request("http://edge/healthz"), {
      ...base,
      UPSTASH_REDIS_REST_URL: "https://redis.example.com",
    });
    expect(partial.status).toBe(503);
    expect((await readJson(partial)).message).toContain("must be configured together");

    const missingHmac = await createApp().fetch(new Request("http://edge/healthz"), {
      ...base,
      UPSTASH_REDIS_REST_URL: "https://redis.example.com",
      UPSTASH_REDIS_REST_TOKEN: "token",
      RATE_LIMIT_HMAC_SECRET: undefined,
    });
    expect(missingHmac.status).toBe(503);
    expect((await readJson(missingHmac)).message).toContain("RATE_LIMIT_HMAC_SECRET");

    const valid = await createApp().fetch(new Request("http://edge/healthz"), {
      ...base,
      UPSTASH_REDIS_REST_URL: "https://redis.example.com",
      UPSTASH_REDIS_REST_TOKEN: "token",
      RATE_LIMIT_HMAC_SECRET: "rate-limit-test-secret",
    });
    expect(valid.status).toBe(200);
  });

  it("keeps local development defaults working", async () => {
    const response = await createApp().fetch(new Request("http://edge/healthz"), bindings);
    expect(response.status).toBe(200);
  });
});
