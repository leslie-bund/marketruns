import { z } from "zod";
import { OpsApiError } from "./ops-api";
import type {
  LogisticsFacility,
  LogisticsMarket,
  LogisticsRoutePlan,
  ManualPayoutSubmission,
  ManualPayoutWorksheetData,
  PackagingDiscrepancy,
  RunnerLegDispatchPolicy,
  RunnerMarketDispatchPolicy,
} from "../components/logistics";

const id = (value: string) => encodeURIComponent(value);

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: {
      accept: "application/json",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
  });
  const data = await response.json().catch(() => null) as { message?: string; error?: string } | null;
  if (!response.ok) throw new OpsApiError(response.status, data?.message ?? data?.error ?? `Request failed (${response.status})`);
  return data as T;
}

function post(path: string, body: unknown): Promise<unknown> {
  return request(path, { method: "POST", body: JSON.stringify(body) });
}

function parseWith<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.length ? ` at ${issue.path.join(".")}` : "";
    throw new Error(`Invalid ${label} response${path}: ${issue?.message ?? "validation failed"}`);
  }
  return result.data;
}

const coordinateSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
});

const activeSchema = z.boolean().optional();
const operationalStateSchema = z.enum(["active", "paused", "closed"]).optional();

function operational(active: boolean | undefined, operational: boolean | undefined, state: "active" | "paused" | "closed" | undefined): boolean {
  const value = active ?? operational ?? (state === undefined ? undefined : state === "active");
  if (value === undefined) throw new Error("Operational state is required.");
  return value;
}

const marketSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  active: activeSchema,
  operational: z.boolean().optional(),
  operationalState: operationalStateSchema,
  location: coordinateSchema,
  radiusMeters: z.number().finite().positive().nullish(),
}).transform((market): LogisticsMarket => ({
  id: market.id,
  name: market.name,
  active: operational(market.active, market.operational, market.operationalState),
  location: market.location,
  radiusMeters: market.radiusMeters,
}));

const facilitySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: z.enum(["sortation", "consolidation"]),
  active: activeSchema,
  candidateForNewRoutes: z.boolean().optional(),
  operational: z.boolean().optional(),
  operationalState: operationalStateSchema,
  location: coordinateSchema,
  marketIds: z.array(z.string().min(1)).nullish(),
  organizationId: z.string().min(1).nullish(),
}).transform((facility): LogisticsFacility => ({
  id: facility.id,
  name: facility.name,
  kind: facility.kind,
  active: operational(facility.active, facility.operational, facility.operationalState),
  candidateForNewRoutes: facility.candidateForNewRoutes,
  location: facility.location,
  marketIds: facility.marketIds ?? undefined,
  organizationId: facility.organizationId ?? null,
}));

const networkPointSchema = z.union([
  z.object({ kind: z.literal("market") }).and(marketSchema),
  z.object({ kind: z.enum(["sortation", "consolidation"]) }).and(facilitySchema),
]);

const geoJsonGeometrySchema = z.object({
  type: z.literal("LineString"),
  coordinates: z.array(z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90)])).min(2),
}).transform((geometry) => geometry.coordinates.map(([longitude, latitude]) => ({ latitude, longitude })));

const geometrySchema = z.union([z.array(coordinateSchema).min(2), geoJsonGeometrySchema]);
const endpointSchema = z.object({ name: z.string().min(1), location: coordinateSchema });
const channelPreferenceSchema = z.enum(["internal", "gig", "any"]).nullish()
  .transform((channel) => channel === "any" || channel === null || channel === undefined ? null : channel);

const routeLegSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["first-mile", "second-mile", "last-mile"]).optional(),
  leg: z.enum(["first-mile", "second-mile", "last-mile"]).optional(),
  label: z.string().optional(),
  origin: endpointSchema,
  destination: endpointSchema,
  geometry: geometrySchema.nullish(),
  distanceMeters: z.number().finite().nonnegative().nullish(),
  durationMs: z.number().finite().nonnegative().nullish(),
  cutoffAt: z.union([z.number(), z.string()]).nullish(),
  capacity: z.object({ used: z.number().finite().nonnegative(), limit: z.number().finite().nonnegative(), unit: z.string().min(1) }).nullish(),
  runnerChannelPreference: channelPreferenceSchema,
  channelPreference: channelPreferenceSchema,
}).transform((leg) => {
  const kind = leg.kind ?? leg.leg;
  if (!kind) throw new Error("Route leg kind is required.");
  return {
    id: leg.id,
    kind,
    label: leg.label,
    origin: leg.origin,
    destination: leg.destination,
    geometry: leg.geometry ?? undefined,
    distanceMeters: leg.distanceMeters,
    durationMs: leg.durationMs,
    cutoffAt: leg.cutoffAt,
    capacity: leg.capacity,
    runnerChannelPreference: leg.runnerChannelPreference ?? leg.channelPreference ?? null,
  };
});

const routePlanSchema = z.object({
  id: z.string().min(1),
  marketId: z.string().min(1),
  name: z.string().optional(),
  active: z.boolean(),
  legs: z.array(routeLegSchema),
  carts: z.array(z.object({ id: z.string().min(1), palletId: z.string().nullish(), deliveryGroupId: z.string().nullish() })).default([]),
  pallets: z.array(z.object({ id: z.string().min(1), cartIds: z.array(z.string().min(1)) })).default([]),
  deliveryGroups: z.array(z.object({ id: z.string().min(1), name: z.string().min(1), destination: z.string().min(1), cartIds: z.array(z.string().min(1)) })).default([]),
});

function normalizeRoute(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const route = value as Record<string, unknown>;
  if (Array.isArray(route.legs)) return route;
  if (typeof route.leg !== "string" || !Array.isArray(route.stops)) return route;
  const stops = route.stops.filter((stop): stop is Record<string, unknown> => Boolean(stop) && typeof stop === "object")
    .sort((left, right) => Number(left.sequence ?? 0) - Number(right.sequence ?? 0));
  const first = stops[0];
  const last = stops.at(-1);
  const endpoint = (stop: Record<string, unknown> | undefined) => stop ? {
    name: typeof stop.name === "string" ? stop.name : String(stop.id ?? "Unnamed stop"),
    location: stop.location,
  } : undefined;
  return {
    ...route,
    legs: [{ ...route, kind: route.leg, origin: route.origin ?? endpoint(first), destination: route.destination ?? endpoint(last) }],
  };
}

const defensiveRoutePlanSchema = z.preprocess(normalizeRoute, routePlanSchema) as z.ZodType<LogisticsRoutePlan>;
const routeListSchema = z.union([
  z.object({ routes: z.array(defensiveRoutePlanSchema) }),
  z.object({ items: z.array(defensiveRoutePlanSchema) }),
  z.array(defensiveRoutePlanSchema),
]).transform((payload) => Array.isArray(payload) ? payload : "routes" in payload ? payload.routes : payload.items);

const dispatchPolicySchema = z.object({
  marketId: z.string().min(1),
  marketName: z.string().optional(),
  legKind: z.enum(["first-mile", "second-mile", "last-mile"]).optional(),
  leg: z.enum(["first-mile", "second-mile", "last-mile"]).optional(),
  preferredChannel: z.enum(["internal", "gig"]),
  advantageWindowMs: z.number().int().positive(),
  openWindowMs: z.number().int().positive(),
}).transform((policy): RunnerLegDispatchPolicy & { marketName?: string } => {
  const legKind = policy.legKind ?? policy.leg;
  if (!legKind) throw new Error("Dispatch policy leg is required.");
  return { marketId: policy.marketId, marketName: policy.marketName, legKind, preferredChannel: policy.preferredChannel, advantageWindowMs: policy.advantageWindowMs, openWindowMs: policy.openWindowMs };
});

const networkSchema = z.object({
  markets: z.array(marketSchema).default([]),
  facilities: z.array(facilitySchema).default([]),
  points: z.array(networkPointSchema).default([]),
  dispatchPolicies: z.array(dispatchPolicySchema).default([]),
  policies: z.array(dispatchPolicySchema).default([]),
});

function unique<T extends { id: string }>(items: T[]): T[] {
  return [...new Map(items.map((item) => [item.id, item])).values()];
}

export interface LogisticsNetworkData {
  markets: LogisticsMarket[];
  facilities: LogisticsFacility[];
  dispatchPolicies: RunnerMarketDispatchPolicy[];
}

export async function getLogisticsNetwork(): Promise<LogisticsNetworkData> {
  const raw = await request<unknown>("/ops/api/logistics/network");
  const payload = parseWith(networkSchema, raw, "logistics network");
  const pointMarkets = payload.points.filter((point): point is LogisticsMarket & { kind: "market" } => "kind" in point && point.kind === "market");
  const pointFacilities = payload.points.filter((point): point is LogisticsFacility => "kind" in point && (point.kind === "sortation" || point.kind === "consolidation"));
  const markets = unique([...payload.markets, ...pointMarkets]);
  const facilities = unique([...payload.facilities, ...pointFacilities]);
  const policies = [...payload.dispatchPolicies, ...payload.policies];
  const groups = new Map<string, RunnerMarketDispatchPolicy>();
  for (const policy of policies) {
    const market = markets.find((candidate) => candidate.id === policy.marketId);
    const current = groups.get(policy.marketId) ?? {
      marketId: policy.marketId,
      marketName: policy.marketName ?? market?.name ?? policy.marketId,
      policies: [],
    };
    groups.set(policy.marketId, { ...current, policies: [...current.policies.filter((item) => item.legKind !== policy.legKind), policy] });
  }
  return { markets, facilities, dispatchPolicies: [...groups.values()] };
}

export async function getLogisticsRoutes(): Promise<LogisticsRoutePlan[]> {
  const raw = await request<unknown>("/ops/api/logistics/routes");
  return parseWith(routeListSchema, raw, "logistics routes");
}

function normalizeMeasurement(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const measurement = value as Record<string, unknown>;
  const weightKg = measurement.referenceWeightKg ?? measurement.actualWeightKg ?? measurement.weightKg;
  return {
    ...measurement,
    weightGrams: measurement.weightGrams ?? (typeof weightKg === "number" ? weightKg * 1000 : undefined),
    units: measurement.units ?? measurement.bagCount,
  };
}

const measurementSchema = z.preprocess(normalizeMeasurement, z.object({
  weightGrams: z.number().finite().nonnegative().nullish(),
  units: z.number().finite().nonnegative().nullish(),
  lengthCm: z.number().finite().nonnegative().nullish(),
  widthCm: z.number().finite().nonnegative().nullish(),
  heightCm: z.number().finite().nonnegative().nullish(),
}));

const discrepancySchema = z.object({
  id: z.string().min(1),
  subjectKind: z.enum(["product", "cart", "pallet"]).optional(),
  subjectId: z.string().min(1).optional(),
  productId: z.string().min(1).optional(),
  cartId: z.string().min(1).optional(),
  palletId: z.string().min(1).optional(),
  label: z.string().optional(),
  declared: measurementSchema.optional(),
  expected: measurementSchema.optional(),
  sortationActual: measurementSchema.optional(),
  observed: measurementSchema.optional(),
  evidenceRefs: z.array(z.string().min(1)).default([]),
  financialExposureKobo: z.number().int().safe().nullish(),
  exposureBasis: z.string().optional(),
}).transform((item): PackagingDiscrepancy => {
  const subjectKind = item.subjectKind ?? (item.productId ? "product" : item.cartId ? "cart" : item.palletId ? "pallet" : undefined);
  const subjectId = item.subjectId ?? item.productId ?? item.cartId ?? item.palletId;
  const declared = item.declared ?? item.expected;
  const sortationActual = item.sortationActual ?? item.observed;
  if (!subjectKind || !subjectId || !declared || !sortationActual) throw new Error("Discrepancy subject, declared values, and actual values are required.");
  return {
    id: item.id,
    subjectKind,
    subjectId,
    label: item.label,
    declared,
    sortationActual,
    evidenceRefs: item.evidenceRefs,
    financialExposureKobo: item.financialExposureKobo,
    exposureBasis: item.exposureBasis,
  };
});

const discrepancyListSchema = z.union([
  z.object({ discrepancies: z.array(discrepancySchema) }),
  z.object({ items: z.array(discrepancySchema) }),
  z.array(discrepancySchema),
]).transform((payload) => Array.isArray(payload) ? payload : "discrepancies" in payload ? payload.discrepancies : payload.items);

export async function getLogisticsDiscrepancies(): Promise<PackagingDiscrepancy[]> {
  const raw = await request<unknown>("/ops/api/logistics/discrepancies");
  return parseWith(discrepancyListSchema, raw, "logistics discrepancies");
}

const worksheetSchema = z.object({
  id: z.string().min(1),
  category: z.enum(["second-mile", "consolidation"]),
  marketId: z.string().min(1),
  routeId: z.string().nullish(),
  legId: z.string().nullish(),
  recipientId: z.string().min(1),
  recipientLabel: z.string().min(1),
  calculation: z.object({
    sourceFields: z.array(z.object({ label: z.string().min(1), value: z.union([z.string(), z.number().finite()]).nullable(), unit: z.string().optional() })),
    formula: z.string().min(1),
    calculatedAmountKobo: z.number().int().nonnegative().safe(),
  }),
  sourceEvidenceRefs: z.array(z.string().min(1)).nullish(),
}).transform((worksheet): ManualPayoutWorksheetData => ({ ...worksheet, sourceEvidenceRefs: worksheet.sourceEvidenceRefs ?? [] }));

const worksheetListSchema = z.union([
  z.object({ worksheets: z.array(worksheetSchema) }),
  z.object({ items: z.array(worksheetSchema) }),
  z.array(worksheetSchema),
]).transform((payload) => Array.isArray(payload) ? payload : "worksheets" in payload ? payload.worksheets : payload.items);

export async function getLogisticsPayoutWorksheets(): Promise<ManualPayoutWorksheetData[]> {
  const raw = await request<unknown>("/ops/api/logistics/payout-worksheets");
  return parseWith(worksheetListSchema, raw, "payout worksheets");
}

const runnerPreferenceSchema = z.object({ routeId: z.string().min(1), legId: z.string().min(1), channel: z.enum(["internal", "gig"]) });

export async function updateRouteRunnerPreference(input: { routeId: string; legId: string; channel: "internal" | "gig" }): Promise<void> {
  const value = parseWith(runnerPreferenceSchema, input, "Runner preference");
  await post(`/ops/api/logistics/routes/${id(value.routeId)}/legs/${id(value.legId)}/runner-preference`, { channel: value.channel });
}

const policyMutationSchema = z.object({
  marketId: z.string().min(1),
  legKind: z.enum(["first-mile", "second-mile", "last-mile"]),
  preferredChannel: z.enum(["internal", "gig"]),
  advantageWindowMs: z.number().int().positive(),
  openWindowMs: z.number().int().positive(),
});

export async function updateLogisticsDispatchPolicy(input: RunnerLegDispatchPolicy): Promise<void> {
  const value = parseWith(policyMutationSchema, input, "dispatch policy");
  await post("/ops/api/logistics/dispatch-policies", {
    marketId: value.marketId,
    leg: value.legKind,
    preferredChannel: value.preferredChannel,
    advantageWindowMs: value.advantageWindowMs,
    openWindowMs: value.openWindowMs,
  });
}

const manualSubmissionSchema = z.object({
  worksheetId: z.string().min(1),
  category: z.enum(["second-mile", "consolidation"]),
  calculatedAmountKobo: z.number().int().nonnegative().safe(),
  adjustmentReason: z.string().trim().min(1).max(2000),
  approvalReference: z.string().trim().min(1).max(255),
  approvalEvidenceRef: z.string().trim().min(1).max(2048),
  externalReference: z.string().trim().min(1).max(255),
  externalEvidenceRef: z.string().trim().min(1).max(2048),
});

export async function submitLogisticsPayoutWorksheet(input: ManualPayoutSubmission): Promise<void> {
  const value = parseWith(manualSubmissionSchema, input, "manual payout submission");
  await post(`/ops/api/logistics/payout-worksheets/${id(value.worksheetId)}/submission`, {
    category: value.category,
    calculatedAmountKobo: value.calculatedAmountKobo,
    adjustmentReason: value.adjustmentReason,
    approvalReference: value.approvalReference,
    approvalEvidenceRef: value.approvalEvidenceRef,
    externalReference: value.externalReference,
    externalEvidenceRef: value.externalEvidenceRef,
  });
}

const musterOrganizationInvitationSchema = z.object({
  name: z.string().trim().min(1).max(200),
  slug: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(63),
  ownerEmail: z.string().trim().email().max(254),
  resend: z.boolean(),
  pointId: z.string().trim().min(1).max(200).optional(),
});

export interface MusterOrganizationInvitationInput {
  name: string;
  slug: string;
  ownerEmail: string;
  resend: boolean;
  pointId?: string;
}

export interface MusterOrganizationInvitationResult {
  organization: unknown;
  invitation: unknown;
  delivery: unknown;
  point?: unknown;
}

const musterOrganizationInvitationResultSchema = z.record(z.string(), z.unknown())
  .refine((value) => ["organization", "invitation", "delivery"].every((key) => Object.hasOwn(value, key)), {
    message: "Organization, invitation, and delivery fields are required.",
  })
  .transform((value): MusterOrganizationInvitationResult => ({
    organization: value.organization,
    invitation: value.invitation,
    delivery: value.delivery,
    ...(value.point !== undefined ? { point: value.point } : {}),
  }));

export async function inviteMusterOrganization(input: MusterOrganizationInvitationInput): Promise<MusterOrganizationInvitationResult> {
  const value = parseWith(musterOrganizationInvitationSchema, input, "Muster Organization invitation");
  const raw = await post("/ops/api/logistics/organizations/invite", value);
  return parseWith(musterOrganizationInvitationResultSchema, raw, "Muster Organization invitation");
}

const verificationEvidenceRefSchema = z.string().trim().min(1).max(2048).refine((value) => value.startsWith("r2://archive/"), {
  message: "Evidence must use a private R2 reference",
});
const verificationReasonSchema = z.string().trim().min(1).max(2000);
const verificationTimestampSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const verificationDocumentKindSchema = z.enum(["deed", "lease", "land-use", "utility-bill"]);

export interface VerificationDocument {
  id: string;
  pointId: string;
  organizationId: string;
  kind: "deed" | "lease" | "land-use" | "utility-bill";
  evidenceRef: string;
  submittedByUserId: string;
  submittedByParticipantId: string;
  submittedAt: number;
  validUntil: number | null;
  status: "pending" | "verified" | "rejected" | "expired";
  reviewedBy: string | null;
  reviewedAt: number | null;
  reviewReason: string | null;
  reviewEvidenceRef: string | null;
}

export interface PremisesInspection {
  id: string;
  pointId: string;
  organizationId: string;
  kind: "initial" | "monthly";
  source: "operator" | "ops";
  evidenceRefs: string[];
  inspectorUserId: string;
  inspectorParticipantId: string | null;
  inspectedAt: number;
  submittedByUserId: string;
  submittedByParticipantId: string;
  submittedAt: number;
  nextDueAt: number;
  note: string;
  status: "pending" | "confirmed" | "rejected";
  confirmedBy: string | null;
  confirmedAt: number | null;
  reviewReason: string | null;
  reviewEvidenceRef: string | null;
}

export interface VerificationDuePoint {
  pointId: string;
  organizationId: string | null;
  name: string;
  operationalState: string;
  verification: string;
  verifiedAt: number | null;
  verificationDueAt: number;
  overdue: boolean;
  eligibleForNewRoutes: boolean;
  alertThreshold: "14-day" | "7-day" | "1-day" | "overdue" | null;
}

export interface VerificationQueue {
  documents: VerificationDocument[];
  inspections: PremisesInspection[];
  points: VerificationDuePoint[];
}

const verificationDocumentSchema = z.object({
  id: z.string().min(1),
  pointId: z.string().min(1),
  organizationId: z.string().min(1),
  kind: verificationDocumentKindSchema,
  evidenceRef: verificationEvidenceRefSchema,
  submittedByUserId: z.string().min(1),
  submittedByParticipantId: z.string().min(1),
  submittedAt: verificationTimestampSchema,
  validUntil: verificationTimestampSchema.nullable(),
  status: z.enum(["pending", "verified", "rejected", "expired"]),
  reviewedBy: z.string().nullable(),
  reviewedAt: verificationTimestampSchema.nullable(),
  reviewReason: z.string().nullable(),
  reviewEvidenceRef: z.string().nullable(),
});

const premisesInspectionSchema = z.object({
  id: z.string().min(1),
  pointId: z.string().min(1),
  organizationId: z.string().min(1),
  kind: z.enum(["initial", "monthly"]),
  source: z.enum(["operator", "ops"]),
  evidenceRefs: z.array(verificationEvidenceRefSchema),
  inspectorUserId: z.string().min(1),
  inspectorParticipantId: z.string().nullable(),
  inspectedAt: verificationTimestampSchema,
  submittedByUserId: z.string().min(1),
  submittedByParticipantId: z.string().min(1),
  submittedAt: verificationTimestampSchema,
  nextDueAt: verificationTimestampSchema,
  note: z.string(),
  status: z.enum(["pending", "confirmed", "rejected"]),
  confirmedBy: z.string().nullable(),
  confirmedAt: verificationTimestampSchema.nullable(),
  reviewReason: z.string().nullable(),
  reviewEvidenceRef: z.string().nullable(),
});

const verificationDuePointSchema = z.object({
  pointId: z.string().min(1),
  organizationId: z.string().nullable(),
  name: z.string().min(1),
  operationalState: z.string().min(1),
  verification: z.string().min(1),
  verifiedAt: verificationTimestampSchema.nullable(),
  verificationDueAt: verificationTimestampSchema,
  overdue: z.boolean(),
  eligibleForNewRoutes: z.boolean(),
  alertThreshold: z.enum(["14-day", "7-day", "1-day", "overdue"]).nullable(),
});

const verificationQueueSchema = z.object({
  documents: z.array(verificationDocumentSchema),
  inspections: z.array(premisesInspectionSchema),
  points: z.array(verificationDuePointSchema),
});

export async function getLogisticsVerificationQueue(): Promise<VerificationQueue> {
  const raw = await request<unknown>("/ops/api/logistics/verification");
  return parseWith(verificationQueueSchema, raw, "verification queue");
}

export async function getLogisticsVerificationDocuments(): Promise<VerificationDocument[]> {
  const raw = await request<unknown>("/ops/api/logistics/verification/documents");
  return parseWith(z.object({ documents: z.array(verificationDocumentSchema) }), raw, "verification documents").documents;
}

export async function getLogisticsVerificationInspections(): Promise<PremisesInspection[]> {
  const raw = await request<unknown>("/ops/api/logistics/verification/inspections");
  return parseWith(z.object({ inspections: z.array(premisesInspectionSchema) }), raw, "verification inspections").inspections;
}

const documentReviewSchema = z.object({
  decision: z.enum(["verified", "rejected"]),
  reason: verificationReasonSchema,
  evidenceRef: verificationEvidenceRefSchema,
}).strict();

export type VerificationDocumentReviewInput = z.infer<typeof documentReviewSchema>;

export async function reviewLogisticsVerificationDocument(documentId: string, input: VerificationDocumentReviewInput): Promise<VerificationDocument> {
  const value = parseWith(documentReviewSchema, input, "document review");
  const raw = await post(`/ops/api/logistics/verification/documents/${id(documentId)}/review`, value);
  return parseWith(z.object({ document: verificationDocumentSchema }), raw, "document review").document;
}

const inspectionReviewSchema = z.object({
  decision: z.enum(["confirmed", "rejected"]),
  reason: verificationReasonSchema,
  evidenceRef: verificationEvidenceRefSchema,
}).strict();

export type PremisesInspectionReviewInput = z.infer<typeof inspectionReviewSchema>;

export async function reviewLogisticsPremisesInspection(inspectionId: string, input: PremisesInspectionReviewInput): Promise<PremisesInspection> {
  const value = parseWith(inspectionReviewSchema, input, "inspection review");
  const raw = await post(`/ops/api/logistics/verification/inspections/${id(inspectionId)}/review`, value);
  return parseWith(z.object({ inspection: premisesInspectionSchema }), raw, "inspection review").inspection;
}

const directInspectionSchema = z.object({
  organizationId: z.string().trim().min(1).max(200),
  kind: z.enum(["initial", "monthly"]),
  inspectedAt: verificationTimestampSchema,
  evidenceRefs: z.array(verificationEvidenceRefSchema).min(1).max(20),
  reason: verificationReasonSchema,
}).strict();

export type DirectPremisesInspectionInput = z.infer<typeof directInspectionSchema>;

export async function confirmLogisticsPremisesInspection(pointId: string, input: DirectPremisesInspectionInput): Promise<PremisesInspection> {
  const value = parseWith(directInspectionSchema, input, "direct premises inspection");
  const raw = await post(`/ops/api/logistics/verification/points/${id(pointId)}/inspections`, value);
  return parseWith(z.object({ inspection: premisesInspectionSchema }), raw, "direct premises inspection").inspection;
}

const rehearsalFailureCodeSchema = z.enum([
  "invalid-market-pair",
  "markets-not-active",
  "missing-sortation",
  "sortation-not-operational",
  "sortation-market-mapping-missing",
  "missing-consolidation",
  "missing-route",
  "no-feasible-path",
]);

export interface RehearsalMarketPathPlan {
  marketId: string;
  sortationPointId: string;
  status: "planned" | "no-path";
  consolidationPointId: string | null;
  pointIds: string[];
  edgeIds: string[];
  routeVersions: Array<{ routeId: string; version: number }>;
  totalEstimatedCostKobo: number | null;
  reasons: Array<{ code: string; pointId?: string; edgeId?: string }>;
}

export interface RehearsalProvisioningChecklist {
  ready: boolean;
  marketIds: [string, string];
  sortationPointIds: [string, string];
  expectedSharedSortationPointId: string | null;
  checkedAt: number;
  checks: Array<{
    code: "market-pair" | "markets-active" | "shared-sortation" | "sortation-operational" | "sortation-mappings" | "consolidation" | "second-mile-route" | "market-paths";
    status: "pass" | "fail";
    message: string;
    failureCode?: z.infer<typeof rehearsalFailureCodeSchema>;
  }>;
  failureCodes: Array<z.infer<typeof rehearsalFailureCodeSchema>>;
  consolidationPointIds: string[];
  routeVersions: Array<{ routeId: string; version: number; consolidationPointId: string }>;
  pathPlans: RehearsalMarketPathPlan[];
}

const rehearsalMarketPathPlanSchema = z.object({
  marketId: z.string().min(1),
  sortationPointId: z.string().min(1),
  status: z.enum(["planned", "no-path"]),
  consolidationPointId: z.string().min(1).nullable(),
  pointIds: z.array(z.string().min(1)),
  edgeIds: z.array(z.string().min(1)),
  routeVersions: z.array(z.object({ routeId: z.string().min(1), version: z.number().int().positive() })),
  totalEstimatedCostKobo: z.number().int().nonnegative().safe().nullable(),
  reasons: z.array(z.object({
    code: z.string().min(1),
    pointId: z.string().min(1).optional(),
    edgeId: z.string().min(1).optional(),
  })),
});

const rehearsalProvisioningChecklistSchema = z.object({
  ready: z.boolean(),
  marketIds: z.tuple([z.string().min(1), z.string().min(1)]),
  sortationPointIds: z.tuple([z.string().min(1), z.string().min(1)]).optional(),
  expectedSharedSortationPointId: z.string().min(1).nullable().default(null),
  checkedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  checks: z.array(z.object({
    code: z.enum(["market-pair", "markets-active", "shared-sortation", "sortation-operational", "sortation-mappings", "consolidation", "second-mile-route", "market-paths"]),
    status: z.enum(["pass", "fail"]),
    message: z.string().min(1),
    failureCode: rehearsalFailureCodeSchema.optional(),
  })),
  failureCodes: z.array(rehearsalFailureCodeSchema),
  consolidationPointIds: z.array(z.string().min(1)),
  routeVersions: z.array(z.object({
    routeId: z.string().min(1),
    version: z.number().int().positive(),
    consolidationPointId: z.string().min(1),
  })),
  pathPlans: z.array(rehearsalMarketPathPlanSchema).default([]),
}).transform((result): RehearsalProvisioningChecklist => {
  const shared = result.expectedSharedSortationPointId;
  const sortationPointIds = result.sortationPointIds ?? (shared ? [shared, shared] : undefined);
  if (!sortationPointIds) throw new Error("Ordered Sortation Point ids or a legacy shared Sortation Point id are required.");
  return { ...result, sortationPointIds, expectedSharedSortationPointId: shared };
});

const rehearsalIdSchema = z.string().trim().min(1).max(200).refine((value) => !value.includes(","), { message: "Rehearsal ids cannot contain commas." });
const rehearsalMarketPairSchema = z.tuple([rehearsalIdSchema, rehearsalIdSchema])
  .refine((value) => value[0] !== value[1], { message: "The two Market ids must be distinct." });
const rehearsalProvisioningRequestSchema = z.object({
  marketIds: rehearsalMarketPairSchema,
  sortationPointIds: z.tuple([rehearsalIdSchema, rehearsalIdSchema]).optional(),
  sharedSortationPointId: rehearsalIdSchema.optional(),
}).strict()
  .refine((value) => value.sortationPointIds !== undefined || value.sharedSortationPointId !== undefined, {
    message: "Supply ordered Sortation Point ids or a shared Sortation Point id.",
  })
  .refine((value) => !value.sortationPointIds || !value.sharedSortationPointId ||
    value.sortationPointIds.every((pointId) => pointId === value.sharedSortationPointId), {
    message: "Shared and ordered Sortation Point ids must not conflict.",
  });

export interface RehearsalProvisioningQuery {
  marketIds: readonly [string, string];
  sortationPointIds?: readonly [string, string];
  sharedSortationPointId?: string;
}

export async function getRehearsalProvisioningChecklist(input: RehearsalProvisioningQuery): Promise<RehearsalProvisioningChecklist> {
  const value = parseWith(rehearsalProvisioningRequestSchema, input, "rehearsal provisioning request");
  const query = new URLSearchParams({ marketIds: value.marketIds.join(",") });
  if (value.sortationPointIds) query.set("sortationPointIds", value.sortationPointIds.join(","));
  if (value.sharedSortationPointId) query.set("sharedSortationPointId", value.sharedSortationPointId);
  const raw = await request<unknown>(`/ops/api/logistics/rehearsal-provisioning?${query.toString()}`);
  return parseWith(rehearsalProvisioningChecklistSchema, raw, "rehearsal provisioning checklist");
}
