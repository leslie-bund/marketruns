import { createServer } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { createBiometricHandler, type BiometricModel } from "../src/service.js";

const token = "test-private-token-at-least-32-characters";
const image = Buffer.alloc(64, 7).toString("base64");
class FakeModel implements BiometricModel {
  readonly modelVersion = "fake-onnx-v1";
  embedCalls = 0; livenessCalls = 0; warmCalls = 0; embeddedImage: Buffer | null = null;
  constructor(private live = true, private invalidEmbedding = false) {}
  async warm() { this.warmCalls++; }
  async embed(image: Buffer) {
    this.embedCalls++; this.embeddedImage = image;
    const values = Float32Array.from({ length: 512 }, (_, i) => i === 0 ? 1 : 0);
    if (this.invalidEmbedding) values[4] = Number.NaN;
    return values;
  }
  async liveness() { this.livenessCalls++; return { live: this.live, confidence: 0.99, reason: this.live ? null : "fake-spoof" }; }
}
const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r)))); });
async function setup(model: BiometricModel, endpoint: "analyze" | "embed" = "analyze") {
  const server = createServer(createBiometricHandler(model, token)); servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address(); if (!address || typeof address === "string") throw new Error("no port");
  const origin = `http://127.0.0.1:${address.port}`;
  const call = async (body: unknown, auth = token) => fetch(`${origin}/v1/face/${endpoint}`, {
    method: "POST", headers: { authorization: `Bearer ${auth}`, "content-type": "application/json", "x-request-id": "biometrics-test-request" }, body: JSON.stringify(body),
  });
  return Object.assign(call, { health: () => fetch(`${origin}/healthz`) });
}
describe("private biometric service", () => {
  it("logs correlated request metadata without capture or credential content", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const model = new FakeModel(); const call = await setup(model);
      const response = await call({ image });
      expect(response.status).toBe(200);
      expect(response.headers.get("x-request-id")).toBe("biometrics-test-request");
      expect(log).toHaveBeenCalledTimes(1);
      const entry = String(log.mock.calls[0]?.[0]);
      expect(JSON.parse(entry)).toMatchObject({
        event: "biometrics.request", requestId: "biometrics-test-request",
        method: "POST", path: "/v1/face/analyze", status: 200,
      });
      expect(typeof JSON.parse(entry).ms).toBe("number");
      for (const sensitive of [token, image, "fake-onnx-v1", "embedding"]) expect(entry).not.toContain(sensitive);
      await call.health();
      expect(log).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
    }
  });

  it("requires the private token and runs single-frame liveness before deterministic embedding", async () => {
    const model = new FakeModel(); const call = await setup(model);
    expect((await call({ image }, "wrong")).status).toBe(401);
    const res = await call({ image }); expect(res.status).toBe(200);
    const body = await res.json(); expect(body.embedding).toHaveLength(512); expect(body.modelVersion).toBe("fake-onnx-v1");
    expect(model.embedCalls).toBe(1); expect(model.livenessCalls).toBe(1);
  });
  it("fails closed on spoof and invalid job shapes", async () => {
    const model = new FakeModel(false); const call = await setup(model);
    expect((await call({ image })).status).toBe(422); expect(model.embedCalls).toBe(0);
    expect((await call({})).status).toBe(400);
  });
  it("loads configured models for health checks and reports loading failures", async () => {
    const ready = new FakeModel(); const readyCall = await setup(ready);
    expect((await readyCall.health()).status).toBe(200); expect(ready.warmCalls).toBe(1);
    const unavailable = new FakeModel(); unavailable.warm = async () => { throw new Error("model unavailable"); };
    const unavailableCall = await setup(unavailable);
    const response = await unavailableCall.health(); expect(response.status).toBe(503);
    expect((await response.json()).ok).toBe(false);
  });
  it("embed-only enrollment strips EXIF, embeds the returned bytes, and skips local liveness", async () => {
    const original = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 20, g: 40, b: 60 } } })
      .jpeg().withExif({ IFD0: { Copyright: "remove-me" } }).toBuffer();
    const model = new FakeModel(); const call = await setup(model, "embed");
    const res = await call({ image: original.toString("base64") }); expect(res.status).toBe(200);
    const body = await res.json(); const normalized = Buffer.from(body.image, "base64");
    expect((await sharp(normalized).metadata()).exif).toBeUndefined();
    expect(model.embeddedImage).toEqual(normalized); expect(model.livenessCalls).toBe(0);
  });
  it("neutralizes HTML-significant response data and prevents content sniffing", async () => {
    const model = new FakeModel(false);
    model.liveness = async () => ({ live: false, confidence: 0, reason: "<script>alert(1)</script>&" });
    const call = await setup(model);
    const res = await call({ image });
    expect(res.status).toBe(422);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const raw = await res.text();
    expect(raw).toContain("\\u003cscript\\u003e");
    expect(raw).toContain("\\u0026");
    expect(raw).not.toContain("<script>");
  });
  it("rejects non-finite embedding output on the enrollment-only endpoint", async () => {
    const model = new FakeModel(true, true); const call = await setup(model, "embed");
    const original = await sharp({ create: { width: 1, height: 1, channels: 3, background: { r: 0, g: 0, b: 0 } } }).jpeg().toBuffer();
    const res = await call({ image: original.toString("base64") }); expect(res.status).toBe(502);
    expect(model.livenessCalls).toBe(0);
  });
});
