import type { LogisticsCapacity, LogisticsCoordinate, LogisticsLegKind } from "./types";

export type MusterOperationalState = "active" | "paused" | "closed";
export type MusterPointKind = "market" | "sortation" | "consolidation";
export type MusterVerificationStatus = "pending" | "verified" | "rejected" | "expired";

export interface MusterPerformancePoint {
  id: string;
  name: string;
  kind: MusterPointKind;
  marketIds: string[];
  location: LogisticsCoordinate;
  operationalState: MusterOperationalState;
  overdue: boolean;
  capacity: LogisticsCapacity | null;
  verificationStatus: MusterVerificationStatus | null;
}

export type MusterPerformanceRouteKind = LogisticsLegKind | "sortation-transfer";

export interface MusterPerformanceRoute {
  id: string;
  kind: MusterPerformanceRouteKind;
  label: string | null;
  originPointId: string;
  destinationPointId: string;
  geometry: LogisticsCoordinate[];
  operationalState: MusterOperationalState;
  overdue: boolean;
  capacity: LogisticsCapacity | null;
  distanceMeters: number | null;
  durationMs: number | null;
  cutoffAt: number | string | null;
}

export interface MusterSampledMetric {
  value: number | null;
  sampleCount: number;
}

export interface MusterPointMetrics {
  pointId: string;
  inboundCarts: number | null;
  outboundCarts: number | null;
  inboundBags: number | null;
  outboundBags: number | null;
  averageDwellMinutes: MusterSampledMetric | null;
  p95DwellMinutes: MusterSampledMetric | null;
  onTimeDispatchPct: MusterSampledMetric | null;
  discrepancyRatePct: MusterSampledMetric | null;
  damageRatePct: MusterSampledMetric | null;
  evidenceCompliancePct: MusterSampledMetric | null;
  volumeDays: number | null;
  demurrageKobo: number | null;
  costPerCartKobo: number | null;
  costPerBagKobo: number | null;
  platformVarianceKobo: number | null;
}

export interface LastMileEconomics {
  id: string;
  routeId: string | null;
  label: string | null;
  deliveryGroupIds: string[];
  standaloneCustomerTotalKobo: number;
  standaloneRunnerTotalKobo: number;
  optimizedCustomerTotalKobo: number;
  optimizedRunnerPayableKobo: number;
  platformVarianceKobo: number;
}

export interface LogisticsPerformanceData {
  points: MusterPerformancePoint[];
  routes: MusterPerformanceRoute[];
  metrics: MusterPointMetrics[];
  lastMileEconomics: LastMileEconomics[];
}

export type PerformanceSelection =
  | { kind: "point"; id: string }
  | { kind: "route"; id: string }
  | null;
