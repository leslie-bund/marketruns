import {
  validateLocationWithinFence,
  type GeoFence,
  type LocationFix,
  type LocationRefusalCode,
} from "./geofence.js";

export const PRESENCE_HEARTBEAT_TTL_MS = 60_000;
export const RUNNER_MIN_BATTERY_PERCENT = 50;

export type PresenceRefusalCode = LocationRefusalCode | "heartbeat-required" | "heartbeat-not-fresh";
export type RunnerNewWorkRefusalCode =
  | PresenceRefusalCode
  | "battery-required"
  | "battery-invalid"
  | "battery-too-low"
  | "active-run-required"
  | "active-run";

export interface RunnerPresenceInput {
  now: number;
  location?: LocationFix | null | undefined;
  fence?: GeoFence | null | undefined;
  heartbeatAt?: number | null | undefined;
}

export interface RunnerNewWorkInput extends RunnerPresenceInput {
  batteryPercent?: number | null | undefined;
  activeRunCount?: number | null | undefined;
}

export type RunnerRiskKind = "presence-lost" | "battery-low";

export interface RunnerRiskSnapshot {
  present: boolean;
  batteryPercent?: number | null;
}

export function heartbeatIsFresh(heartbeatAt: number | null | undefined, now: number): boolean {
  return Number.isSafeInteger(now) && Number.isSafeInteger(heartbeatAt) &&
    heartbeatAt! >= 0 && heartbeatAt! <= now && now - heartbeatAt! <= PRESENCE_HEARTBEAT_TTL_MS;
}

export function batteryAllowsNewWork(batteryPercent: number | null | undefined): boolean {
  return typeof batteryPercent === "number" && Number.isFinite(batteryPercent) &&
    batteryPercent >= RUNNER_MIN_BATTERY_PERCENT && batteryPercent <= 100;
}

export function batteryCrossedBelowMinimum(
  previousPercent: number | null | undefined,
  currentPercent: number | null | undefined,
): boolean {
  return batteryAllowsNewWork(previousPercent) && typeof currentPercent === "number" &&
    Number.isFinite(currentPercent) && currentPercent >= 0 && currentPercent < RUNNER_MIN_BATTERY_PERCENT;
}

export function runnerPresence(input: RunnerPresenceInput): { present: boolean; reasons: PresenceRefusalCode[] } {
  const reasons: PresenceRefusalCode[] = [];
  const location = validateLocationWithinFence(input.location, input.fence, input.now);
  if (!location.ok) reasons.push(location.code);
  if (input.heartbeatAt === null || input.heartbeatAt === undefined) reasons.push("heartbeat-required");
  else if (!heartbeatIsFresh(input.heartbeatAt, input.now)) reasons.push("heartbeat-not-fresh");
  return { present: reasons.length === 0, reasons };
}

export function runnerNewWorkEligibility(
  input: RunnerNewWorkInput,
): { eligible: boolean; reasons: RunnerNewWorkRefusalCode[] } {
  const reasons: RunnerNewWorkRefusalCode[] = [...runnerPresence(input).reasons];
  if (input.batteryPercent === null || input.batteryPercent === undefined) reasons.push("battery-required");
  else if (typeof input.batteryPercent !== "number" || !Number.isFinite(input.batteryPercent) ||
    input.batteryPercent < 0 || input.batteryPercent > 100) reasons.push("battery-invalid");
  else if (!batteryAllowsNewWork(input.batteryPercent)) reasons.push("battery-too-low");
  if (!Number.isSafeInteger(input.activeRunCount) || input.activeRunCount! < 0) reasons.push("active-run-required");
  else if (input.activeRunCount! > 0) reasons.push("active-run");
  return { eligible: reasons.length === 0, reasons };
}

export function runnerRiskCrossings(
  previous: RunnerRiskSnapshot,
  current: RunnerRiskSnapshot,
  alreadyRaised: readonly RunnerRiskKind[] = [],
): RunnerRiskKind[] {
  const risks: RunnerRiskKind[] = [];
  if (previous.present && !current.present && !alreadyRaised.includes("presence-lost")) risks.push("presence-lost");
  if (batteryCrossedBelowMinimum(previous.batteryPercent, current.batteryPercent) &&
    !alreadyRaised.includes("battery-low")) risks.push("battery-low");
  return risks;
}
