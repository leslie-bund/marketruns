import type { FastifyInstance, FastifyReply } from "fastify";
import sharp from "sharp";
import { z } from "zod";
import { assertValidEmbedding, decodeCapture } from "../capture.js";
import type { BiometricServerOptions } from "../config.js";
import { logLivenessScore } from "../diagnostics.js";
import type { BiometricModel } from "../model.js";

const ImageSchema = z.object({ image: z.string().min(1) });
const DiagnosticsSchema = z.object({
  enrollmentImage: z.string().min(1),
  authenticationImage: z.string().min(1),
});

function invalidInput(reply: FastifyReply, issues?: z.ZodIssue[]) {
  return reply.code(400).send({ error: "invalid-request", ...(issues ? { issues } : {}) });
}

export function faceRoutes(
  app: FastifyInstance,
  model: BiometricModel,
  options: BiometricServerOptions,
): void {
  app.post("/v1/face/embed", async (request, reply) => {
    const input = ImageSchema.safeParse(request.body);
    if (!input.success) return invalidInput(reply, input.error.issues);

    const normalized = await sharp(decodeCapture(input.data.image)).rotate().jpeg({ quality: 90 }).toBuffer();
    const embedding = await model.embed(normalized);
    assertValidEmbedding(embedding);
    return reply.send({
      embedding: Array.from(embedding),
      modelVersion: model.modelVersion,
      image: normalized.toString("base64"),
    });
  });

  app.post("/v1/face/analyze", async (request, reply) => {
    const input = ImageSchema.safeParse(request.body);
    if (!input.success) return invalidInput(reply, input.error.issues);

    const image = decodeCapture(input.data.image);
    const liveness = await model.liveness([image]);
    logLivenessScore(model, liveness, request.biometricRequestId, options);
    if (!liveness.live) {
      return reply.code(422).send({ error: "liveness-failed", reason: liveness.reason ?? "not-live" });
    }
    const embedding = await model.embed(image);
    assertValidEmbedding(embedding);
    return reply.send({ embedding: Array.from(embedding), liveness, modelVersion: model.modelVersion });
  });

  app.post("/v1/face/diagnostics", async (request, reply) => {
    if (!options.diagnostics) return reply.code(404).send({ error: "not-found" });
    if (!model.inspect) return reply.code(503).send({ error: "diagnostics-unavailable" });
    const input = DiagnosticsSchema.safeParse(request.body);
    if (!input.success) return invalidInput(reply);

    const inspect = model.inspect.bind(model);
    const [enrollment, authentication] = await Promise.all([
      inspect(decodeCapture(input.data.enrollmentImage), false),
      inspect(decodeCapture(input.data.authenticationImage), true),
    ]);
    if (authentication.liveness) {
      logLivenessScore(model, authentication.liveness, request.biometricRequestId, options);
    }
    return reply.send({ enrollment, authentication });
  });
}
