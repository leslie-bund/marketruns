import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/config/env.js";
import { requireOpsFinance, type OpsRole } from "../src/ops-console/auth.js";
import { bindings } from "./helpers.js";

function responseFor(role: OpsRole): Promise<Response> {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", async (c, next) => {
    c.set("opsIdentity", { id: "actor", email: "actor@example.com", name: "Actor", role, mustChangePassword: false });
    await next();
  });
  app.get("/", requireOpsFinance(), (c) => c.json({ ok: true }));
  return app.fetch(new Request("http://ops/"), bindings);
}

describe("Ops finance role", () => {
  it("permits finance and admin without granting general operator mutations", async () => {
    expect((await responseFor("finance")).status).toBe(200);
    expect((await responseFor("admin")).status).toBe(200);
    expect((await responseFor("operator")).status).toBe(403);
    expect((await responseFor("viewer")).status).toBe(403);
  });
});
