import { describe, expect, it } from "vitest";
import { BiometricServiceError, NodeBiometricFaceVerifier, createLocalFaceVerifier } from "../src/face-verifier.js";
import type { Env } from "../src/env.js";

const embedding: number[] = Array.from({ length: 512 }, (_, i) => i === 0 ? 1 : 0);
function mockBiometrics(handler: (input: string | URL | Request, init?: RequestInit) => Promise<Response>) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith("/healthz")) return Response.json({ ok: true, service: "market-runs-biometrics" });
    return handler(input, init);
  }) as typeof fetch;
}
describe("NodeBiometricFaceVerifier", () => {
  it("uses bearer auth for single-frame liveness and deterministic embedding", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetchImpl = mockBiometrics(async (input, init) => {
      calls.push({ url: String(input), init }); return Response.json({ embedding, liveness: { live: true, confidence: 0.9 }, modelVersion: "fake-onnx-v1" });
    });
    const verifier = new NodeBiometricFaceVerifier("http://biometrics:8791", "private-token", 1000, fetchImpl, 60_000, "identity-request-test");
    const result = await verifier.analyze(new Uint8Array([1]));
    expect(result.modelVersion).toBe("fake-onnx-v1"); expect(calls[0]?.url).toBe("http://biometrics:8791/v1/face/analyze");
    expect((calls[0]?.init?.headers as Record<string, string>).authorization).toBe("Bearer private-token");
    expect((calls[0]?.init?.headers as Record<string, string>)["x-request-id"]).toBe("identity-request-test");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ image: "AQ==" });
  });
  it("does not send captures for inference while the service is unavailable", async () => {
    let inferenceCalls = 0;
    const fetchImpl = (async () => Response.json({ ok: false, service: "market-runs-biometrics" }, { status: 503 })) as typeof fetch;
    const verifier = new NodeBiometricFaceVerifier("http://private", "token", 1000, async (input, init) => {
      if (String(input).endsWith("/healthz")) return fetchImpl(input, init);
      inferenceCalls += 1; return Response.json({});
    });
    await expect(verifier.analyze(new Uint8Array([1]))).rejects.toMatchObject({ status: 503, code: "identity-unavailable" });
    expect(inferenceCalls).toBe(0);
  });
  it("fails closed on liveness rejection and invalid model output", async () => {
    const rejecting = new NodeBiometricFaceVerifier("http://private", "token", 1000,
      mockBiometrics(async () => Response.json({ error: "liveness-failed" }, { status: 422 })));
    await expect(rejecting.analyze(new Uint8Array([1]))).rejects.toBeInstanceOf(BiometricServiceError);
    const malformed = new NodeBiometricFaceVerifier("http://private", "token", 1000,
      mockBiometrics(async () => Response.json({ embedding: [1], liveness: { live: true } })));
    await expect(malformed.analyze(new Uint8Array([1]))).rejects.toMatchObject({ code: "bad-identity-response" });
  });
  it("prepares enrollment from one normalized image and rejects non-finite embeddings", async () => {
    const normalized = new Uint8Array([1, 2, 3]);
    const valid = new NodeBiometricFaceVerifier("http://private", "token", 1000, mockBiometrics(async () => Response.json({
      embedding, modelVersion: "fake-onnx-v1", image: Buffer.from(normalized).toString("base64"),
    })));
    const prepared = await valid.prepareEnrollment(new Uint8Array([9]));
    expect(prepared.image).toEqual(normalized); expect(prepared.embedding).toEqual(embedding);
    const invalidValues = [...embedding]; invalidValues[4] = Number.POSITIVE_INFINITY;
    const invalid = new NodeBiometricFaceVerifier("http://private", "token", 1000, mockBiometrics(async () => Response.json({
      embedding: invalidValues, modelVersion: "fake-onnx-v1", image: Buffer.from(normalized).toString("base64"),
    })));
    await expect(invalid.prepareEnrollment(new Uint8Array([9]))).rejects.toMatchObject({ code: "bad-identity-response" });
  });
  it("inspects enrollment and authentication inputs over the private correlated route", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetchImpl = mockBiometrics(async (input, init) => {
      calls.push({ url: String(input), init });
      return Response.json({
        enrollment: { embedding, liveness: null, modelVersion: "fake-onnx-v1", arcfaceInput: "ZW5yb2xs", livenessInput: null, livenessThreshold: null },
        authentication: { embedding, liveness: { live: true, confidence: 0.9, reason: null }, modelVersion: "fake-onnx-v1",
          arcfaceInput: "YXV0aA==", livenessInput: "bGl2ZQ==", livenessThreshold: 0.8 },
      });
    });
    const verifier = new NodeBiometricFaceVerifier("http://private", "token", 1000, fetchImpl, 60_000, "diagnostic-request");
    const result = await verifier.diagnose(new Uint8Array([1]), new Uint8Array([2]));
    expect(result.authentication.livenessInput).toBe("bGl2ZQ==");
    expect(calls[0]?.url).toBe("http://private/v1/face/diagnostics");
    expect((calls[0]?.init?.headers as Record<string, string>)["x-request-id"]).toBe("diagnostic-request");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ enrollmentImage: "AQ==", authenticationImage: "Ag==" });
    const invalid = new NodeBiometricFaceVerifier("http://private", "token", 1000,
      mockBiometrics(async () => Response.json({ enrollment: {}, authentication: {} })));
    await expect(invalid.diagnose(new Uint8Array([1]), new Uint8Array([2]))).rejects.toMatchObject({ code: "bad-identity-response" });
  });
  it("requires explicit service configuration outside the dev stub", () => {
    expect(() => createLocalFaceVerifier({ FACE_VERIFIER: "hybrid" } as Env)).toThrow(/BIOMETRICS_SERVICE_URL/);
  });
});
