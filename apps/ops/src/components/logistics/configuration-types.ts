import type { LogisticsLegKind, RunnerChannel } from "./types";

export interface SellerOption {
  id: string;
  storeId: string;
  storeName: string;
  marketId: string;
}

export interface RunnerOption {
  id: string;
  poolId: string;
  poolName: string;
  marketId: string;
}

export interface BagCategoryConfiguration {
  id: string;
  version: number;
  name: string;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  maxWeightKg: number;
  referenceWeightKg: number;
  svgRef: string;
  active: boolean;
}

export interface RunnerContractConfiguration {
  id: string;
  runnerId: string;
  leg: LogisticsLegKind;
  channel: RunnerChannel;
  active: boolean;
  effectiveFrom: number;
  effectiveTo?: number | null;
  fixedConsignmentFeeKobo?: number;
  rate?: {
    amountKobo: number;
    weightAmount: number;
    weightUnitKg: number;
    distanceKm: number;
  };
  floorRate?: {
    baseKobo: number;
    perKilometerKobo: number;
    perMinuteKobo: number;
  };
  bagCapacity?: number | null;
  weightCapacityKg?: number | null;
  volumeCapacityCm3?: number | null;
}

export type RunnerContractRecord = Omit<RunnerContractConfiguration, "effectiveFrom"> & {
  effectiveFrom?: number;
  enabled?: boolean;
  version?: number;
};

export interface PointConfiguration {
  id: string;
  kind: "sortation" | "consolidation";
  name: string;
  location: { latitude: number; longitude: number };
  operationalState: "active" | "paused";
  bagCapacity: number;
  usableVolumeCm3: number;
  dailyRentKobo: number;
  minimumStorageKobo: number;
  storageMargin: { fixedKobo: number; bps: number };
  verification: "pending";
  marketIds: string[];
  organizationId?: string;
}

export interface RouteRestrictionConfiguration {
  id?: string;
  originPointId: string;
  destinationPointId: string;
  reason: string;
  effectiveFrom: number;
  effectiveTo?: number | null;
  active: boolean;
}

export type RouteRestrictionRecord = RouteRestrictionConfiguration & { id: string; currentlyEffective?: boolean };

export interface MarketPalletPolicyConfiguration {
  marketId: string;
  maxWeightKg: number;
  maxVolumeCm3: number;
  maxCartCount?: number | null;
  maxBagCount?: number | null;
}

export interface SellerPenaltyReviewInput {
  id: string;
  sellerId: string;
  marketId: string;
  discrepancyId?: string;
  amountKobo: number;
  reason: string;
  evidenceRefs: string[];
}

export type SellerPenaltyRecord = Omit<SellerPenaltyReviewInput, "discrepancyId"> & {
  discrepancyId: string | null;
  reviewedBy: string;
  reviewedAt: string;
  createdAt: string;
};
