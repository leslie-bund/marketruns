import type { BiometricModel, LivenessVerdict } from "./model.js";
import type { BiometricServerOptions } from "./config.js";

function diagnosticNumber(value: number | undefined): number | null {
  return value !== undefined && Number.isFinite(value) ? Number(value.toFixed(4)) : null;
}

export function logLivenessScore(
  model: BiometricModel,
  liveness: LivenessVerdict,
  requestId: string,
  options: BiometricServerOptions,
): void {
  if (!options.logScores) return;
  const score = diagnosticNumber(liveness.confidence);
  const threshold = diagnosticNumber(options.livenessThreshold);
  console.log(JSON.stringify({
    event: "biometrics.liveness.score",
    requestId,
    modelVersion: model.modelVersion,
    score,
    threshold,
    scoreMinusThreshold: score !== null && threshold !== null ? diagnosticNumber(score - threshold) : null,
    comparison: ">=",
    frames: 1,
    outcome: liveness.live ? "pass" : "fail",
    reason: liveness.reason,
  }));
}
