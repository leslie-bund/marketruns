import { z } from "zod";
import type { EpochInvalidator, EpochSelection, VersionedCache } from "@market-runs/redis";
import {
  BagCategorySchema,
  RouteRestrictionMutationSchema,
  MarketPalletPolicyMutationSchema,
  RunnerChannelSchema,
  RunnerLegSchema,
  TimestampSchema,
} from "@market-runs/proto";
export { RouteRestrictionMutationSchema, MarketPalletPolicyMutationSchema } from "@market-runs/proto";
import { issueCustodyChallenge, parseCustodyQrPayload } from "./custody-code.js";
import {
  LogisticsError,
  type CustodyConfirmationInput,
  type CustodyProofInput,
  type DispatchPolicyWrite,
  type LogisticsRepository,
  type ManualWorksheetReview,
  type OperatorScope,
  type OpsActor,
  type PackagingDiscrepancyWrite,
  type ParticipantActor,
  type PointStateCommand,
  type PointWrite,
  type RouteRestrictionWrite,
  type MarketPalletPolicyWrite,
  type RunnerActor,
  type RunnerContractWrite,
  type RunnerOfferView,
  type RunnerTripAssignmentView,
} from "./repository.js";
import type { RehearsalProvisioningChecklist, RehearsalProvisioningRequest } from "./provisioning.js";

const IdSchema = z.string().trim().min(1).max(200);
const GeoSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
}).strict();
const OperationalStateSchema = z.enum(["active", "paused", "closed"]);
const VerificationSchema = z.enum(["pending", "verified", "suspended"]);
const MarketIdsSchema = z.array(IdSchema).min(1).superRefine((marketIds, context) => {
  if (new Set(marketIds).size !== marketIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Market mappings must be unique" });
  }
});

export const LogisticsPointWriteSchema = z.object({
  id: IdSchema,
  kind: z.enum(["sortation", "consolidation"]),
  name: z.string().trim().min(1).max(200),
  location: GeoSchema,
  operationalState: OperationalStateSchema.default("active"),
  bagCapacity: z.number().int().positive(),
  usableVolumeCm3: z.number().finite().positive(),
  dailyRentKobo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  minimumStorageKobo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  storageMargin: z.object({ fixedKobo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), bps: z.number().int().min(0).max(10_000) }).strict().optional(),
  verification: VerificationSchema.default("pending"),
  verifiedBy: IdSchema.optional(),
  verifiedAt: TimestampSchema.optional(),
  verificationDueAt: TimestampSchema.nullish(),
  marketIds: MarketIdsSchema,
  organizationId: IdSchema.optional(),
}).strict();

export const LogisticsPointPatchSchema = z.object({
  kind: z.enum(["sortation", "consolidation"]).optional(),
  name: z.string().trim().min(1).max(200).optional(),
  location: GeoSchema.optional(),
  operationalState: OperationalStateSchema.optional(),
  bagCapacity: z.number().int().positive().optional(),
  usableVolumeCm3: z.number().finite().positive().optional(),
  dailyRentKobo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  minimumStorageKobo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  storageMargin: z.object({ fixedKobo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), bps: z.number().int().min(0).max(10_000) }).strict().optional(),
  verification: VerificationSchema.optional(),
  verificationDueAt: TimestampSchema.nullish(),
  marketIds: MarketIdsSchema.optional(),
  organizationId: IdSchema.optional(),
}).strict();

export const LogisticsPointCommandSchema = z.object({
  operationalState: OperationalStateSchema.optional(),
  verification: VerificationSchema.optional(),
  verificationDueAt: TimestampSchema.nullish(),
}).strict().refine((command) => Object.values(command).some((value) => value !== undefined), {
  message: "At least one Point state change is required",
});

const OrderedMarketPairSchema = z.tuple([IdSchema, IdSchema]).refine((marketIds) => marketIds[0] !== marketIds[1], {
  message: "Rehearsal Markets must be distinct",
});
const RehearsalProvisioningQueryFields = z.object({
  marketIds: OrderedMarketPairSchema,
  sortationPointIds: OrderedMarketPairSchema.optional(),
  expectedSharedSortationPointId: IdSchema.optional(),
}).strict();
export const RehearsalProvisioningQuerySchema = RehearsalProvisioningQueryFields.superRefine((input, context) => {
  if (!input.sortationPointIds && !input.expectedSharedSortationPointId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["sortationPointIds"], message: "Supply ordered Sortation Point ids or a shared Sortation Point id" });
  }
  if (input.sortationPointIds && input.expectedSharedSortationPointId &&
      input.sortationPointIds.some((pointId) => pointId !== input.expectedSharedSortationPointId)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["expectedSharedSortationPointId"], message: "Shared and ordered Sortation Point ids must not conflict" });
  }
});
export const RehearsalFixtureCommandSchema = RehearsalProvisioningQueryFields.extend({
  sortationPoints: z.tuple([LogisticsPointWriteSchema, LogisticsPointWriteSchema]).optional(),
  sharedSortationPoint: LogisticsPointWriteSchema.optional(),
  consolidationPoint: LogisticsPointWriteSchema,
  palletPolicies: z.tuple([MarketPalletPolicyMutationSchema, MarketPalletPolicyMutationSchema]),
}).strict().superRefine((input, context) => {
  const marketsMatch = (marketIds: readonly string[]) => marketIds.length === 2 &&
    marketIds[0] === input.marketIds[0] && marketIds[1] === input.marketIds[1];
  if (input.sortationPoints) {
    if (!input.sortationPointIds) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["sortationPointIds"], message: "Separate-sortation fixtures require ordered Sortation Point ids" });
      return;
    }
    input.sortationPoints.forEach((point, index) => {
      if (point.id !== input.sortationPointIds![index] || point.kind !== "sortation" || !point.marketIds.includes(input.marketIds[index]!)) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["sortationPoints", index], message: "Each Sortation Point must match its ordered id and explicit Market mapping" });
      }
    });
  } else {
    if (!input.sharedSortationPoint || !input.expectedSharedSortationPointId) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["sharedSortationPoint"], message: "Shared fixtures require a shared Sortation Point and its id" });
      return;
    }
    if (input.sharedSortationPoint.id !== input.expectedSharedSortationPointId || input.sharedSortationPoint.kind !== "sortation") {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["sharedSortationPoint"], message: "The expected shared Point must be a Sortation Point" });
    }
    if (!marketsMatch(input.sharedSortationPoint.marketIds)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["sharedSortationPoint", "marketIds"], message: "Shared Sortation mappings must equal the ordered rehearsal Markets" });
    }
  }
  if (input.consolidationPoint.kind !== "consolidation" || !marketsMatch(input.consolidationPoint.marketIds)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["consolidationPoint"], message: "Consolidation Point kind and mappings must match the rehearsal" });
  }
  input.palletPolicies.forEach((policy, index) => {
    if (policy.marketId !== input.marketIds[index]) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["palletPolicies", index], message: "Pallet policies must match the ordered rehearsal Markets" });
    }
  });
});

export const DispatchPolicyMutationSchema = z.object({
  id: IdSchema.optional(),
  marketId: IdSchema,
  leg: RunnerLegSchema,
  preferredChannel: RunnerChannelSchema.default("internal"),
  advantageWindowMs: z.number().int().positive().default(120_000),
  openWindowMs: z.number().int().positive().default(480_000),
  gigEnabled: z.boolean().default(false),
  active: z.boolean().default(true),
}).strict().refine((policy) => (policy.preferredChannel ?? "internal") === "internal" || policy.gigEnabled === true, {
  message: "Gig preference requires Gig supply to be enabled",
});
const RunnerRateSchema = z.object({
  amountKobo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  weightAmount: z.number().finite().positive(),
  weightUnitKg: z.number().finite().positive(),
  distanceKm: z.number().finite().positive(),
}).strict();
const FloorRateSchema = z.object({
  baseKobo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  perKilometerKobo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  perMinuteKobo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
}).strict();

export const RunnerContractMutationSchema = z.object({
  id: IdSchema,
  runnerId: IdSchema,
  leg: RunnerLegSchema,
  channel: RunnerChannelSchema,
  active: z.boolean().default(true),
  effectiveFrom: TimestampSchema,
  effectiveTo: TimestampSchema.nullish(),
  fixedConsignmentFeeKobo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  rate: RunnerRateSchema.optional(),
  floorRate: FloorRateSchema.optional(),
  bagCapacity: z.number().int().positive().nullish(),
  weightCapacityKg: z.number().finite().positive().nullish(),
  volumeCapacityCm3: z.number().finite().positive().nullish(),
}).strict().superRefine((contract, context) => {
  if (contract.leg === "second-mile" && (contract.weightCapacityKg == null || contract.volumeCapacityCm3 == null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Second-Mile Runner Contract requires weight and volume capacities", path: ["volumeCapacityCm3"] });
  }
  if (contract.leg === "second-mile" && contract.bagCapacity != null) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Second-Mile Runner Contract uses actual weight capacity, not bag capacity", path: ["bagCapacity"] });
  }
});

export const OfferDeclineSchema = z.object({ reason: z.string().trim().min(1).max(1000).optional() }).strict();
export const InventoryMovementMutationSchema = z.object({
  cartId: IdSchema,
  fromLocation: z.string().trim().min(1).max(160),
  toLocation: z.string().trim().min(1).max(160),
  note: z.string().trim().max(1000).optional(),
  idempotencyKey: IdSchema.optional(),
}).strict();
export const DispatchOfferMutationSchema = z.object({
  tripId: IdSchema,
  runnerId: IdSchema,
  idempotencyKey: IdSchema.optional(),
}).strict();

export const PackagingDiscrepancyMutationSchema = z.object({
  id: IdSchema.optional(),
  productId: IdSchema,
  cartId: IdSchema,
  observed: z.object({
    bagCount: z.number().int().positive(),
    verifiedWeightKg: z.number().finite().positive().optional(),
    lengthCm: z.number().finite().positive().optional(),
    widthCm: z.number().finite().positive().optional(),
    heightCm: z.number().finite().positive().optional(),
  }).strict(),
  evidenceRefs: z.array(z.string().trim().min(1).max(2048)).min(1).max(20),
}).strict();
export const PackagingDiscrepancyReviewSchema = z.object({ status: z.enum(["accepted", "resolved"]) }).strict();

export const CustodySubjectsMutationSchema = z.object({
  productIds: z.array(IdSchema).max(1000).optional(),
  cartIds: z.array(IdSchema).max(1000).optional(),
  palletIds: z.array(IdSchema).max(1000).optional(),
}).strict().superRefine((subjects, context) => {
  const ids = [...(subjects.productIds ?? []), ...(subjects.cartIds ?? []), ...(subjects.palletIds ?? [])];
  if (ids.length === 0) context.addIssue({ code: z.ZodIssueCode.custom, message: "At least one custody subject is required" });
  if (new Set(ids).size !== ids.length) context.addIssue({ code: z.ZodIssueCode.custom, message: "Custody subjects must be unique" });
});
export const CustodyChallengeMutationSchema = z.object({
  action: z.enum(["pickup", "sortation-receipt", "load", "consolidation-receipt", "delivery", "collection"]),
  subjects: CustodySubjectsMutationSchema,
  tripId: IdSchema.optional(),
}).strict();
export const CustodyProofMutationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("qr"), payload: z.string().trim().min(1).max(4096) }).strict(),
  z.object({ kind: z.literal("short-code"), challengeId: IdSchema, code: z.string().trim().min(8).max(8) }).strict(),
]);
export const CustodyVerifyMutationSchema = z.object({ proof: CustodyProofMutationSchema }).strict();
export const CustodyConfirmMutationSchema = z.object({
  proof: CustodyProofMutationSchema,
  photos: z.array(z.object({
    ref: z.string().trim().min(1).max(2048),
    capturedAt: TimestampSchema,
  }).strict()).min(1).max(10),
  connectivity: z.enum(["online", "offline"]).default("online"),
  idempotencyKey: IdSchema.optional(),
}).strict();

export type CustodyConfirmServiceInput = Omit<z.input<typeof CustodyConfirmMutationSchema>, "connectivity"> & {
  connectivity?: "online" | "offline" | undefined;
};

export const ManualWorksheetSubmissionSchema = z.object({
  category: z.enum(["second-mile", "consolidation"]),
  calculatedAmountKobo: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  adjustmentReason: z.string().trim().min(1).max(2000),
  approvalReference: z.string().trim().min(1).max(255),
  approvalEvidenceRef: z.string().trim().min(1).max(2048),
  externalReference: z.string().trim().min(1).max(255).nullish(),
  externalEvidenceRef: z.string().trim().min(1).max(2048).nullish(),
}).strict().superRefine((review, context) => {
  for (const field of ["externalReference", "externalEvidenceRef"] as const) {
    if (review.category === "consolidation" && !review[field]) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: "Consolidation review requires external payment evidence" });
    }
    if (review.category === "second-mile" && review[field] != null) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: "Second-Mile uses canonical Settlement, not external payment evidence" });
    }
  }
});

export interface LogisticsParticipant {
  id: string;
  role: "buyer" | "seller" | "runner" | "ops";
  source: "header" | "anonymous" | "session" | "unauthenticated";
}

export interface LogisticsDisplayRuntime {
  cache: VersionedCache;
  epochs: EpochInvalidator;
}

export interface LogisticsServiceOptions {
  repository: LogisticsRepository;
  custodySecret?: string;
  now?: () => number;
  newId?: () => string;
  redis?: LogisticsDisplayRuntime | null;
  waitUntil?: (promise: Promise<unknown>) => void;
}

export class LogisticsService {
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(private readonly options: LogisticsServiceOptions) {
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? crypto.randomUUID;
  }

  network() { return this.options.repository.network(this.now()); }
  points() { return this.options.repository.listPoints(this.now()); }
  routes() { return this.options.repository.listRoutes(this.now()); }
  bagCategories() { return this.options.repository.listBagCategories(); }
  runnerContracts() { return this.options.repository.listRunnerContracts(); }
  dispatchPolicies() { return this.options.repository.listDispatchPolicies(); }
  discrepancies() { return this.options.repository.listPackagingDiscrepancies(); }
  manualWorksheets() { return this.options.repository.listManualWorksheets(); }

  checkRehearsalProvisioning(input: z.input<typeof RehearsalProvisioningQuerySchema>): Promise<RehearsalProvisioningChecklist> {
    const value = RehearsalProvisioningQuerySchema.parse(input);
    const request: RehearsalProvisioningRequest = {
      marketIds: value.marketIds,
      ...(value.sortationPointIds ? { sortationPointIds: value.sortationPointIds } : {}),
      ...(value.expectedSharedSortationPointId ? { expectedSharedSortationPointId: value.expectedSharedSortationPointId } : {}),
      now: this.now(),
    };
    return this.options.repository.rehearsalProvisioning(request);
  }

  savePoint(operatorId: string, input: z.input<typeof LogisticsPointWriteSchema>) {
    const value: PointWrite = {
      id: input.id,
      kind: input.kind,
      name: input.name,
      location: input.location,
      operationalState: input.operationalState ?? "active",
      bagCapacity: input.bagCapacity,
      usableVolumeCm3: input.usableVolumeCm3,
      dailyRentKobo: input.dailyRentKobo ?? 0,
      minimumStorageKobo: input.minimumStorageKobo ?? 0,
      storageMargin: input.storageMargin ?? { fixedKobo: 0, bps: 0 },
      verification: input.verification ?? "pending",
      ...(input.verifiedBy !== undefined ? { verifiedBy: input.verifiedBy } : {}),
      ...(input.verifiedAt !== undefined ? { verifiedAt: input.verifiedAt } : {}),
      verificationDueAt: input.verificationDueAt ?? null,
      marketIds: input.marketIds,
      ...(input.organizationId !== undefined ? { organizationId: input.organizationId } : {}),
    };
    return this.options.repository.savePoint(this.ops(operatorId), value, this.now());
  }

  bindPointToOrganization(operatorId: string, pointId: string, organizationId: string) {
    return this.options.repository.bindPointToOrganization(this.ops(operatorId), pointId, organizationId, this.now());
  }

  async patchPoint(operatorId: string, pointId: string, patch: z.infer<typeof LogisticsPointPatchSchema>) {
    const current = (await this.options.repository.listPoints(this.now())).find((point) => point.id === pointId);
    if (!current) throw new LogisticsError(404, "not-found", "Logistics Point not found");
    const value = LogisticsPointWriteSchema.parse({
      id: pointId,
      kind: patch.kind ?? current.kind,
      name: patch.name ?? current.name,
      location: patch.location ?? current.location,
      operationalState: patch.operationalState ?? current.operationalState,
      bagCapacity: patch.bagCapacity ?? current.bagCapacity,
      usableVolumeCm3: patch.usableVolumeCm3 ?? current.usableVolumeCm3,
      dailyRentKobo: patch.dailyRentKobo ?? current.dailyRentKobo as number | undefined,
      minimumStorageKobo: patch.minimumStorageKobo ?? current.minimumStorageKobo as number | undefined,
      storageMargin: patch.storageMargin ?? current.storageMargin as { fixedKobo: number; bps: number } | undefined,
      verification: patch.verification ?? current.verification,
      ...(patch.verification === undefined && current.verifiedBy !== undefined && current.verifiedBy !== null ? { verifiedBy: current.verifiedBy as string } : {}),
      ...(patch.verification === undefined && current.verifiedAt !== undefined && current.verifiedAt !== null ? { verifiedAt: current.verifiedAt as number } : {}),
      verificationDueAt: patch.verificationDueAt === undefined ? current.verificationDueAt : patch.verificationDueAt,
      marketIds: patch.marketIds ?? current.marketIds,
      ...(patch.organizationId !== undefined ? { organizationId: patch.organizationId } : current.organizationId ? { organizationId: current.organizationId as string } : {}),
    });
    return this.savePoint(operatorId, value);
  }

  commandPoint(operatorId: string, pointId: string, command: z.input<typeof LogisticsPointCommandSchema>) {
    const value: PointStateCommand = {
      ...(command.operationalState !== undefined ? { operationalState: command.operationalState } : {}),
      ...(command.verification !== undefined ? { verification: command.verification } : {}),
      ...(command.verificationDueAt !== undefined ? { verificationDueAt: command.verificationDueAt } : {}),
    };
    return this.options.repository.commandPoint(this.ops(operatorId), pointId, value, this.now());
  }

  closePoint(operatorId: string, pointId: string) {
    return this.options.repository.closePoint(this.ops(operatorId), pointId, this.now());
  }

  routeRestrictions() { return this.options.repository.listRouteRestrictions(this.now()); }
  marketPalletPolicies() { return this.options.repository.listMarketPalletPolicies(); }

  async saveRouteRestriction(operatorId: string, input: z.input<typeof RouteRestrictionMutationSchema>) {
    const value: RouteRestrictionWrite = {
      id: input.id ?? `route-restriction:${this.newId()}`,
      originPointId: input.originPointId,
      destinationPointId: input.destinationPointId,
      reason: input.reason,
      active: input.active ?? true,
      effectiveFrom: input.effectiveFrom,
      effectiveTo: input.effectiveTo ?? null,
    };
    return this.options.repository.saveRouteRestriction(this.ops(operatorId), value, this.now());
  }

  retireRouteRestriction(operatorId: string, restrictionId: string) {
    return this.options.repository.retireRouteRestriction(this.ops(operatorId), restrictionId, this.now());
  }

  async saveMarketPalletPolicy(operatorId: string, input: z.input<typeof MarketPalletPolicyMutationSchema>) {
    const value: MarketPalletPolicyWrite = {
      marketId: input.marketId,
      maxWeightKg: input.maxWeightKg,
      maxVolumeCm3: input.maxVolumeCm3,
      maxCartCount: input.maxCartCount ?? null,
      maxBagCount: input.maxBagCount ?? null,
    };
    return this.options.repository.saveMarketPalletPolicy(this.ops(operatorId), value, this.now());
  }

  async provisionRehearsalFixture(operatorId: string, input: z.input<typeof RehearsalFixtureCommandSchema>) {
    const value = RehearsalFixtureCommandSchema.parse(input);
    const sortationInputs = value.sortationPoints ?? [value.sharedSortationPoint!];
    const sortationPoints = [];
    for (const point of sortationInputs) sortationPoints.push(await this.savePoint(operatorId, point));
    const consolidationPoint = await this.savePoint(operatorId, value.consolidationPoint);
    const palletPolicies = [];
    for (const policy of value.palletPolicies) palletPolicies.push(await this.saveMarketPalletPolicy(operatorId, policy));
    const provisioning = await this.checkRehearsalProvisioning({
      marketIds: value.marketIds,
      ...(value.sortationPointIds ? { sortationPointIds: value.sortationPointIds } : {}),
      ...(value.expectedSharedSortationPointId ? { expectedSharedSortationPointId: value.expectedSharedSortationPointId } : {}),
    });
    return {
      sortationPoints,
      ...(value.sharedSortationPoint ? { sharedSortationPoint: sortationPoints[0]! } : {}),
      consolidationPoint,
      palletPolicies,
      provisioning,
    };
  }

  saveBagCategory(operatorId: string, input: z.infer<typeof BagCategorySchema>) {
    return this.options.repository.saveBagCategory(this.ops(operatorId), input, this.now());
  }

  retireBagCategory(operatorId: string, categoryId: string) {
    return this.options.repository.retireBagCategory(this.ops(operatorId), categoryId, this.now());
  }

  saveRunnerContract(operatorId: string, input: z.input<typeof RunnerContractMutationSchema>) {
    const value: RunnerContractWrite = {
      id: input.id,
      runnerId: input.runnerId,
      leg: input.leg,
      channel: input.channel,
      active: input.active ?? true,
      effectiveFrom: input.effectiveFrom,
      effectiveTo: input.effectiveTo ?? null,
      ...(input.fixedConsignmentFeeKobo !== undefined ? { fixedConsignmentFeeKobo: input.fixedConsignmentFeeKobo } : {}),
      ...(input.rate !== undefined ? { rate: input.rate } : {}),
      ...(input.floorRate !== undefined ? { floorRate: input.floorRate } : {}),
      bagCapacity: input.bagCapacity ?? null,
      weightCapacityKg: input.weightCapacityKg ?? null,
      volumeCapacityCm3: input.volumeCapacityCm3 ?? null,
    };
    return this.options.repository.saveRunnerContract(this.ops(operatorId), value, this.now());
  }

  retireRunnerContract(operatorId: string, contractId: string) {
    return this.options.repository.retireRunnerContract(this.ops(operatorId), contractId, this.now());
  }

  saveDispatchPolicy(operatorId: string, input: z.input<typeof DispatchPolicyMutationSchema>) {
    const value: DispatchPolicyWrite = {
      ...(input.id !== undefined ? { id: input.id } : {}),
      marketId: input.marketId,
      leg: input.leg,
      preferredChannel: input.preferredChannel ?? "internal",
      advantageWindowMs: input.advantageWindowMs ?? 120_000,
      openWindowMs: input.openWindowMs ?? 480_000,
      gigEnabled: input.gigEnabled ?? false,
      active: input.active ?? true,
    };
    return this.options.repository.saveDispatchPolicy(this.ops(operatorId), value, this.now());
  }

  async retireDispatchPolicy(operatorId: string, policyId: string) {
    const current = (await this.options.repository.listDispatchPolicies()).find((policy) => policy.id === policyId);
    if (!current) throw new LogisticsError(404, "not-found", "Dispatch Policy not found");
    const input = DispatchPolicyMutationSchema.parse({ ...current, id: policyId, active: false });
    return this.saveDispatchPolicy(operatorId, input);
  }

  reviewDiscrepancy(operatorId: string, discrepancyId: string, status: "accepted" | "resolved") {
    return this.options.repository.reviewPackagingDiscrepancy(this.ops(operatorId), discrepancyId, status, this.now());
  }

  lockDeliveryGroup(operatorId: string, deliveryGroupId: string) {
    return this.options.repository.lockDeliveryGroup(this.ops(operatorId), deliveryGroupId, undefined, this.now());
  }

  reviewManualWorksheet(operatorId: string, worksheetId: string, review: z.infer<typeof ManualWorksheetSubmissionSchema>) {
    const value: ManualWorksheetReview = {
      ...review,
      externalReference: review.category === "consolidation" ? review.externalReference! : null,
      externalEvidenceRef: review.category === "consolidation" ? review.externalEvidenceRef! : null,
    };
    return this.options.repository.reviewManualWorksheet(this.ops(operatorId), worksheetId, value, this.now());
  }

  sellerTrips(participant: LogisticsParticipant) {
    return this.options.repository.listSellerTrips(this.participantActor(participant));
  }

  runnerOffers(participant: LogisticsParticipant, leg?: "first-mile" | "second-mile" | "last-mile") {
    return this.options.repository.listRunnerOffers(this.runner(participant), this.now(), leg);
  }

  runnerOffer(participant: LogisticsParticipant, offerId: string) {
    return this.options.repository.runnerOffer(this.runner(participant), offerId, this.now());
  }

  acceptRunnerOffer(participant: LogisticsParticipant, offerId: string) {
    return this.options.repository.acceptRunnerOffer(this.runner(participant), offerId, this.now());
  }

  declineRunnerOffer(participant: LogisticsParticipant, offerId: string) {
    return this.options.repository.declineRunnerOffer(this.runner(participant), offerId, this.now());
  }

  async runnerTripOffers(participant: LogisticsParticipant, leg?: "first-mile" | "second-mile" | "last-mile") {
    const actor = this.runner(participant);
    return this.cachedDisplay("runner-trips", JSON.stringify([participant.id, leg ?? null]), {
      runnerId: participant.id,
      config: true,
    }, async () => {
      const now = this.now();
      const [offers, assigned] = await Promise.all([
        this.options.repository.listRunnerOffers(actor, now, leg),
        this.options.repository.listRunnerAssignments(actor, now, leg),
      ]);
      return [
        ...offers.map((offer) => this.runnerTripProjection(offer)),
        ...assigned.map((trip) => this.runnerTripProjection(trip.offer, trip.assignment)),
      ];
    });
  }

  private async cachedDisplay<T>(endpoint: "runner-trips" | "buyer-group", key: string, epochs: EpochSelection, load: () => Promise<T>): Promise<T> {
    const redis = this.options.redis;
    if (!redis) return load();
    const result = await redis.cache.read({
      endpoint,
      key,
      epochs,
      load,
      ...(this.options.waitUntil ? { waitUntil: this.options.waitUntil } : {}),
    });
    if (result.status === "retry") {
      throw new LogisticsError(503, "display-refresh-required", `Display refresh is in progress; retry after ${result.retryAfterMs} ms (${result.reason})`);
    }
    return result.value;
  }

  assertRunnerCustodyCapture(participant: LogisticsParticipant, tripId: string) {
    return this.options.repository.assertRunnerCustodyCapture(this.runner(participant), tripId);
  }

  private runnerTripProjection(offer: RunnerOfferView, assignment: RunnerTripAssignmentView | null = null) {
    const cartIds = Array.isArray(offer.load.cartIds) ? offer.load.cartIds.map(String) : [];
    const palletIds = Array.isArray(offer.load.palletIds) ? offer.load.palletIds.map(String) :
      typeof offer.load.palletId === "string" ? [offer.load.palletId] : [];
    const deliveryGroups = new Map(offer.deliveryGroups.map((group) => [String(group.id), group]));
    return {
      offer,
      assignment,
      tripStatus: offer.tripStatus ?? (assignment ? "assigned" : "proposed"),
      custody: {
        cartIds,
        palletIds,
        deliveries: offer.route.stops.flatMap((stop) => {
          if (stop.kind !== "delivery" || !stop.deliveryGroupId) return [];
          const group = deliveryGroups.get(stop.deliveryGroupId);
          const stopCartIds = group && Array.isArray(group.cartIds) ? group.cartIds.map(String) : [];
          return [{ stopId: stop.id, deliveryGroupId: stop.deliveryGroupId, cartIds: stopCartIds }];
        }),
      },
      originLabel: offer.route.stops[0]?.pointId ?? offer.route.originPointId,
      destinationLabel: offer.route.stops.at(-1)?.pointId ?? offer.route.destinationPointId ?? offer.route.originPointId,
      load: {
        bagCount: Number(offer.load.bagCount),
        usedCapacity: offer.capacity.used,
        capacity: offer.capacity.limit,
        capacityUnit: offer.capacity.unit,
      },
      estimatedEarningsKobo: offer.earningSnapshot.amountKobo,
      earningsLabel: offer.route.leg === "last-mile" ? "Optimized trip earnings" : offer.route.leg === "first-mile" ? "Fixed consignment earnings" : "Fixed trip payable · same-day payment",
      ...(offer.route.leg === "second-mile" ? { cartStopCount: Math.max(0, offer.route.stops.length - 1) } :
        offer.route.leg === "first-mile" ? { consignmentCount: Number(offer.load.consignmentCount) } : {
          deliveryGroupStopCount: Array.isArray(offer.load.deliveryGroupIds) ? offer.load.deliveryGroupIds.length : 0,
        }),
    };
  }

  runnerTripSellerContacts(participant: LogisticsParticipant, tripId: string) {
    return this.options.repository.runnerTripSellerContacts(this.runner(participant), tripId);
  }

  async acceptRunnerTrip(participant: LogisticsParticipant, tripId: string) {
    const offers = await this.runnerOffers(participant);
    const offer = offers.find((candidate) => candidate.tripId === tripId);
    if (!offer) throw new LogisticsError(404, "offer-not-found", "Runner Trip Offer not found");
    await this.acceptRunnerOffer(participant, offer.id);
    return { offer: await this.runnerOffer(participant, offer.id) };
  }

  async declineRunnerTrip(participant: LogisticsParticipant, tripId: string) {
    const offers = await this.runnerOffers(participant);
    const offer = offers.find((candidate) => candidate.tripId === tripId);
    if (!offer) throw new LogisticsError(404, "offer-not-found", "Runner Trip Offer not found");
    await this.declineRunnerOffer(participant, offer.id);
    return { offer: await this.runnerOffer(participant, offer.id) };
  }

  async buyerDeliveryGroupStatus(participant: LogisticsParticipant, deliveryGroupId: string) {
    const view = await this.buyerDeliveryGroup(participant, deliveryGroupId);
    return {
      deliveryGroupId: view.deliveryGroupId,
      status: view.status,
      destination: {
        mode: view.destination.kind,
        label: view.destination.label,
        address: view.destination.label,
      },
      charges: view.charges,
      etaRange: view.etaRange,
      instructions: view.destination.instructions,
      updatedAt: view.updatedAt,
    };
  }

  buyerDeliveryGroup(participant: LogisticsParticipant, deliveryGroupId: string) {
    if (participant.role !== "buyer") throw new LogisticsError(403, "forbidden", "Buyer role is required");
    return this.cachedDisplay("buyer-group", JSON.stringify([participant.id, deliveryGroupId]), {
      groupId: deliveryGroupId,
    }, () => this.options.repository.buyerDeliveryGroup(participant.id, deliveryGroupId));
  }

  operatorScope(userId: string, organizationId: string, pointId: string) {
    return this.options.repository.resolveOperatorScope(userId, organizationId, pointId);
  }

  operatorPoints(userId: string, organizationId: string) {
    return this.options.repository.listOperatorPoints(userId, organizationId);
  }

  operatorDashboard(scope: OperatorScope, pointId: string) { return this.options.repository.operatorDashboard(scope, pointId, this.now()); }
  operatorIncomingCarts(scope: OperatorScope, pointId: string) { return this.options.repository.operatorIncomingCarts(scope, pointId); }
  operatorInventory(scope: OperatorScope, pointId: string) { return this.options.repository.operatorInventory(scope, pointId); }
  operatorRoutes(scope: OperatorScope, pointId: string) { return this.options.repository.operatorRoutes(scope, pointId, this.now()); }
  operatorRunnerAssociations(scope: OperatorScope, pointId: string) { return this.options.repository.operatorRunnerAssociations(scope, pointId); }
  operatorDiscrepancies(scope: OperatorScope, pointId: string) { return this.options.repository.listPackagingDiscrepancies(scope, pointId); }

  operatorInventoryMovement(scope: OperatorScope, pointId: string, input: z.infer<typeof InventoryMovementMutationSchema>, headerKey?: string) {
    const idempotencyKey = headerKey ?? input.idempotencyKey;
    if (!idempotencyKey) throw new LogisticsError(400, "idempotency-key-required", "Inventory movement requires an idempotency key");
    return this.options.repository.recordInventoryMovement(scope, pointId, {
      id: `inventory-movement:${idempotencyKey}`,
      cartId: input.cartId,
      fromLocation: input.fromLocation,
      toLocation: input.toLocation,
      ...(input.note !== undefined ? { note: input.note } : {}),
    }, this.now());
  }

  operatorDispatchOffer(scope: OperatorScope, pointId: string, input: z.infer<typeof DispatchOfferMutationSchema>, headerKey?: string) {
    const idempotencyKey = headerKey ?? input.idempotencyKey;
    if (!idempotencyKey) throw new LogisticsError(400, "idempotency-key-required", "Runner Offer creation requires an idempotency key");
    return this.options.repository.createDispatchOffer(scope, pointId, {
      offerId: `dispatch-offer:${idempotencyKey}`,
      tripId: input.tripId,
      runnerId: input.runnerId,
    }, this.now());
  }

  operatorRecordDiscrepancy(scope: OperatorScope, pointId: string, input: z.infer<typeof PackagingDiscrepancyMutationSchema>) {
    const value: PackagingDiscrepancyWrite = {
      id: input.id ?? `packaging-discrepancy:${this.newId()}`,
      productId: input.productId,
      cartId: input.cartId,
      observed: {
        bagCount: input.observed.bagCount,
        ...(input.observed.verifiedWeightKg !== undefined ? { verifiedWeightKg: input.observed.verifiedWeightKg } : {}),
        ...(input.observed.lengthCm !== undefined ? { lengthCm: input.observed.lengthCm } : {}),
        ...(input.observed.widthCm !== undefined ? { widthCm: input.observed.widthCm } : {}),
        ...(input.observed.heightCm !== undefined ? { heightCm: input.observed.heightCm } : {}),
      },
      evidenceRefs: input.evidenceRefs,
      recordedAt: this.now(),
    };
    return this.options.repository.recordPackagingDiscrepancy(scope, pointId, value);
  }

  operatorLockDeliveryGroup(scope: OperatorScope, pointId: string, deliveryGroupId: string) {
    return this.options.repository.lockDeliveryGroup(scope, deliveryGroupId, pointId, this.now());
  }

  async issueParticipantCustodyChallenge(participant: LogisticsParticipant, input: z.infer<typeof CustodyChallengeMutationSchema>) {
    const actor = this.participantActor(participant);
    return this.issueCustody(actor, input);
  }

  async issueOperatorCustodyChallenge(scope: OperatorScope, pointId: string, input: z.infer<typeof CustodyChallengeMutationSchema>) {
    return this.issueCustody(scope, input, pointId);
  }

  private async issueCustody(actor: ParticipantActor | OperatorScope, input: z.infer<typeof CustodyChallengeMutationSchema>, pointId?: string) {
    const secret = this.custodySecret();
    const now = this.now();
    const issued = await issueCustodyChallenge(secret, now);
    const stored = await this.options.repository.issueCustodyChallenge(actor, {
      id: issued.id,
      codeDigest: issued.codeDigest,
      action: input.action,
      subjects: {
        ...(input.subjects.productIds !== undefined ? { productIds: input.subjects.productIds } : {}),
        ...(input.subjects.cartIds !== undefined ? { cartIds: input.subjects.cartIds } : {}),
        ...(input.subjects.palletIds !== undefined ? { palletIds: input.subjects.palletIds } : {}),
      },
      ...(input.tripId !== undefined ? { tripId: input.tripId } : {}),
      ...(pointId !== undefined ? { pointId } : {}),
      issuedBy: actor.kind === "operator" ? actor.participantId : actor.id,
      issuedAt: issued.issuedAt,
      expiresAt: issued.expiresAt,
    });
    return { ...stored, code: issued.code, qrPayload: issued.qrPayload };
  }

  verifyParticipantCustody(participant: LogisticsParticipant, proof: CustodyProofInput) {
    return this.options.repository.verifyCustodyChallenge(this.participantActor(participant), this.normalizeProof(proof), this.custodySecret(), this.now());
  }

  verifyOperatorCustody(scope: OperatorScope, proof: CustodyProofInput) {
    return this.options.repository.verifyCustodyChallenge(scope, this.normalizeProof(proof), this.custodySecret(), this.now());
  }

  confirmParticipantCustody(participant: LogisticsParticipant, input: CustodyConfirmServiceInput, headerKey?: string) {
    return this.confirmCustody(this.participantActor(participant), input, headerKey);
  }

  confirmOperatorCustody(scope: OperatorScope, input: CustodyConfirmServiceInput, headerKey?: string) {
    return this.confirmCustody(scope, input, headerKey);
  }

  private confirmCustody(actor: ParticipantActor | OperatorScope, input: CustodyConfirmServiceInput, headerKey?: string) {
    const key = headerKey ?? input.idempotencyKey;
    if (!key) throw new LogisticsError(400, "idempotency-key-required", "Custody confirmation requires an idempotency key");
    const proof = this.normalizeProof(input.proof);
    const challengeId = proof.kind === "qr" ? parseCustodyQrPayload(proof.payload)?.challengeId : proof.challengeId;
    if (!challengeId) throw new LogisticsError(400, "invalid-challenge", "Custody QR payload is invalid");
    const value: CustodyConfirmationInput = {
      proof,
      code: proof.kind === "qr" ? parseCustodyQrPayload(proof.payload)!.code : proof.code,
      challengeId,
      photos: input.photos,
      eventId: `custody-event:${key}`,
      outboxId: `outbox:custody-event:${key}`,
      connectivity: input.connectivity ?? "online",
      occurredAt: this.now(),
    };
    return this.options.repository.confirmCustodyChallenge(actor, value, this.custodySecret(), this.now());
  }

  private normalizeProof(proof: CustodyProofInput): CustodyProofInput {
    if (proof.kind === "short-code") return proof;
    if (!parseCustodyQrPayload(proof.payload)) throw new LogisticsError(400, "invalid-challenge", "Custody QR payload is invalid");
    return proof;
  }

  private custodySecret(): string {
    const secret = this.options.custodySecret;
    if (!secret || secret.length < 32) {
      throw new LogisticsError(503, "custody-unconfigured", "LOGISTICS_CUSTODY_SECRET must contain at least 32 characters");
    }
    return secret;
  }

  private ops(id: string): OpsActor { return { kind: "ops", id }; }
  private runner(participant: LogisticsParticipant): RunnerActor {
    if (participant.role !== "runner") throw new LogisticsError(403, "forbidden", "Runner role is required");
    return { kind: "runner", id: participant.id };
  }
  private participantActor(participant: LogisticsParticipant): ParticipantActor {
    if (participant.role === "ops") throw new LogisticsError(403, "forbidden", "A marketplace Participant role is required");
    return { kind: "participant", id: participant.id, role: participant.role };
  }
}
