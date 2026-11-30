import { describe, expect, it } from "vitest";
import {
  batteryAllowsNewWork,
  batteryCrossedBelowMinimum,
  heartbeatIsFresh,
  PRESENCE_HEARTBEAT_TTL_MS,
  RUNNER_MIN_BATTERY_PERCENT,
  runnerNewWorkEligibility,
  runnerPresence,
  runnerRiskCrossings,
} from "../src/index.js";

const now = 1_700_000_000_000;
const center = { latitude: 6.4541, longitude: 3.3947 };
const location = { ...center, accuracyMeters: 10, observedAt: now };
const fence = { center, radiusMeters: 750 };
const eligibleInput = {
  now,
  location,
  fence,
  heartbeatAt: now,
  batteryPercent: 100,
  activeRunCount: 0,
};

describe("Runner Presence and new-work eligibility", () => {
  it("accepts heartbeat evidence at the freshness boundary and rejects missing, future, and stale evidence", () => {
    expect(PRESENCE_HEARTBEAT_TTL_MS).toBe(60_000);
    expect(heartbeatIsFresh(now, now)).toBe(true);
    expect(heartbeatIsFresh(now - PRESENCE_HEARTBEAT_TTL_MS, now)).toBe(true);
    expect(heartbeatIsFresh(now - PRESENCE_HEARTBEAT_TTL_MS - 1, now)).toBe(false);
    expect(heartbeatIsFresh(undefined, now)).toBe(false);
    expect(heartbeatIsFresh(now + 1, now)).toBe(false);
    expect(heartbeatIsFresh(1.5, now)).toBe(false);
    expect(heartbeatIsFresh(now, Number.NaN)).toBe(false);
  });

  it("requires both fresh in-fence GPS and a fresh heartbeat for Presence", () => {
    expect(runnerPresence(eligibleInput)).toEqual({ present: true, reasons: [] });
    expect(runnerPresence({ ...eligibleInput, location: undefined })).toEqual({
      present: false,
      reasons: ["location-required"],
    });
    expect(runnerPresence({ ...eligibleInput, heartbeatAt: now - PRESENCE_HEARTBEAT_TTL_MS - 1 })).toEqual({
      present: false,
      reasons: ["heartbeat-not-fresh"],
    });
    expect(runnerPresence({
      ...eligibleInput,
      location: { ...location, latitude: center.latitude + 0.01 },
      heartbeatAt: undefined,
    })).toEqual({ present: false, reasons: ["location-outside", "heartbeat-required"] });
  });

  it("fails closed for every missing new-work input and reports all independent refusals", () => {
    expect(runnerNewWorkEligibility({ now })).toEqual({
      eligible: false,
      reasons: [
        "location-required",
        "heartbeat-required",
        "battery-required",
        "active-run-required",
      ],
    });
    expect(runnerNewWorkEligibility(eligibleInput)).toEqual({ eligible: true, reasons: [] });
  });

  it("allows exactly 50% battery and rejects lower, invalid, or missing readings", () => {
    expect(RUNNER_MIN_BATTERY_PERCENT).toBe(50);
    expect(batteryAllowsNewWork(50)).toBe(true);
    expect(batteryAllowsNewWork(49.999)).toBe(false);
    expect(batteryAllowsNewWork(undefined)).toBe(false);
    expect(batteryAllowsNewWork(Number.NaN)).toBe(false);
    expect(batteryAllowsNewWork(-1)).toBe(false);
    expect(batteryAllowsNewWork(101)).toBe(false);
    expect(runnerNewWorkEligibility({ ...eligibleInput, batteryPercent: 50 })).toEqual({ eligible: true, reasons: [] });
    expect(runnerNewWorkEligibility({ ...eligibleInput, batteryPercent: 49 })).toMatchObject({
      eligible: false,
      reasons: ["battery-too-low"],
    });
  });

  it("allows no active Run, blocks one or more, and fails closed on an unknown count", () => {
    expect(runnerNewWorkEligibility({ ...eligibleInput, activeRunCount: 1 })).toMatchObject({
      eligible: false,
      reasons: ["active-run"],
    });
    expect(runnerNewWorkEligibility({ ...eligibleInput, activeRunCount: 2 })).toMatchObject({
      eligible: false,
      reasons: ["active-run"],
    });
    for (const activeRunCount of [undefined, -1, 0.5, Number.NaN]) {
      expect(runnerNewWorkEligibility({ ...eligibleInput, activeRunCount })).toMatchObject({
        eligible: false,
        reasons: ["active-run-required"],
      });
    }
  });
});

describe("assigned-Run risk crossings", () => {
  it("detects only a crossing from at least 50% to below 50%", () => {
    expect(batteryCrossedBelowMinimum(50, 49)).toBe(true);
    expect(batteryCrossedBelowMinimum(51, 50)).toBe(false);
    expect(batteryCrossedBelowMinimum(49, 48)).toBe(false);
    expect(batteryCrossedBelowMinimum(undefined, 49)).toBe(false);
    expect(batteryCrossedBelowMinimum(51, undefined)).toBe(false);
    expect(batteryCrossedBelowMinimum(51, 50)).toBe(false);
  });

  it("returns Presence-loss and battery crossings together, each at most once", () => {
    expect(runnerRiskCrossings(
      { present: true, batteryPercent: 60 },
      { present: false, batteryPercent: 40 },
    )).toEqual(["presence-lost", "battery-low"]);
    expect(runnerRiskCrossings(
      { present: false, batteryPercent: 40 },
      { present: false, batteryPercent: 30 },
    )).toEqual([]);
  });

  it("deduplicates risks already raised even if later telemetry flaps across a threshold", () => {
    expect(runnerRiskCrossings(
      { present: true, batteryPercent: 60 },
      { present: false, batteryPercent: 40 },
      ["presence-lost", "battery-low", "battery-low"],
    )).toEqual([]);
    expect(runnerRiskCrossings(
      { present: true, batteryPercent: 60 },
      { present: false, batteryPercent: 60 },
      ["presence-lost"],
    )).toEqual([]);
    expect(runnerRiskCrossings(
      { present: false, batteryPercent: 60 },
      { present: true, batteryPercent: 60 },
    )).toEqual([]);
  });
});
