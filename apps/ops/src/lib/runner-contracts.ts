import type { RunnerContractRecord } from "../components/logistics/configuration-types";

export type RunnerContractStatus = "active" | "scheduled" | "expired" | "inactive";

export function runnerContractStatus(contract: RunnerContractRecord, now: number): RunnerContractStatus {
  if (contract.enabled === false) return "inactive";
  if (contract.effectiveFrom !== undefined && contract.effectiveFrom > now) return "scheduled";
  if (contract.effectiveTo != null && contract.effectiveTo <= now) return "expired";
  return contract.active ? "active" : "inactive";
}

export function normalizedSecondMileRate(contract: RunnerContractRecord): number | null {
  if (contract.leg !== "second-mile" || !contract.rate) return null;
  return contract.rate.amountKobo / (contract.rate.weightAmount * contract.rate.weightUnitKg * contract.rate.distanceKm);
}
