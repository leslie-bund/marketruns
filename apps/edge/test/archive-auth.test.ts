import { fetchMock } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app/app.js";
import type { Env } from "../src/config/env.js";
import { bindings, readJson } from "./helpers.js";

const ARCHIVE = "http://localhost:8788";
const INTERNAL_TOKEN = "edge-archive-internal-test-token";

function archiveEnv(token: string | undefined = INTERNAL_TOKEN): Env {
  return { ...bindings, ARCHIVE_INTERNAL_TOKEN: token } as Env;
}

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterAll(() => fetchMock.deactivate());

describe("edge archive service authentication", () => {
  it("injects only the configured token on Ops admin archive reads", async () => {
    let seenHeaders: Record<string, string> | undefined;
    fetchMock.get(ARCHIVE).intercept({ path: "/admin/archive-queue?limit=50&offset=0" }).reply(200, (opts) => {
      seenHeaders = opts.headers as Record<string, string>;
      return JSON.stringify({
        items: [], total: 0, limit: 50, offset: 0,
        summary: { received: 0, persisted: 0, retrying: 0, rejected: 0, oldestUnresolvedAt: null },
      });
    }, { headers: { "content-type": "application/json" } });

    const response = await createApp().fetch(new Request("http://edge/ops/api/admin/archive-queue?limit=50&offset=0", {
      headers: { "x-archive-internal": "client-forged-token" },
    }), archiveEnv());

    expect(response.status).toBe(200);
    expect(seenHeaders?.["x-archive-internal"]).toBe(INTERNAL_TOKEN);
  });


});
