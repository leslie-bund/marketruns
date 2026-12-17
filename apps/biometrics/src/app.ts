import { randomUUID, timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { EmbeddingOutputError } from "./capture.js";
import type { BiometricServerOptions } from "./config.js";
import type { BiometricModel } from "./model.js";
import { faceRoutes } from "./routes/face.js";
import { healthRoutes } from "./routes/health.js";

const MAX_BODY_BYTES = 96 * 1024 * 1024;
const capturePaths = new Set(["/v1/face/analyze", "/v1/face/embed", "/v1/face/diagnostics"]);

declare module "fastify" {
  interface FastifyRequest {
    biometricRequestId: string;
    biometricStartedAt: number;
  }
}

function authorized(header: string | undefined, token: string): boolean {
  const actual = Buffer.from(header ?? "");
  const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function requestId(header: string | string[] | undefined): string {
  const value = Array.isArray(header) ? header[0] : header;
  return value && /^[A-Za-z0-9._:-]{1,64}$/.test(value) ? value : randomUUID();
}

function escapeJson(payload: string): string {
  return payload
    .replaceAll("&", "\\u0026")
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

export function createBiometricServer(
  model: BiometricModel,
  internalToken: string,
  options: BiometricServerOptions = {},
): FastifyInstance {
  if (internalToken.length < 32) throw new Error("BIOMETRICS_INTERNAL_TOKEN must contain at least 32 characters");
  const app = Fastify({ bodyLimit: MAX_BODY_BYTES, exposeHeadRoutes: false });

  app.addHook("onRequest", async (request, reply) => {
    request.biometricRequestId = requestId(request.headers["x-request-id"]);
    request.biometricStartedAt = Date.now();
    reply.header("x-request-id", request.biometricRequestId);
    reply.header("x-content-type-options", "nosniff");
    if (request.method === "GET" && request.raw.url === "/healthz") return;
    if (!authorized(request.headers.authorization, internalToken)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });

  app.addHook("onSend", async (_request, reply, payload) => {
    if (typeof payload === "string" && String(reply.getHeader("content-type")).includes("application/json")) {
      return escapeJson(payload);
    }
    return payload;
  });

  app.addHook("onResponse", async (request, reply) => {
    const path = request.raw.url ?? request.url;
    if (request.method !== "POST" || !capturePaths.has(path)) return;
    console.log(JSON.stringify({
      event: "biometrics.request",
      requestId: request.biometricRequestId,
      method: request.method,
      path,
      status: reply.statusCode,
      ms: Date.now() - request.biometricStartedAt,
    }));
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof EmbeddingOutputError) {
      return reply.code(502).send({ error: "invalid-model-output" });
    }
    return reply.code(400).send({
      error: "invalid-request",
      message: error instanceof Error ? error.message : "invalid capture",
    });
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: "not-found" }));

  healthRoutes(app, model);
  faceRoutes(app, model, options);
  return app;
}
