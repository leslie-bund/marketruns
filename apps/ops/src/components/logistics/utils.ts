import type {
  LogisticsCoordinate,
  LogisticsRouteLeg,
  LogisticsRoutePlan,
  ManualPayoutCategory,
  ManualPayoutDraft,
  ManualPayoutSubmission,
  ManualPayoutWorksheetData,
  PackagingMeasurement,
  PlannedLogisticsRoute,
} from "./types";

export interface RouteGeometrySummary {
  totalDistanceMeters: number | null;
  totalDurationMs: number | null;
  geometryPointCount: number;
  complete: boolean;
}

export interface RoutePlanWarning {
  id: string;
  kind: "capacity" | "cutoff" | "geometry";
  legId?: string;
  message: string;
}

export interface PackagingMeasurementComparison {
  key: keyof PackagingMeasurement;
  label: string;
  unit: string;
  declared: number | null;
  actual: number | null;
  delta: number | null;
}

export function isLogisticsCoordinate(value: LogisticsCoordinate): boolean {
  return Number.isFinite(value.latitude) && value.latitude >= -90 && value.latitude <= 90
    && Number.isFinite(value.longitude) && value.longitude >= -180 && value.longitude <= 180;
}

export function routeLegGeometry(leg: LogisticsRouteLeg): LogisticsCoordinate[] {
  const geometry = leg.geometry ?? [leg.origin.location, leg.destination.location];
  if (geometry.length < 2 || !geometry.every(isLogisticsCoordinate)) return [];
  return geometry.map((point) => ({ latitude: point.latitude, longitude: point.longitude }));
}

function completeSum(values: Array<number | null | undefined>): number | null {
  if (values.length === 0 || values.some((value) => value === null || value === undefined || !Number.isFinite(value))) return null;
  return values.reduce<number>((total, value) => total + (value ?? 0), 0);
}

export function summarizeRouteGeometry(route: PlannedLogisticsRoute): RouteGeometrySummary {
  const geometries = route.legs.map(routeLegGeometry);
  return {
    totalDistanceMeters: completeSum(route.legs.map((leg) => leg.distanceMeters)),
    totalDurationMs: completeSum(route.legs.map((leg) => leg.durationMs)),
    geometryPointCount: geometries.reduce((total, geometry) => total + geometry.length, 0),
    complete: route.legs.length > 0 && geometries.every((geometry) => geometry.length >= 2),
  };
}

export function routePlanWarnings(plan: LogisticsRoutePlan, now: number, cutoffWarningMs = 15 * 60_000): RoutePlanWarning[] {
  const warnings: RoutePlanWarning[] = [];
  if (plan.legs.length === 0) {
    warnings.push({ id: `${plan.id}:no-legs`, kind: "geometry", message: "This plan has no route legs." });
  }
  for (const leg of plan.legs) {
    if (routeLegGeometry(leg).length === 0) {
      warnings.push({ id: `${leg.id}:geometry`, kind: "geometry", legId: leg.id, message: `${leg.label ?? leg.id} has no complete valid geometry.` });
    }
    if (leg.capacity) {
      const { used, limit, unit } = leg.capacity;
      if (used > limit) {
        warnings.push({ id: `${leg.id}:over-capacity`, kind: "capacity", legId: leg.id, message: `${leg.label ?? leg.id} is over capacity by ${used - limit} ${unit}.` });
      } else if (used === limit) {
        warnings.push({ id: `${leg.id}:at-capacity`, kind: "capacity", legId: leg.id, message: `${leg.label ?? leg.id} is at its ${limit} ${unit} capacity limit.` });
      }
    }
    if (leg.cutoffAt !== null && leg.cutoffAt !== undefined) {
      const cutoff = new Date(leg.cutoffAt).getTime();
      if (!Number.isFinite(cutoff)) {
        warnings.push({ id: `${leg.id}:invalid-cutoff`, kind: "cutoff", legId: leg.id, message: `${leg.label ?? leg.id} has an invalid cutoff time.` });
      } else if (cutoff <= now) {
        warnings.push({ id: `${leg.id}:cutoff-passed`, kind: "cutoff", legId: leg.id, message: `${leg.label ?? leg.id} cutoff has passed.` });
      } else if (cutoff - now <= cutoffWarningMs) {
        warnings.push({ id: `${leg.id}:cutoff-soon`, kind: "cutoff", legId: leg.id, message: `${leg.label ?? leg.id} cutoff is within ${Math.ceil(cutoffWarningMs / 60_000)} minutes.` });
      }
    }
  }
  return warnings;
}

export function comparePackagingMeasurements(declared: PackagingMeasurement, actual: PackagingMeasurement): PackagingMeasurementComparison[] {
  const definitions: Array<{ key: keyof PackagingMeasurement; label: string; unit: string }> = [
    { key: "weightGrams", label: "Weight", unit: "g" },
    { key: "units", label: "Units", unit: "units" },
    { key: "lengthCm", label: "Length", unit: "cm" },
    { key: "widthCm", label: "Width", unit: "cm" },
    { key: "heightCm", label: "Height", unit: "cm" },
  ];
  return definitions.map(({ key, label, unit }) => {
    const declaredValue = declared[key] ?? null;
    const actualValue = actual[key] ?? null;
    return {
      key,
      label,
      unit,
      declared: declaredValue,
      actual: actualValue,
      delta: declaredValue === null || actualValue === null ? null : actualValue - declaredValue,
    };
  });
}

export function createManualPayoutSubmission(
  worksheet: ManualPayoutWorksheetData,
  draft: ManualPayoutDraft,
): ManualPayoutSubmission {
  const category = worksheet.category as string;
  if (!(["second-mile", "consolidation"] as const).includes(category as ManualPayoutCategory)) {
    throw new Error("Manual worksheets are limited to second-mile and consolidation work.");
  }
  if (!Number.isSafeInteger(worksheet.calculation.calculatedAmountKobo) || worksheet.calculation.calculatedAmountKobo < 0) {
    throw new Error("The calculated amount must be a non-negative kobo integer.");
  }
  const submission: ManualPayoutSubmission = {
    worksheetId: worksheet.id,
    category: worksheet.category,
    calculatedAmountKobo: worksheet.calculation.calculatedAmountKobo,
    adjustmentReason: draft.adjustmentReason.trim(),
    approvalReference: draft.approvalReference.trim(),
    approvalEvidenceRef: draft.approvalEvidenceRef.trim(),
    ...(worksheet.category === "consolidation" ? {
      externalReference: draft.externalReference.trim(),
      externalEvidenceRef: draft.externalEvidenceRef.trim(),
    } : {}),
  };
  if (Object.values(submission).some((value) => typeof value === "string" && value.length === 0)) {
    throw new Error(worksheet.category === "consolidation"
      ? "Adjustment reason, approval reference and evidence, and external reference and evidence are required."
      : "Adjustment reason, approval reference, and approval evidence are required.");
  }
  return submission;
}
