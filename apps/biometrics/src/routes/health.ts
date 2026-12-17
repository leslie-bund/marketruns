import type { FastifyInstance } from "fastify";
import type { BiometricModel } from "../model.js";

export function healthRoutes(app: FastifyInstance, model: BiometricModel): void {
  app.get("/healthz", async (_request, reply) => {
    try {
      await model.warm();
      return reply.send({ ok: true, service: "market-runs-biometrics", modelVersion: model.modelVersion });
    } catch {
      return reply.code(503).send({ ok: false, service: "market-runs-biometrics", modelVersion: model.modelVersion });
    }
  });
}
