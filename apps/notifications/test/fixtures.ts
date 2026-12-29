import type { ParticipantCapability, RunnerRiskAlert } from "@market-runs/proto";
import type { NotificationScheduleSnapshot } from "../src/scheduler.js";

export const NOW = 1_800_000_000_000;

export function sellerSuspension(): ParticipantCapability {
  return {
    participantId: "seller:1",
    capability: "seller",
    admission: "admitted",
    suspendedAt: NOW,
    suspendedBy: "ops:admin",
    suspensionReason: "private internal review reason",
    createdAt: NOW - 10_000,
    updatedAt: NOW,
  };
}

export function runnerRiskAlert(): RunnerRiskAlert {
  return { id: "risk:1", runId: "run:1", runnerId: "runner:1", kind: "battery-below-50", observedAt: NOW };
}

export function emptyScheduleSnapshot(): NotificationScheduleSnapshot {
  return {
    operatorIds: [],
    mobilityVerifications: [],
    reservedGoodsClearances: [],
    scales: [],
    scaleRecipientIds: {},
    sellerSuspensions: [],
  };
}
