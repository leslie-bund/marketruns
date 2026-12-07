import { randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import sharp from "sharp";

export interface LivenessVerdict { live: boolean; confidence: number; reason: string | null }
export interface BiometricInspection {
  embedding: number[]; liveness: LivenessVerdict | null; modelVersion: string;
  arcfaceInput: string; livenessInput: string | null; livenessThreshold: number | null;
}
export interface BiometricModel {
  readonly modelVersion: string;
  warm(): Promise<void>;
  embed(image: Buffer): Promise<Float32Array>;
  liveness(frames: Buffer[]): Promise<LivenessVerdict>;
  inspect?(image: Buffer, withLiveness: boolean): Promise<BiometricInspection>;
}
export interface BiometricHandlerOptions { logScores?: boolean; livenessThreshold?: number; diagnostics?: boolean }

export function biometricDiagnosticsEnabled(environment: string | undefined, selector: string | undefined): boolean {
  if (selector !== "true") return false;
  if (environment === "production") throw new Error("BIOMETRICS_DIAGNOSTICS cannot be enabled in production");
  return ["development", "test", "staging"].includes(environment ?? "development");
}

export function biometricScoreLoggingEnabled(environment: string | undefined, selector: string | undefined): boolean {
  if (selector !== "true") return false;
  if (environment === "production") throw new Error("BIOMETRICS_LOG_SCORES cannot be enabled in production");
  return ["development", "test", "staging"].includes(environment ?? "development");
}

function diagnosticNumber(value: number | undefined): number | null {
  return value !== undefined && Number.isFinite(value) ? Number(value.toFixed(4)) : null;
}
const AnalyzeSchema = z.object({ image: z.string().min(1) });
const MAX_BODY_BYTES = 96 * 1024 * 1024;

function authorized(header: string | undefined, token: string): boolean {
  const actual = Buffer.from(header ?? ""); const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
function response(res: ServerResponse, status: number, body: unknown, requestId: string): void {
  const data = JSON.stringify(body)
    .replaceAll("&", "\\u0026")
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
  res.writeHead(status, { "content-type": "application/json", "x-content-type-options": "nosniff", "x-request-id": requestId, "content-length": Buffer.byteLength(data) });
  res.end(data);
}
async function body(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk); size += bytes.length;
    if (size > MAX_BODY_BYTES) throw new Error("capture payload too large");
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function decode(value: string): Buffer {
  const bytes = Buffer.from(value, "base64");
  if (bytes.length === 0 || bytes.length > 8 * 1024 * 1024 || bytes.toString("base64") !== value) throw new Error("invalid base64 capture");
  return bytes;
}
export function createBiometricHandler(model: BiometricModel, internalToken: string, options: BiometricHandlerOptions = {}) {
  if (internalToken.length < 32) throw new Error("BIOMETRICS_INTERNAL_TOKEN must contain at least 32 characters");
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const started = Date.now();
    const inboundId = req.headers["x-request-id"];
    const rawId = Array.isArray(inboundId) ? inboundId[0] : inboundId;
    const requestId = rawId && /^[A-Za-z0-9._:-]{1,64}$/.test(rawId) ? rawId : randomUUID();
    const capture = req.method === "POST" && (req.url === "/v1/face/analyze" || req.url === "/v1/face/embed" || req.url === "/v1/face/diagnostics");
    let status = 500;
    const respond = (code: number, body: unknown): void => { status = code; response(res, code, body, requestId); };
    try {
      if (req.method === "GET" && req.url === "/healthz") {
        try {
          await model.warm();
          return respond(200, { ok: true, service: "market-runs-biometrics", modelVersion: model.modelVersion });
        } catch {
          return respond(503, { ok: false, service: "market-runs-biometrics", modelVersion: model.modelVersion });
        }
      }
      if (!authorized(req.headers.authorization, internalToken)) return respond(401, { error: "unauthorized" });
      if (req.method === "POST" && req.url === "/v1/face/diagnostics") {
        if (!options.diagnostics) return respond(404, { error: "not-found" });
        if (!model.inspect) return respond(503, { error: "diagnostics-unavailable" });
        const input = z.object({ enrollmentImage: z.string().min(1), authenticationImage: z.string().min(1) }).safeParse(await body(req));
        if (!input.success) return respond(400, { error: "invalid-request" });
        const [enrollment, authentication] = await Promise.all([
          model.inspect(decode(input.data.enrollmentImage), false), model.inspect(decode(input.data.authenticationImage), true),
        ]);
        if (options.logScores && authentication.liveness) {
          const score = diagnosticNumber(authentication.liveness.confidence); const threshold = diagnosticNumber(options.livenessThreshold);
          console.log(JSON.stringify({
            event: "biometrics.liveness.score", requestId, modelVersion: model.modelVersion,
            score, threshold, scoreMinusThreshold: score !== null && threshold !== null ? diagnosticNumber(score - threshold) : null,
            comparison: ">=", frames: 1, outcome: authentication.liveness.live ? "pass" : "fail", reason: authentication.liveness.reason,
          }));
        }
        return respond(200, { enrollment, authentication });
      }
      if (req.method !== "POST" || (req.url !== "/v1/face/analyze" && req.url !== "/v1/face/embed")) return respond(404, { error: "not-found" });
      const inputBody = await body(req);
      if (req.url === "/v1/face/embed") {
        const input = z.object({ image: z.string().min(1) }).safeParse(inputBody);
        if (!input.success) return respond(400, { error: "invalid-request" });
        // Re-encode without metadata, then embed and return those exact bytes. Identity binds
        // the returned image hash to the vendor submission and the single retained enrollment selfie.
        const normalized = await sharp(decode(input.data.image)).rotate().jpeg({ quality: 90 }).toBuffer();
        const embedding = await model.embed(normalized);
        if (embedding.length !== 512 || [...embedding].some((v) => !Number.isFinite(v))) return respond(502, { error: "invalid-model-output" });
        return respond(200, { embedding: Array.from(embedding), modelVersion: model.modelVersion, image: normalized.toString("base64") });
      }
      const parsed = AnalyzeSchema.safeParse(inputBody);
      if (!parsed.success) return respond(400, { error: "invalid-request", issues: parsed.error.issues });
      const image = decode(parsed.data.image);
      const liveness = await model.liveness([image]);
      if (options.logScores) {
        const score = diagnosticNumber(liveness.confidence); const threshold = diagnosticNumber(options.livenessThreshold);
        console.log(JSON.stringify({
          event: "biometrics.liveness.score", requestId, modelVersion: model.modelVersion,
          score, threshold, scoreMinusThreshold: score !== null && threshold !== null ? diagnosticNumber(score - threshold) : null,
          comparison: ">=", frames: 1, outcome: liveness.live ? "pass" : "fail", reason: liveness.reason,
        }));
      }
      if (!liveness.live) return respond(422, { error: "liveness-failed", reason: liveness.reason ?? "not-live" });
      const embedding = await model.embed(image);
      if (embedding.length !== 512 || [...embedding].some((v) => !Number.isFinite(v))) return respond(502, { error: "invalid-model-output" });
      return respond(200, { embedding: Array.from(embedding), liveness, modelVersion: model.modelVersion });
    } catch (error) {
      return respond(400, { error: "invalid-request", message: error instanceof Error ? error.message : "invalid capture" });
    } finally {
      if (capture) console.log(JSON.stringify({
        event: "biometrics.request", requestId, method: req.method, path: req.url, status, ms: Date.now() - started,
      }));
    }
  };
}
