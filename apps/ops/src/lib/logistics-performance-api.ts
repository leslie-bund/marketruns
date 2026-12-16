import { z } from "zod";
import type {
  LastMileEconomics,
  LogisticsPerformanceData,
  MusterPerformancePoint,
  MusterPerformanceRoute,
  MusterPointMetrics,
} from "../components/logistics/performance-types";
import { OpsApiError } from "./ops-api";

const coordinateSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
});

const capacitySchema = z.object({
  used: z.number().finite().nonnegative(),
  limit: z.number().finite().nonnegative(),
  unit: z.string().min(1),
});

const nullableNumberSchema = z.number().finite().nonnegative().nullable().default(null);
const nullableCountSchema = z.number().int().nonnegative().safe().nullable().default(null);
const nullableNonnegativeKoboSchema = z.number().int().nonnegative().safe().nullable().default(null);
const nullableKoboSchema = z.number().int().safe().nullable().default(null);
const operationalStateSchema = z.enum(["active", "paused", "closed"]);
const verificationStatusSchema = z.enum(["pending", "verified", "rejected", "expired"]);

const pointSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: z.enum(["market", "sortation", "consolidation"]),
  marketIds: z.array(z.string().min(1)).default([]),
  location: coordinateSchema,
  operationalState: operationalStateSchema,
  overdue: z.boolean(),
  capacity: capacitySchema.nullable().default(null),
  verificationStatus: verificationStatusSchema.nullable().default(null),
}).transform((point): MusterPerformancePoint => point);

const geoJsonGeometrySchema = z.object({
  type: z.literal("LineString"),
  coordinates: z.array(z.tuple([
    z.number().finite().min(-180).max(180),
    z.number().finite().min(-90).max(90),
  ])).min(2),
}).transform((geometry) => geometry.coordinates.map(([longitude, latitude]) => ({ latitude, longitude })));

const routeSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["first-mile", "second-mile", "last-mile", "sortation-transfer"]),
  label: z.string().min(1).nullable().default(null),
  originPointId: z.string().min(1),
  destinationPointId: z.string().min(1),
  geometry: z.union([z.array(coordinateSchema).min(2), geoJsonGeometrySchema]),
  operationalState: operationalStateSchema,
  overdue: z.boolean(),
  capacity: capacitySchema.nullable().default(null),
  distanceMeters: nullableNumberSchema,
  durationMs: nullableNumberSchema,
  cutoffAt: z.union([z.number().finite(), z.string().min(1)]).nullable().default(null),
}).transform((route): MusterPerformanceRoute => route);

function sampledMetricSchema(maximum?: number) {
  const valueSchema = z.number().finite().nonnegative();
  return z.object({
    value: (maximum === undefined ? valueSchema : valueSchema.max(maximum)).nullable(),
    sampleCount: z.number().int().nonnegative(),
  }).nullable().default(null);
}

const pointMetricsSchema = z.object({
  pointId: z.string().min(1),
  inboundCarts: nullableCountSchema,
  outboundCarts: nullableCountSchema,
  inboundBags: nullableCountSchema,
  outboundBags: nullableCountSchema,
  averageDwellMinutes: sampledMetricSchema(),
  p95DwellMinutes: sampledMetricSchema(),
  onTimeDispatchPct: sampledMetricSchema(100),
  discrepancyRatePct: sampledMetricSchema(100),
  damageRatePct: sampledMetricSchema(100),
  evidenceCompliancePct: sampledMetricSchema(100),
  volumeDays: nullableNumberSchema,
  demurrageKobo: nullableNonnegativeKoboSchema,
  costPerCartKobo: nullableNonnegativeKoboSchema,
  costPerBagKobo: nullableNonnegativeKoboSchema,
  platformVarianceKobo: nullableKoboSchema,
}).transform((metrics): MusterPointMetrics => metrics);

const lastMileEconomicsSchema = z.object({
  id: z.string().min(1),
  routeId: z.string().min(1).nullable().default(null),
  label: z.string().min(1).nullable().default(null),
  deliveryGroupIds: z.array(z.string().min(1)).default([]),
  standaloneCustomerTotalKobo: z.number().int().nonnegative().safe(),
  standaloneRunnerTotalKobo: z.number().int().nonnegative().safe(),
  optimizedCustomerTotalKobo: z.number().int().nonnegative().safe(),
  optimizedRunnerPayableKobo: z.number().int().nonnegative().safe(),
  platformVarianceKobo: z.number().int().safe(),
}).transform((economics): LastMileEconomics => economics);

const performanceResponseSchema = z.object({
  points: z.array(pointSchema),
  routes: z.array(routeSchema),
  metrics: z.array(pointMetricsSchema),
  lastMileEconomics: z.array(lastMileEconomicsSchema).optional(),
}).transform((payload): LogisticsPerformanceData => ({
  points: payload.points,
  routes: payload.routes,
  metrics: payload.metrics,
  lastMileEconomics: payload.lastMileEconomics ?? [],
}));

export async function getLogisticsPerformance(): Promise<LogisticsPerformanceData> {
  const response = await fetch("/ops/api/logistics/performance", {
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  const raw = await response.json().catch(() => null) as { message?: string; error?: string } | null;
  if (!response.ok) {
    throw new OpsApiError(response.status, raw?.message ?? raw?.error ?? `Request failed (${response.status})`);
  }
  const result = performanceResponseSchema.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.length ? ` at ${issue.path.join(".")}` : "";
    throw new Error(`Invalid logistics performance response${path}: ${issue?.message ?? "validation failed"}`);
  }
  return result.data;
}
