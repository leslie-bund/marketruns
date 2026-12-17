export interface BiometricServerOptions {
  logScores?: boolean;
  livenessThreshold?: number;
  diagnostics?: boolean;
}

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
