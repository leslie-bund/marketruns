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
}

export type RunnerContractRecord = Omit<RunnerContractConfiguration, "effectiveFrom"> & {
  effectiveFrom?: number;
  enabled?: boolean;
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

export interface DirectedRoutePreview {
  originPointId: string;
  destinationPointId: string;
  marketIds: string[];
  geometry: { type: "LineString"; coordinates: Array<[number, number]> };
  distanceMeters: number;
  durationMs: number;
  calculatedAt: number;
  expiresAt: number;
}

export interface DirectedRouteConfiguration {
  id: string;
  version: number;
  leg: "second-mile";
  originPointId: string;
  destinationPointId: string;
  geometry: { type: "LineString"; coordinates: Array<[number, number]> };
  distanceMeters: number;
  durationMs: number;
  stops: Array<{
    id: string;
    sequence: number;
    kind: "sortation" | "consolidation";
    pointId: string;
    location: { latitude: number; longitude: number };
  }>;
  active: true;
  marketIds: string[];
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
