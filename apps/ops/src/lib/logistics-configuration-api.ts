import { z } from "zod";
import {
  MarketPalletPolicyMutationSchema,
  RouteRestrictionMutationSchema,
  RouteRestrictionRecordSchema,
} from "@market-runs/proto";
import type {
  BagCategoryConfiguration,
  RouteRestrictionConfiguration,
  RouteRestrictionRecord,
  MarketPalletPolicyConfiguration,
  PointConfiguration,
  RunnerContractConfiguration,
  RunnerContractRecord,
  SellerPenaltyRecord,
  SellerPenaltyReviewInput,
} from "../components/logistics/configuration-types";
import { OpsApiError } from "./ops-api";

const idSchema = z.string().trim().min(1).max(200);
const koboSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const routeRestrictionSchema = RouteRestrictionMutationSchema;
const routeRestrictionRecordSchema = RouteRestrictionRecordSchema;
const palletPolicySchema = MarketPalletPolicyMutationSchema;

const categorySchema = z.object({
  id: idSchema,
  version: z.number().int().positive(),
  name: z.string().trim().min(1).max(200),
  lengthCm: z.number().finite().positive(),
  widthCm: z.number().finite().positive(),
  heightCm: z.number().finite().positive(),
  maxWeightKg: z.number().finite().positive(),
  referenceWeightKg: z.number().finite().positive(),
  svgRef: z.string().trim().min(1).max(2048),
  active: z.boolean(),
}).strict().refine((category) => category.referenceWeightKg <= category.maxWeightKg, {
  message: "Reference weight cannot exceed maximum weight",
  path: ["referenceWeightKg"],
});

const runnerContractSchema = z.object({
  id: idSchema,
  runnerId: idSchema,
  leg: z.enum(["first-mile", "second-mile", "last-mile"]),
  channel: z.enum(["internal", "gig"]),
  active: z.boolean(),
  enabled: z.boolean().optional(),
  version: z.number().int().positive().optional(),
  effectiveFrom: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  effectiveTo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullish(),
  fixedConsignmentFeeKobo: koboSchema.optional(),
  rate: z.object({
    amountKobo: koboSchema,
    weightAmount: z.number().finite().positive(),
    weightUnitKg: z.number().finite().positive(),
    distanceKm: z.number().finite().positive(),
  }).strict().optional(),
  floorRate: z.object({
    baseKobo: koboSchema,
    perKilometerKobo: koboSchema,
    perMinuteKobo: koboSchema,
  }).strict().optional(),
  bagCapacity: z.number().int().positive().nullish(),
  weightCapacityKg: z.number().finite().positive().nullish(),
  volumeCapacityCm3: z.number().finite().positive().nullish(),
}).strict().superRefine((contract, context) => {
  if (contract.leg === "first-mile" && contract.fixedConsignmentFeeKobo === undefined) {
    context.addIssue({ code: "custom", message: "First Mile requires a fixed consignment fee", path: ["fixedConsignmentFeeKobo"] });
  }
  if (contract.leg === "second-mile" && !contract.rate) {
    context.addIssue({ code: "custom", message: "Second Mile requires a normalized rate", path: ["rate"] });
  }
  if (contract.leg === "second-mile" && (contract.weightCapacityKg == null || contract.volumeCapacityCm3 == null)) {
    context.addIssue({ code: "custom", message: "Second Mile requires weight and volume capacities", path: ["volumeCapacityCm3"] });
  }
  if (contract.leg === "second-mile" && contract.bagCapacity != null) {
    context.addIssue({ code: "custom", message: "Second Mile uses actual weight capacity, not bag capacity", path: ["bagCapacity"] });
  }
  if (contract.leg === "last-mile" && !contract.floorRate) {
    context.addIssue({ code: "custom", message: "Last Mile requires a Floor Rate", path: ["floorRate"] });
  }
});

const pointSchema = z.object({
  id: idSchema,
  kind: z.enum(["sortation", "consolidation"]),
  name: z.string().trim().min(1).max(200),
  location: z.object({ latitude: z.number().finite().min(-90).max(90), longitude: z.number().finite().min(-180).max(180) }).strict(),
  operationalState: z.enum(["active", "paused"]),
  bagCapacity: z.number().int().positive(),
  usableVolumeCm3: z.number().finite().positive(),
  dailyRentKobo: koboSchema,
  minimumStorageKobo: koboSchema,
  storageMargin: z.object({ fixedKobo: koboSchema, bps: z.number().int().min(0).max(10_000) }).strict(),
  verification: z.literal("pending"),
  marketIds: z.array(idSchema).min(1).refine((ids) => new Set(ids).size === ids.length, "Market mappings must be unique"),
  organizationId: idSchema.optional(),
}).strict();

const penaltyInputSchema = z.object({
  id: idSchema,
  sellerId: idSchema,
  marketId: idSchema,
  discrepancyId: idSchema.optional(),
  amountKobo: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  reason: z.string().trim().min(1).max(2000),
  evidenceRefs: z.array(z.string().trim().min(1).max(2048)).min(1).max(20),
}).strict();

const penaltySchema = penaltyInputSchema.extend({
  discrepancyId: idSchema.nullable(),
  idempotent: z.boolean().optional(),
  reviewedBy: idSchema,
  reviewedAt: z.string().datetime(),
  createdAt: z.string().datetime(),
});

interface CompatibleWireSchema<T> {
  safeParse(input: unknown):
    | { success: true; data: T }
    | { success: false; error: { issues: Array<{ message: string }> } };
}

function parseWith<T>(schema: CompatibleWireSchema<T>, input: unknown, label: string): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new Error(`Invalid ${label}: ${result.error.issues[0]?.message ?? "validation failed"}`);
  return result.data;
}

async function request(path: string, init: RequestInit = {}): Promise<unknown> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers },
  });
  const raw = await response.json().catch(() => null) as { message?: string; error?: string } | null;
  if (!response.ok) throw new OpsApiError(response.status, raw?.message ?? raw?.error ?? `Request failed (${response.status})`);
  return raw;
}

function parseList<T>(schema: CompatibleWireSchema<T>, raw: unknown, key: "items" | "penalties", label: string): T[] {
  const values = Array.isArray(raw)
    ? raw
    : typeof raw === "object" && raw !== null && key in raw
      ? (raw as Record<string, unknown>)[key]
      : null;
  if (!Array.isArray(values)) throw new Error(`Invalid ${label}: expected an array or ${key} envelope`);
  return values.map((value) => parseWith(schema, value, label));
}

export async function getBagCategoryConfigurations(): Promise<BagCategoryConfiguration[]> {
  return parseList(categorySchema, await request("/ops/api/logistics/bag-categories"), "items", "Bag Category response");
}

export async function saveBagCategoryConfiguration(input: BagCategoryConfiguration): Promise<BagCategoryConfiguration> {
  const value = parseWith(categorySchema, input, "Bag Category");
  return parseWith(categorySchema, await request("/ops/api/logistics/bag-categories", { method: "POST", body: JSON.stringify(value) }), "Bag Category response");
}

export async function getRunnerContractConfigurations(): Promise<RunnerContractRecord[]> {
  return parseList(runnerContractSchema, await request("/ops/api/logistics/runner-contracts"), "items", "Runner Contract response");
}

export async function saveRunnerContractConfiguration(input: RunnerContractConfiguration): Promise<RunnerContractRecord> {
  const value = parseWith(runnerContractSchema, input, "Runner Contract");
  if (value.effectiveFrom === undefined) throw new Error("Invalid Runner Contract: effectiveFrom is required");
  return parseWith(runnerContractSchema, await request("/ops/api/logistics/runner-contracts", { method: "POST", body: JSON.stringify(value) }), "Runner Contract response");
}

export async function updateRunnerContractConfiguration(contractId: string, input: RunnerContractConfiguration): Promise<RunnerContractRecord> {
  const value = parseWith(runnerContractSchema, input, "Runner Contract");
  if (value.effectiveFrom === undefined) throw new Error("Invalid Runner Contract: effectiveFrom is required");
  if (value.id !== contractId) throw new Error("Runner Contract id cannot change during an update");
  return parseWith(runnerContractSchema, await request(`/ops/api/logistics/runner-contracts/${encodeURIComponent(contractId)}`, { method: "PUT", body: JSON.stringify(value) }), "Runner Contract response");
}

export async function retireRunnerContractConfiguration(contractId: string): Promise<void> {
  const result = parseWith(z.object({ contractId: idSchema, active: z.literal(false) }).strict(), await request(`/ops/api/logistics/runner-contracts/${encodeURIComponent(contractId)}`, { method: "DELETE" }), "Runner Contract retirement");
  if (result.contractId !== contractId) throw new Error("The edge retired a different Runner Contract");
}

export async function saveLogisticsPointConfiguration(input: PointConfiguration): Promise<void> {
  const value = parseWith(pointSchema, input, "Point configuration");
  const response = parseWith(z.object({ id: z.string() }), await request("/ops/api/logistics/points", { method: "POST", body: JSON.stringify(value) }), "Point response");
  if (response.id !== value.id) throw new Error("The edge returned a different Point id");
}

export async function getRouteRestrictions(): Promise<RouteRestrictionRecord[]> {
  return parseList(routeRestrictionRecordSchema, await request("/ops/api/logistics/route-restrictions"), "items", "Route Restriction response");
}

export async function saveRouteRestriction(input: RouteRestrictionConfiguration): Promise<void> {
  const value = parseWith(routeRestrictionSchema, input, "Route Restriction");
  const response = parseWith(routeRestrictionSchema, await request("/ops/api/logistics/route-restrictions", { method: "POST", body: JSON.stringify(value) }), "Route Restriction response");
  if (response.originPointId !== value.originPointId || response.destinationPointId !== value.destinationPointId) throw new Error("The edge returned different Route Restriction endpoints");
}

export async function retireRouteRestriction(restrictionId: string): Promise<void> {
  const result = parseWith(z.object({ restrictionId: idSchema, active: z.literal(false) }).strict(), await request(`/ops/api/logistics/route-restrictions/${encodeURIComponent(restrictionId)}`, { method: "DELETE" }), "Route Restriction retirement");
  if (result.restrictionId !== restrictionId) throw new Error("The edge retired a different Route Restriction");
}

export async function getMarketPalletPolicies(): Promise<MarketPalletPolicyConfiguration[]> {
  return parseList(palletPolicySchema, await request("/ops/api/logistics/pallet-policies"), "items", "Market Pallet policy response");
}

export async function saveMarketPalletPolicy(input: MarketPalletPolicyConfiguration): Promise<void> {
  const value = parseWith(palletPolicySchema, input, "Market Pallet policy");
  const response = parseWith(palletPolicySchema, await request(`/ops/api/logistics/markets/${encodeURIComponent(value.marketId)}/pallet-policy`, { method: "PUT", body: JSON.stringify(value) }), "Market Pallet policy response");
  if (response.marketId !== value.marketId) throw new Error("The edge returned a different Market Pallet policy");
}

export async function getSellerPenaltyRecords(): Promise<SellerPenaltyRecord[]> {
  return parseList(penaltySchema, await request("/ops/api/logistics/seller-penalties"), "penalties", "Seller Penalty response");
}

export async function reviewSellerPenalty(input: SellerPenaltyReviewInput): Promise<SellerPenaltyRecord> {
  const value = parseWith(penaltyInputSchema, input, "Seller Penalty review");
  return parseWith(penaltySchema, await request("/ops/api/logistics/seller-penalties", { method: "POST", body: JSON.stringify(value) }), "Seller Penalty response");
}
