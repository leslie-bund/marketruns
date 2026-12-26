export type LogisticsLegKind = "first-mile" | "second-mile" | "last-mile";
export type RunnerChannel = "internal" | "gig";

export interface LogisticsCoordinate {
  latitude: number;
  longitude: number;
}

export interface LogisticsMarket {
  id: string;
  name: string;
  active: boolean;
  location: LogisticsCoordinate;
  radiusMeters?: number | null;
}

export interface LogisticsFacility {
  id: string;
  name: string;
  kind: "sortation" | "consolidation";
  active: boolean;
  candidateForNewRoutes?: boolean;
  location: LogisticsCoordinate;
  marketIds?: readonly string[];
  organizationId?: string | null;
}

export interface LogisticsRouteEndpoint {
  name: string;
  location: LogisticsCoordinate;
}

export interface LogisticsCapacity {
  used: number;
  limit: number;
  unit: string;
}

export interface LogisticsRouteLeg {
  id: string;
  kind: LogisticsLegKind;
  label?: string;
  origin: LogisticsRouteEndpoint;
  destination: LogisticsRouteEndpoint;
  geometry?: readonly LogisticsCoordinate[];
  distanceMeters?: number | null;
  durationMs?: number | null;
  cutoffAt?: number | string | null;
  capacity?: LogisticsCapacity | null;
  runnerChannelPreference?: RunnerChannel | null;
}

export interface PlannedLogisticsRoute {
  id: string;
  marketId: string;
  name?: string;
  active: boolean;
  legs: readonly LogisticsRouteLeg[];
}

export interface LogisticsCart {
  id: string;
  palletId?: string | null;
  deliveryGroupId?: string | null;
}

export interface LogisticsPallet {
  id: string;
  cartIds: readonly string[];
}

export interface LogisticsDeliveryGroup {
  id: string;
  name: string;
  destination: string;
  cartIds: readonly string[];
}

export interface LogisticsRoutePlan extends PlannedLogisticsRoute {
  carts: readonly LogisticsCart[];
  pallets: readonly LogisticsPallet[];
  deliveryGroups: readonly LogisticsDeliveryGroup[];
}

export interface RouteRunnerPreferenceChange {
  routeId: string;
  legId: string;
  channel: RunnerChannel;
}

export interface PackagingMeasurement {
  weightGrams?: number | null;
  units?: number | null;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
}

export interface PackagingDiscrepancy {
  id: string;
  subjectKind: "product" | "cart" | "pallet";
  subjectId: string;
  label?: string;
  declared: PackagingMeasurement;
  sortationActual: PackagingMeasurement;
  evidenceRefs: readonly string[];
  financialExposureKobo?: number | null;
  exposureBasis?: string;
}

export type ManualPayoutCategory = "second-mile" | "consolidation";

export interface CalculatedPayoutSourceField {
  label: string;
  value: string | number | null;
  unit?: string;
}

export interface ManualPayoutCalculation {
  sourceFields: readonly CalculatedPayoutSourceField[];
  formula: string;
  calculatedAmountKobo: number;
}

export interface ManualPayoutWorksheetData {
  id: string;
  category: ManualPayoutCategory;
  marketId: string;
  routeId?: string | null;
  legId?: string | null;
  recipientId: string;
  recipientLabel: string;
  calculation: ManualPayoutCalculation;
  sourceEvidenceRefs?: readonly string[];
}

export interface ManualPayoutDraft {
  adjustmentReason: string;
  approvalReference: string;
  approvalEvidenceRef: string;
  externalReference: string;
  externalEvidenceRef: string;
}

export interface ManualPayoutSubmission extends ManualPayoutDraft {
  worksheetId: string;
  category: ManualPayoutCategory;
  calculatedAmountKobo: number;
}

export interface RunnerLegDispatchPolicy {
  marketId: string;
  legKind: LogisticsLegKind;
  preferredChannel: RunnerChannel;
  advantageWindowMs: number;
  openWindowMs: number;
}

export interface RunnerMarketDispatchPolicy {
  marketId: string;
  marketName: string;
  policies: readonly RunnerLegDispatchPolicy[];
}
