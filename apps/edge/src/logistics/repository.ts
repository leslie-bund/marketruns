import { sql, type SQL } from "drizzle-orm";
import { actualSecondMileWorksheet } from "@market-runs/domain";
import type { EpochInvalidation, EpochInvalidator } from "@market-runs/redis";
import {
  BagCategorySchema,
  LogisticsRouteSchema,
  RunnerChannelPreferenceSchema,
  RunnerChannelSchema,
  RunnerContractSchema,
  RunnerLegSchema,
  type BagCategory,
  type LogisticsRoute,
  type RunnerChannel,
  type RunnerContract,
  type RunnerLeg,
} from "@market-runs/proto";
import { channelMayAccept, runnerDispatchPolicy } from "./dispatch-policy.js";
import { custodyCodeMatches, parseCustodyQrPayload } from "./custody-code.js";
import { projectBuyerFulfillment, type BuyerFulfillmentProjection } from "./buyer-projection.js";
import {
  readRehearsalProvisioningChecklist,
  type RehearsalProvisioningChecklist,
  type RehearsalProvisioningRequest,
} from "./provisioning.js";
import type { LogisticsDatabase } from "./db.js";
import { planSecondMileLoadsAtPoint } from "./second-mile-planner.js";
import { linkedCaptureEvidenceMatches } from "./linked-capture-evidence.js";
import type { RunnerPresenceReader } from "./runner-presence.js";
import { DrizzleFulfillmentPayoutStore, settleCompletedRunnerAssignment } from "./payouts.js";

export class LogisticsError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "LogisticsError";
  }
}

export interface LogisticsInvalidationRuntime {
  epochs: EpochInvalidator;
}

export async function afterLogisticsCommit<T>(
  redis: LogisticsInvalidationRuntime | null | undefined,
  commit: () => Promise<T>,
  invalidation: EpochInvalidation | ((value: T) => EpochInvalidation),
): Promise<T> {
  const value = await commit();
  if (!redis) return value;
  const plan = typeof invalidation === "function" ? invalidation(value) : invalidation;
  if (!plan.config && !(plan.runnerIds?.length) && !(plan.groupIds?.length)) return value;
  await redis.epochs.afterCommit(async () => undefined, plan);
  return value;
}

export interface OpsActor {
  kind: "ops";
  id: string;
}

export interface RunnerActor {
  kind: "runner";
  id: string;
}

export interface ParticipantActor {
  kind: "participant";
  id: string;
  role: "buyer" | "seller" | "runner";
}

export interface OperatorScope {
  kind: "operator";
  participantId: string;
  userId: string;
  memberId: string;
  organizationId: string;
  pointId: string;
  role: "owner" | "manager" | "receiver" | "dispatcher" | "viewer";
}

export interface OperatorPointView {
  id: string;
  name: string;
  kind: string;
  operationalState: string;
  marketIds: string[];
}

export interface PointOrganizationBinding {
  pointId: string;
  organizationId: string;
  name: string;
  kind: string;
  alreadyBound: boolean;
}

export interface PointWrite {
  id: string;
  kind: "sortation" | "consolidation";
  name: string;
  location: { latitude: number; longitude: number };
  operationalState: "active" | "paused" | "closed";
  bagCapacity: number;
  usableVolumeCm3: number;
  dailyRentKobo?: number;
  minimumStorageKobo?: number;
  storageMargin?: { fixedKobo: number; bps: number };
  verification: "pending" | "verified" | "suspended";
  verifiedBy?: string;
  verifiedAt?: number;
  verificationDueAt?: number | null;
  marketIds: string[];
  organizationId?: string;
}

export interface PointStateCommand {
  operationalState?: "active" | "paused" | "closed";
  verification?: "pending" | "verified" | "suspended";
  verificationDueAt?: number | null;
}

export interface DispatchPolicyWrite {
  id?: string;
  marketId: string;
  leg: RunnerLeg;
  preferredChannel: RunnerChannel;
  advantageWindowMs: number;
  openWindowMs: number;
  gigEnabled: boolean;
  active: boolean;
}

export interface RunnerContractWrite {
  id: string;
  runnerId: string;
  leg: RunnerLeg;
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

export interface RunnerOfferView {
  id: string;
  tripId: string;
  runnerId: string;
  runnerChannel: RunnerChannel;
  channelPreference: "internal" | "gig" | "any";
  status: "open" | "accepted" | "expired" | "rejected";
  offeredAt: number;
  expiresAt: number;
  route: LogisticsRoute;
  fixedRunnerPayableKobo?: number;
  tripStatus?: string;
  load: Record<string, unknown>;
  capacity: { used: number; limit: number; unit: string };
  earningSnapshot: Record<string, unknown> & { runnerPayableKobo: number };
  deliveryGroups: Array<Record<string, unknown>>;
}

export interface RunnerTripAssignmentView {
  assignmentId: string;
  status: "assigned";
  acceptedAt: number;
}

export interface AssignedRunnerTripView {
  offer: RunnerOfferView;
  assignment: RunnerTripAssignmentView;
}

export interface RunnerSellerContact {
  storeId: string;
  displayName: string;
  email: string;
  pickupAddress: string | null;
  exchangePoint: string;
  pickupInstructions: string | null;
}

export interface CustodySubjectsInput {
  productIds?: string[];
  cartIds?: string[];
  palletIds?: string[];
}

export type CustodyProofInput =
  | { kind: "qr"; payload: string }
  | { kind: "short-code"; challengeId: string; code: string };

export interface CustodyChallengeWrite {
  id: string;
  codeDigest: string;
  action: "pickup" | "sortation-receipt" | "load" | "consolidation-receipt" | "delivery" | "collection";
  subjects: CustodySubjectsInput;
  tripId?: string;
  pointId?: string;
  issuedBy: string;
  issuedAt: number;
  expiresAt: number;
}

export interface CustodyConfirmationInput {
  proof: CustodyProofInput;
  code: string;
  challengeId: string;
  photos: Array<{ ref: string; capturedAt: number }>;
  eventId: string;
  outboxId: string;
  connectivity: "online" | "offline";
  occurredAt: number;
}

export interface PackagingDiscrepancyWrite {
  id: string;
  productId: string;
  cartId: string;
  observed: {
    bagCount: number;
    verifiedWeightKg?: number;
    lengthCm?: number;
    widthCm?: number;
    heightCm?: number;
  };
  evidenceRefs: string[];
  recordedAt: number;
}

export interface ManualWorksheetReview {
  category: "second-mile" | "consolidation";
  calculatedAmountKobo: number;
  adjustmentReason: string;
  approvalReference: string;
  approvalEvidenceRef: string;
  externalReference: string | null;
  externalEvidenceRef: string | null;
}

export interface RouteRestrictionWrite {
  id: string;
  originPointId: string;
  destinationPointId: string;
  reason: string;
  active: boolean;
  effectiveFrom: number;
  effectiveTo?: number | null;
}

export interface MarketPalletPolicyWrite {
  marketId: string;
  maxWeightKg: number;
  maxVolumeCm3: number;
  maxCartCount: number | null;
  maxBagCount: number | null;
}

export interface LogisticsRepository {
  network(now: number): Promise<Record<string, unknown>>;
  rehearsalProvisioning(input: RehearsalProvisioningRequest): Promise<RehearsalProvisioningChecklist>;
  listPoints(now: number): Promise<Array<Record<string, unknown>>>;
  savePoint(actor: OpsActor, point: PointWrite, now: number): Promise<Record<string, unknown>>;
  bindPointToOrganization(actor: OpsActor, pointId: string, organizationId: string, now: number): Promise<PointOrganizationBinding>;
  commandPoint(actor: OpsActor, pointId: string, command: PointStateCommand, now: number): Promise<Record<string, unknown>>;
  closePoint(actor: OpsActor, pointId: string, now: number): Promise<void>;
  listRouteRestrictions(now: number): Promise<Array<Record<string, unknown>>>;
  saveRouteRestriction(actor: OpsActor, restriction: RouteRestrictionWrite, now: number): Promise<Record<string, unknown>>;
  retireRouteRestriction(actor: OpsActor, restrictionId: string, now: number): Promise<void>;
  listMarketPalletPolicies(): Promise<Array<Record<string, unknown>>>;
  saveMarketPalletPolicy(actor: OpsActor, policy: MarketPalletPolicyWrite, now: number): Promise<Record<string, unknown>>;
  listRoutes(now: number): Promise<Array<Record<string, unknown>>>;
  listBagCategories(): Promise<BagCategory[]>;
  saveBagCategory(actor: OpsActor, category: BagCategory, now: number): Promise<BagCategory>;
  retireBagCategory(actor: OpsActor, categoryId: string, now: number): Promise<void>;
  listRunnerContracts(): Promise<RunnerContract[]>;
  saveRunnerContract(actor: OpsActor, contract: RunnerContractWrite, now: number): Promise<RunnerContract>;
  retireRunnerContract(actor: OpsActor, contractId: string, now: number): Promise<void>;
  listDispatchPolicies(): Promise<Array<Record<string, unknown>>>;
  saveDispatchPolicy(actor: OpsActor, policy: DispatchPolicyWrite, now: number): Promise<Record<string, unknown>>;
  listSellerTrips(actor: ParticipantActor): Promise<Array<Record<string, unknown>>>;
  listRunnerOffers(actor: RunnerActor, now: number, leg?: RunnerLeg): Promise<RunnerOfferView[]>;
  listFirstMileRunnerAssignments(actor: RunnerActor, now: number): Promise<AssignedRunnerTripView[]>;
  listRunnerAssignments(actor: RunnerActor, now: number, leg?: RunnerLeg): Promise<AssignedRunnerTripView[]>;
  assertRunnerCustodyCapture(actor: RunnerActor, tripId: string): Promise<void>;
  runnerTripSellerContacts(actor: RunnerActor, tripId: string): Promise<{ tripId: string; sellers: RunnerSellerContact[] }>;
  runnerOffer(actor: RunnerActor, offerId: string, now: number): Promise<RunnerOfferView>;
  acceptRunnerOffer(actor: RunnerActor, offerId: string, now: number): Promise<Record<string, unknown>>;
  declineRunnerOffer(actor: RunnerActor, offerId: string, now: number): Promise<Record<string, unknown>>;
  buyerDeliveryGroup(buyerId: string, deliveryGroupId: string): Promise<BuyerFulfillmentProjection>;
  resolveOperatorScope(userId: string, organizationId: string, pointId: string): Promise<OperatorScope>;
  listOperatorPoints(userId: string, organizationId: string): Promise<OperatorPointView[]>;
  operatorDashboard(scope: OperatorScope, pointId: string, now: number): Promise<Record<string, unknown>>;
  operatorIncomingCarts(scope: OperatorScope, pointId: string): Promise<Array<Record<string, unknown>>>;
  operatorInventory(scope: OperatorScope, pointId: string): Promise<Record<string, unknown>>;
  recordInventoryMovement(scope: OperatorScope, pointId: string, input: { id: string; cartId: string; fromLocation: string; toLocation: string; note?: string }, now: number): Promise<Record<string, unknown>>;
  operatorRoutes(scope: OperatorScope, pointId: string, now: number): Promise<Array<Record<string, unknown>>>;
  operatorRunnerAssociations(scope: OperatorScope, pointId: string): Promise<Array<Record<string, unknown>>>;
  createDispatchOffer(scope: OperatorScope, pointId: string, input: { offerId: string; tripId: string; runnerId: string }, now: number): Promise<Record<string, unknown>>;
  listPackagingDiscrepancies(scope?: OperatorScope, pointId?: string): Promise<Array<Record<string, unknown>>>;
  recordPackagingDiscrepancy(scope: OperatorScope, pointId: string, input: PackagingDiscrepancyWrite): Promise<Record<string, unknown>>;
  reviewPackagingDiscrepancy(actor: OpsActor, discrepancyId: string, status: "accepted" | "resolved", now: number): Promise<Record<string, unknown>>;
  lockDeliveryGroup(actor: OpsActor | OperatorScope, deliveryGroupId: string, pointId: string | undefined, now: number): Promise<Record<string, unknown>>;
  issueCustodyChallenge(actor: ParticipantActor | OperatorScope, challenge: CustodyChallengeWrite): Promise<Record<string, unknown>>;
  verifyCustodyChallenge(actor: ParticipantActor | OperatorScope, proof: CustodyProofInput, secret: string, now: number): Promise<Record<string, unknown>>;
  confirmCustodyChallenge(actor: ParticipantActor | OperatorScope, input: CustodyConfirmationInput, secret: string, now: number): Promise<Record<string, unknown>>;
  listManualWorksheets(): Promise<Array<Record<string, unknown>>>;
  reviewManualWorksheet(actor: OpsActor, worksheetId: string, review: ManualWorksheetReview, now: number): Promise<Record<string, unknown>>;
}

type Row = Record<string, unknown>;
type Transaction = Parameters<Parameters<LogisticsDatabase["transaction"]>[0]>[0];
type Executor = LogisticsDatabase | Transaction;

const OPERATOR_ROLES = new Set(["owner", "manager", "receiver", "dispatcher", "viewer"]);
const text = (value: unknown): string => String(value);
const numeric = (value: unknown): number => Number(value);
const millis = (value: unknown): number => value instanceof Date ? value.getTime() : new Date(String(value)).getTime();
const date = (value: number | null | undefined): string | null => value === null || value === undefined ? null : new Date(value).toISOString();
const textArray = (values: readonly string[]): string => `{${values.map((value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
const optional = <T>(value: T | null): T | undefined => value === null ? undefined : value;

async function rows(executor: Executor, query: SQL): Promise<Row[]> {
  const result = await executor.execute(query);
  return Array.isArray(result) ? result as Row[] : Array.from(result as unknown as Iterable<Row>);
}

async function one(executor: Executor, query: SQL): Promise<Row | null> {
  return (await rows(executor, query))[0] ?? null;
}

function parseJson<T>(value: T): T {
  if (typeof value !== "string") return value;
  return JSON.parse(value) as T;
}

function requireRow(row: Row | null, message: string): Row {
  if (!row) throw new LogisticsError(404, "not-found", message);
  return row;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function sameNumbers(left: Record<string, unknown>, right: Record<string, unknown>, keys: string[]): boolean {
  return keys.every((key) => Number.isFinite(numeric(left[key])) && numeric(left[key]) === numeric(right[key]));
}

function offeredContractCommercialsMatch(
  contract: Row,
  leg: string,
  earning: Record<string, unknown>,
  rawSnapshot: Record<string, unknown>,
): boolean {
  const calculation = record(earning.calculation);
  const payable = numeric(earning.runnerPayableKobo ?? earning.amountKobo);
  if (!calculation || !Number.isSafeInteger(payable) || payable < 0) return false;
  if (leg === "first-mile") {
    const consignmentCount = numeric(calculation.consignmentCount);
    const fixedFee = numeric(calculation.fixedConsignmentFeeKobo);
    return Number.isSafeInteger(consignmentCount) && consignmentCount > 0 &&
      Number.isSafeInteger(fixedFee) && fixedFee >= 0 && fixedFee === numeric(contract.fixed_consignment_fee_kobo) &&
      consignmentCount * fixedFee === payable;
  }
  if (leg === "second-mile") {
    const contractIds = Array.isArray(calculation.contractIds) ? calculation.contractIds.map(String) : [];
    if (contractIds.length > 0 && Number.isFinite(numeric(calculation.normalizedAverageRate)) &&
        Number.isFinite(numeric(calculation.distanceMeters)) && Number.isFinite(numeric(calculation.durationMs))) {
      const snapshots = Array.isArray(calculation.contractSnapshots) ? calculation.contractSnapshots as Array<Record<string, unknown>> : [];
      if (snapshots.length === 0) return contractIds.includes(`${text(contract.id)}@${numeric(contract.version ?? 1)}`);
      const original = snapshots.find((snapshot) => text(snapshot.id) === text(contract.id) && contractIds.includes(`${text(snapshot.id)}@${numeric(snapshot.version ?? 1)}`));
      if (!original) return false;
      const originalRate = record(original.rate);
      const currentRate = record({
        amountKobo: contract.rate_amount_kobo,
        weightAmount: contract.rate_weight_amount,
        weightUnitKg: contract.rate_weight_unit_kg,
        distanceKm: contract.rate_distance_km,
      });
      return originalRate !== null && currentRate !== null &&
        sameNumbers(originalRate, currentRate, ["amountKobo", "weightAmount", "weightUnitKg", "distanceKm"]) &&
        numeric(original.weightCapacityKg) === numeric(contract.weight_capacity_kg) &&
        numeric(original.volumeCapacityCm3) === numeric(contract.volume_capacity_cm3);
    }
    const rate = record(calculation.rate);
    const referenceWeightKg = numeric(calculation.referenceWeightKg);
    const routeKm = numeric(calculation.routeKm);
    if (!rate || !Number.isFinite(referenceWeightKg) || referenceWeightKg <= 0 || !Number.isFinite(routeKm) || routeKm < 0) return false;
    const contractRate = {
      amountKobo: contract.rate_amount_kobo,
      weightAmount: contract.rate_weight_amount,
      weightUnitKg: contract.rate_weight_unit_kg,
      distanceKm: contract.rate_distance_km,
    };
    if (!sameNumbers(rate, contractRate, ["amountKobo", "weightAmount", "weightUnitKg", "distanceKm"])) return false;
    const normalized = numeric(rate.amountKobo) / (numeric(rate.weightAmount) * numeric(rate.weightUnitKg) * numeric(rate.distanceKm));
    return Math.ceil(referenceWeightKg * routeKm * normalized) === payable;
  }
  if (leg === "last-mile") {
    const floorRate = record(calculation.floorRate);
    const distanceMeters = numeric(calculation.distanceMeters);
    const durationMs = numeric(calculation.durationMs);
    const contractFloor = parseJson(contract.floor_rate as Record<string, unknown>);
    if (!floorRate || !contractFloor || !Number.isFinite(distanceMeters) || distanceMeters < 0 || !Number.isFinite(durationMs) || durationMs < 0) return false;
    if (!sameNumbers(floorRate, contractFloor, ["baseKobo", "perKilometerKobo", "perMinuteKobo"])) return false;
    const snapshotCapacity = record(rawSnapshot.capacity);
    if (snapshotCapacity && numeric(snapshotCapacity.limit) !== numeric(contractFloor.bagCapacity)) return false;
    return Math.ceil(
      numeric(floorRate.baseKobo) + (distanceMeters / 1000) * numeric(floorRate.perKilometerKobo) +
      (durationMs / 60_000) * numeric(floorRate.perMinuteKobo),
    ) === payable;
  }
  return false;
}

function offeredLoad(rawSnapshot: Record<string, unknown>, fallback: Record<string, unknown>): Record<string, unknown> {
  if (rawSnapshot.load === undefined) return fallback;
  const load = record(rawSnapshot.load);
  if (!load) throw new LogisticsError(503, "offer-incomplete", "Runner Offer has an invalid load snapshot");
  return load;
}

function offeredCapacity(
  rawSnapshot: Record<string, unknown>,
  fallback: { used: number; limit: number; unit: string },
  actualUsed: number,
  unit: string,
): { used: number; limit: number; unit: string } {
  if (rawSnapshot.capacity === undefined) return fallback;
  const snapshot = record(rawSnapshot.capacity);
  const used = numeric(snapshot?.used);
  const limit = numeric(snapshot?.limit);
  if (!snapshot || snapshot.unit !== unit || used !== actualUsed || !Number.isSafeInteger(limit) || limit <= 0) {
    throw new LogisticsError(503, "offer-incomplete", "Runner Offer capacity snapshot does not match its routed load");
  }
  return { used, limit, unit };
}

async function appendOutbox(
  tx: Transaction,
  input: { id: string; aggregateType: string; aggregateId: string; eventType: string; dedupeKey: string; payload: unknown; now: number },
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO fulfillment_outbox (
      id, aggregate_type, aggregate_id, event_type, dedupe_key, payload, status, available_at, created_at
    ) VALUES (
      ${input.id}, ${input.aggregateType}, ${input.aggregateId}, ${input.eventType}, ${input.dedupeKey},
      ${JSON.stringify(input.payload)}::jsonb, 'pending', ${date(input.now)}, ${date(input.now)}
    )
    ON CONFLICT (dedupe_key) DO NOTHING
  `);
}

function operatorRoleCan(role: OperatorScope["role"], permission: "custody" | "inventory" | "dispatch" | "manage"): boolean {
  if (role === "owner" || role === "manager") return true;
  if (permission === "custody" || permission === "inventory") return role === "receiver";
  if (permission === "dispatch") return role === "dispatcher";
  return false;
}

export class PostgresLogisticsRepository implements LogisticsRepository {
  constructor(
    private readonly db: LogisticsDatabase,
    private readonly redis?: LogisticsInvalidationRuntime | null,
    private readonly presence?: RunnerPresenceReader,
  ) {}

  rehearsalProvisioning(input: RehearsalProvisioningRequest): Promise<RehearsalProvisioningChecklist> {
    return readRehearsalProvisioningChecklist(this.db, input);
  }

  async network(now: number) {
    const [markets, facilities, dispatchPolicies] = await Promise.all([
      rows(this.db, sql`
        SELECT id, name, active, center_latitude, center_longitude, geofence_radius_meters
        FROM markets
        WHERE center_latitude IS NOT NULL AND center_longitude IS NOT NULL
        ORDER BY name, id
      `),
      this.listPoints(now),
      this.listDispatchPolicies(),
    ]);
    const mappedMarkets = markets.map((market) => ({
      id: text(market.id),
      name: text(market.name),
      kind: "market",
      active: Boolean(market.active),
      location: { latitude: numeric(market.center_latitude), longitude: numeric(market.center_longitude) },
      radiusMeters: numeric(market.geofence_radius_meters),
    }));
    return {
      markets: mappedMarkets,
      facilities,
      points: [...mappedMarkets, ...facilities],
      dispatchPolicies,
    };
  }

  async listPoints(now: number) {
    const result = await rows(this.db, sql`
      SELECT p.*, COALESCE((
        SELECT jsonb_agg(mapping.market_id ORDER BY (mapping.market_id = p.market_id) DESC, mapping.market_id)
        FROM logistics_market_points mapping WHERE mapping.point_id = p.id
      ), jsonb_build_array(p.market_id)) AS market_ids
      FROM logistics_network_points p
      ORDER BY p.kind, p.name, p.id
    `);
    return result.map((point) => {
      const verificationDueAt = point.verification_due_at === null ? null : millis(point.verification_due_at);
      const operational = point.operational_state === "active";
      const verified = point.verification === "verified" && (verificationDueAt === null || verificationDueAt > now);
      const storageMargin = parseJson((point.storage_margin_snapshot ?? {}) as Record<string, number>);
      return {
        id: text(point.id),
        name: text(point.name),
        kind: text(point.kind),
        active: operational,
        operational: operational && verified,
        operationalState: text(point.operational_state),
        verification: text(point.verification),
        verifiedBy: optional(point.verified_by as string | null),
        verifiedAt: point.verified_at === null ? null : millis(point.verified_at),
        verificationDueAt,
        candidateForNewRoutes: operational && verified,
        location: { latitude: numeric(point.latitude), longitude: numeric(point.longitude) },
        bagCapacity: numeric(point.bag_capacity),
        usableVolumeCm3: numeric(point.usable_volume_cm3),
        dailyRentKobo: numeric(point.daily_rent_kobo ?? 0),
        minimumStorageKobo: numeric(point.minimum_storage_kobo ?? 0),
        storageMargin: {
          fixedKobo: numeric(storageMargin.fixedKobo ?? 0),
          bps: numeric(storageMargin.bps ?? 0),
        },
        marketIds: parseJson(point.market_ids as string[]),
        organizationId: optional(point.organization_id as string | null),
      };
    });
  }

  async savePoint(actor: OpsActor, point: PointWrite, now: number) {
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      await this.savePointInTransaction(tx, actor, point, now);
      const saved = requireRow(await one(tx, sql`SELECT * FROM logistics_network_points WHERE id = ${point.id}`), "Logistics Point was not saved");
      await appendOutbox(tx, {
        id: `outbox:point-saved:${point.id}:${now}`,
        aggregateType: "logistics-point",
        aggregateId: point.id,
        eventType: "logistics.point.saved",
        dedupeKey: `logistics.point.saved:${point.id}:${now}`,
        payload: { actorId: actor.id, pointId: point.id, marketIds: point.marketIds },
        now,
      });
      return { id: text(saved.id) };
    }).then(async () => (await this.listPoints(now)).find((candidate) => candidate.id === point.id)!), { config: true });
  }

  async bindPointToOrganization(actor: OpsActor, pointId: string, organizationId: string, now: number) {
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const point = await one(tx, sql`
        SELECT id, name, kind, organization_id
        FROM logistics_network_points
        WHERE id = ${pointId}
        FOR UPDATE
      `);
      if (!point) throw new LogisticsError(404, "not-found", "Logistics Point not found");
      const existingOrganizationId = point.organization_id === null ? null : text(point.organization_id);
      if (existingOrganizationId !== null && existingOrganizationId !== organizationId) {
        throw new LogisticsError(409, "point-organization-conflict", "The Logistics Point is already mapped to another Organization");
      }
      if (existingOrganizationId === null) {
        await tx.execute(sql`
          UPDATE logistics_network_points
          SET organization_id = ${organizationId}, updated_at = ${date(now)}
          WHERE id = ${pointId}
        `);
      }
      await appendOutbox(tx, {
        id: `outbox:point-organization-bound:${pointId}:${organizationId}`,
        aggregateType: "logistics-point",
        aggregateId: pointId,
        eventType: "logistics.point.organization-bound",
        dedupeKey: `logistics.point.organization-bound:${pointId}:${organizationId}`,
        payload: { actorId: actor.id, pointId, organizationId, alreadyBound: existingOrganizationId !== null },
        now,
      });
      return {
        pointId,
        organizationId,
        name: text(point.name),
        kind: text(point.kind),
        alreadyBound: existingOrganizationId !== null,
      };
    }), { config: true });
  }

  private async savePointInTransaction(tx: Transaction, actor: OpsActor, point: PointWrite, now: number): Promise<void> {
    if (point.marketIds.length === 0 || new Set(point.marketIds).size !== point.marketIds.length) {
      throw new LogisticsError(400, "invalid-market-mappings", "Point Market mappings must be nonempty and unique");
    }
    const marketRows = await rows(tx, sql`SELECT id FROM markets WHERE id = ANY(${textArray(point.marketIds)}::text[])`);
    if (marketRows.length !== point.marketIds.length) {
      throw new LogisticsError(409, "unknown-market", "Every Point mapping must name an existing Market");
    }
    const verifiedBy = point.verification === "verified" ? point.verifiedBy ?? actor.id : null;
    const verifiedAt = point.verification === "verified" ? point.verifiedAt ?? now : null;
    if (point.verification === "verified" && point.verificationDueAt === null || point.verification === "verified" && point.verificationDueAt === undefined) {
      throw new LogisticsError(409, "verification-due-required", "Verified Points require a verification due timestamp");
    }
    await tx.execute(sql`
      INSERT INTO logistics_network_points (
        id, market_id, organization_id, kind, name, latitude, longitude, operational_state, bag_capacity, usable_volume_cm3,
        daily_rent_kobo, minimum_storage_kobo, storage_margin_snapshot,
        verification, verified_by, verified_at, verification_due_at, created_at, updated_at
      ) VALUES (
        ${point.id}, ${point.marketIds[0]!}, ${point.organizationId ?? null}, ${point.kind}, ${point.name}, ${point.location.latitude}, ${point.location.longitude},
        ${point.operationalState}, ${point.bagCapacity}, ${point.usableVolumeCm3},
        ${point.dailyRentKobo ?? 0}, ${point.minimumStorageKobo ?? 0}, ${JSON.stringify(point.storageMargin ?? { fixedKobo: 0, bps: 0 })}::jsonb, ${point.verification},
        ${verifiedBy}, ${date(verifiedAt)}, ${date(point.verificationDueAt)}, ${date(now)}, ${date(now)}
      )
      ON CONFLICT (id) DO UPDATE SET
        kind = EXCLUDED.kind, name = EXCLUDED.name, latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude,
        market_id = EXCLUDED.market_id, organization_id = EXCLUDED.organization_id,
        operational_state = EXCLUDED.operational_state, bag_capacity = EXCLUDED.bag_capacity,
        usable_volume_cm3 = EXCLUDED.usable_volume_cm3,
        daily_rent_kobo = EXCLUDED.daily_rent_kobo, minimum_storage_kobo = EXCLUDED.minimum_storage_kobo,
        storage_margin_snapshot = EXCLUDED.storage_margin_snapshot, verification = EXCLUDED.verification,
        verified_by = EXCLUDED.verified_by, verified_at = EXCLUDED.verified_at,
        verification_due_at = EXCLUDED.verification_due_at, updated_at = EXCLUDED.updated_at
    `);
    await tx.execute(sql`DELETE FROM logistics_market_points WHERE point_id = ${point.id}`);
    await tx.execute(sql`
      INSERT INTO logistics_market_points (point_id, market_id)
      SELECT ${point.id}, market_id FROM unnest(${textArray(point.marketIds)}::text[]) AS mapping(market_id)
    `);
  }

  async commandPoint(actor: OpsActor, pointId: string, command: PointStateCommand, now: number) {
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const current = requireRow(await one(tx, sql`SELECT * FROM logistics_network_points WHERE id = ${pointId} FOR UPDATE`), "Logistics Point not found");
      const verification = command.verification ?? text(current.verification) as PointWrite["verification"];
      const verificationDueAt = command.verificationDueAt === undefined ? current.verification_due_at : date(command.verificationDueAt);
      if (verification === "verified" && verificationDueAt === null) {
        throw new LogisticsError(409, "verification-due-required", "Verified Points require a verification due timestamp");
      }
      await tx.execute(sql`
        UPDATE logistics_network_points SET
          operational_state = ${command.operationalState ?? text(current.operational_state)},
          verification = ${verification},
          verified_by = ${verification === "verified" ? text(current.verified_by ?? actor.id) : null},
          verified_at = ${verification === "verified" ? date(current.verified_at ? millis(current.verified_at) : now) : null},
          verification_due_at = ${verificationDueAt},
          updated_at = ${date(now)}
        WHERE id = ${pointId}
      `);
      await appendOutbox(tx, {
        id: `outbox:point-command:${pointId}:${now}`,
        aggregateType: "logistics-point",
        aggregateId: pointId,
        eventType: "logistics.point.commanded",
        dedupeKey: `logistics.point.commanded:${pointId}:${now}`,
        payload: { actorId: actor.id, pointId, command },
        now,
      });
    }).then(async () => {
      const point = (await this.listPoints(now)).find((candidate) => candidate.id === pointId);
      if (!point) throw new LogisticsError(404, "not-found", "Logistics Point not found");
      return point;
    }), { config: true });
  }

  async closePoint(actor: OpsActor, pointId: string, now: number) {
    await this.commandPoint(actor, pointId, { operationalState: "closed" }, now);
  }

  async listRouteRestrictions(now: number) {
    const result = await rows(this.db, sql`
      SELECT * FROM logistics_route_restrictions ORDER BY origin_point_id, destination_point_id, created_at, id
    `);
    return result.map((row) => ({
      id: text(row.id),
      originPointId: text(row.origin_point_id),
      destinationPointId: text(row.destination_point_id),
      reason: text(row.reason),
      active: Boolean(row.active),
      currentlyEffective: Boolean(row.active) && millis(row.effective_from) <= now &&
        (row.effective_to === null || millis(row.effective_to) > now),
      effectiveFrom: millis(row.effective_from),
      effectiveTo: row.effective_to === null ? null : millis(row.effective_to),
      createdBy: text(row.created_by),
      createdAt: millis(row.created_at),
    }));
  }

  async saveRouteRestriction(actor: OpsActor, restriction: RouteRestrictionWrite, now: number) {
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const points = await rows(tx, sql`
        SELECT id FROM logistics_network_points
        WHERE id = ANY(${textArray([restriction.originPointId, restriction.destinationPointId])}::text[])
      `);
      if (points.length !== 2 || restriction.originPointId === restriction.destinationPointId) {
        throw new LogisticsError(409, "unknown-point", "Route Restriction requires two distinct existing Points");
      }
      if (restriction.active) await tx.execute(sql`
        UPDATE logistics_route_restrictions SET active = false
        WHERE origin_point_id = ${restriction.originPointId} AND destination_point_id = ${restriction.destinationPointId}
          AND id <> ${restriction.id} AND active = true
      `);
      await tx.execute(sql`
        INSERT INTO logistics_route_restrictions (
          id, origin_point_id, destination_point_id, reason, active, effective_from, effective_to, created_by, created_at
        ) VALUES (
          ${restriction.id}, ${restriction.originPointId}, ${restriction.destinationPointId}, ${restriction.reason},
          ${restriction.active}, ${date(restriction.effectiveFrom)}, ${date(restriction.effectiveTo ?? null)}, ${actor.id}, ${date(now)}
        ) ON CONFLICT (id) DO UPDATE SET
          origin_point_id = EXCLUDED.origin_point_id, destination_point_id = EXCLUDED.destination_point_id,
          reason = EXCLUDED.reason, active = EXCLUDED.active, effective_from = EXCLUDED.effective_from,
          effective_to = EXCLUDED.effective_to, created_by = EXCLUDED.created_by
      `);
      await appendOutbox(tx, {
        id: `outbox:route-restriction:${restriction.id}:${now}`,
        aggregateType: "route-restriction",
        aggregateId: restriction.id,
        eventType: "logistics.route-restriction.saved",
        dedupeKey: `logistics.route-restriction.saved:${restriction.id}:${now}`,
        payload: { actorId: actor.id, restrictionId: restriction.id, active: restriction.active },
        now,
      });
      const stored = requireRow(await one(tx, sql`SELECT * FROM logistics_route_restrictions WHERE id = ${restriction.id}`), "Route Restriction was not saved");
      return {
        id: text(stored.id),
        originPointId: text(stored.origin_point_id),
        destinationPointId: text(stored.destination_point_id),
        reason: text(stored.reason),
        active: Boolean(stored.active),
        effectiveFrom: millis(stored.effective_from),
        effectiveTo: stored.effective_to === null ? null : millis(stored.effective_to),
        createdBy: text(stored.created_by),
        createdAt: millis(stored.created_at),
      };
    }), { config: true });
  }

  async retireRouteRestriction(actor: OpsActor, restrictionId: string, now: number) {
    await afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const changed = await rows(tx, sql`
        UPDATE logistics_route_restrictions SET active = false WHERE id = ${restrictionId} AND active = true RETURNING id
      `);
      if (changed.length === 0) throw new LogisticsError(404, "not-found", "Active Route Restriction not found");
      await appendOutbox(tx, {
        id: `outbox:route-restriction-retired:${restrictionId}:${now}`,
        aggregateType: "route-restriction",
        aggregateId: restrictionId,
        eventType: "logistics.route-restriction.retired",
        dedupeKey: `logistics.route-restriction.retired:${restrictionId}:${now}`,
        payload: { actorId: actor.id, restrictionId },
        now,
      });
    }), { config: true });
  }

  async listMarketPalletPolicies() {
    const result = await rows(this.db, sql`SELECT * FROM market_pallet_policies ORDER BY market_id`);
    return result.map((row) => ({
      marketId: text(row.market_id),
      maxWeightKg: numeric(row.max_weight_kg),
      maxVolumeCm3: numeric(row.max_volume_cm3),
      maxCartCount: row.max_cart_count === null ? null : numeric(row.max_cart_count),
      maxBagCount: row.max_bag_count === null ? null : numeric(row.max_bag_count),
      updatedBy: text(row.updated_by),
      updatedAt: millis(row.updated_at),
    }));
  }

  async saveMarketPalletPolicy(actor: OpsActor, policy: MarketPalletPolicyWrite, now: number) {
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      requireRow(await one(tx, sql`SELECT id FROM markets WHERE id = ${policy.marketId}`), "Market not found");
      await tx.execute(sql`
        INSERT INTO market_pallet_policies (
          market_id, max_weight_kg, max_volume_cm3, max_cart_count, max_bag_count, updated_by, updated_at
        ) VALUES (
          ${policy.marketId}, ${policy.maxWeightKg}, ${policy.maxVolumeCm3}, ${policy.maxCartCount}, ${policy.maxBagCount}, ${actor.id}, ${date(now)}
        ) ON CONFLICT (market_id) DO UPDATE SET
          max_weight_kg = EXCLUDED.max_weight_kg, max_volume_cm3 = EXCLUDED.max_volume_cm3,
          max_cart_count = EXCLUDED.max_cart_count, max_bag_count = EXCLUDED.max_bag_count,
          updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at
      `);
      await appendOutbox(tx, {
        id: `outbox:market-pallet-policy:${policy.marketId}:${now}`,
        aggregateType: "market",
        aggregateId: policy.marketId,
        eventType: "logistics.market-pallet-policy.saved",
        dedupeKey: `logistics.market-pallet-policy.saved:${policy.marketId}:${now}`,
        payload: { actorId: actor.id, ...policy },
        now,
      });
      const stored = requireRow(await one(tx, sql`SELECT * FROM market_pallet_policies WHERE market_id = ${policy.marketId}`), "Market Pallet policy was not saved");
      return {
        marketId: text(stored.market_id),
        maxWeightKg: numeric(stored.max_weight_kg),
        maxVolumeCm3: numeric(stored.max_volume_cm3),
        maxCartCount: stored.max_cart_count === null ? null : numeric(stored.max_cart_count),
        maxBagCount: stored.max_bag_count === null ? null : numeric(stored.max_bag_count),
        updatedBy: text(stored.updated_by),
        updatedAt: millis(stored.updated_at),
      };
    }), { config: true });
  }

  async listRoutes(now: number) {
    return this.plannedRoutes(this.db, undefined, now);
  }

  async listBagCategories() {
    const result = await rows(this.db, sql`SELECT * FROM bag_categories ORDER BY id, version`);
    return result.map((category) => BagCategorySchema.parse({
      id: text(category.id),
      version: numeric(category.version),
      name: text(category.name),
      lengthCm: numeric(category.length_cm),
      widthCm: numeric(category.width_cm),
      heightCm: numeric(category.height_cm),
      maxWeightKg: numeric(category.max_weight_kg),
      referenceWeightKg: numeric(category.reference_weight_kg),
      svgRef: text(category.svg_ref),
      active: Boolean(category.active),
    }));
  }

  async saveBagCategory(actor: OpsActor, category: BagCategory, now: number) {
    const value = BagCategorySchema.parse(category);
    await afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      if (value.active) {
        await tx.execute(sql`
          UPDATE bag_categories SET active = false, retired_at = ${date(now)}
          WHERE id = ${value.id} AND version <> ${value.version} AND active = true
        `);
      }
      await tx.execute(sql`
        INSERT INTO bag_categories (
          id, version, name, length_cm, width_cm, height_cm, max_weight_kg, reference_weight_kg,
          svg_ref, active, created_at, retired_at
        ) VALUES (
          ${value.id}, ${value.version}, ${value.name}, ${value.lengthCm}, ${value.widthCm}, ${value.heightCm},
          ${value.maxWeightKg}, ${value.referenceWeightKg}, ${value.svgRef}, ${value.active}, ${date(now)},
          ${value.active ? null : date(now)}
        )
        ON CONFLICT (id, version) DO UPDATE SET
          name = EXCLUDED.name, length_cm = EXCLUDED.length_cm, width_cm = EXCLUDED.width_cm,
          height_cm = EXCLUDED.height_cm, max_weight_kg = EXCLUDED.max_weight_kg,
          reference_weight_kg = EXCLUDED.reference_weight_kg, svg_ref = EXCLUDED.svg_ref,
          active = EXCLUDED.active, retired_at = EXCLUDED.retired_at
      `);
      await appendOutbox(tx, {
        id: `outbox:bag-category:${value.id}:${value.version}:${now}`,
        aggregateType: "bag-category",
        aggregateId: value.id,
        eventType: "logistics.bag-category.saved",
        dedupeKey: `logistics.bag-category.saved:${value.id}:${value.version}:${now}`,
        payload: { actorId: actor.id, categoryId: value.id, version: value.version, active: value.active },
        now,
      });
    }), { config: true });
    return value;
  }

  async retireBagCategory(actor: OpsActor, categoryId: string, now: number) {
    await afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const changed = await rows(tx, sql`
        UPDATE bag_categories SET active = false, retired_at = ${date(now)}
        WHERE id = ${categoryId} AND active = true RETURNING id
      `);
      if (changed.length === 0) throw new LogisticsError(404, "not-found", "Active Bag Category not found");
      await appendOutbox(tx, {
        id: `outbox:bag-category-retired:${categoryId}:${now}`,
        aggregateType: "bag-category",
        aggregateId: categoryId,
        eventType: "logistics.bag-category.retired",
        dedupeKey: `logistics.bag-category.retired:${categoryId}:${now}`,
        payload: { actorId: actor.id, categoryId },
        now,
      });
    }), { config: true });
  }

  async listRunnerContracts() {
    const [current, history] = await Promise.all([
      rows(this.db, sql`SELECT * FROM runner_contracts ORDER BY runner_id, leg, effective_from, id`),
      rows(this.db, sql`SELECT id, version, snapshot FROM runner_contract_history ORDER BY id, version`),
    ]);
    const combined = new Map<string, RunnerContract>();
    for (const row of history) {
      const snapshot = RunnerContractSchema.parse(parseJson(row.snapshot));
      combined.set(`${text(row.id)}:${numeric(row.version)}`, snapshot);
    }
    for (const row of current) {
      const snapshot = this.runnerContractProjection(row);
      combined.set(`${snapshot.id}:${snapshot.version ?? 1}`, snapshot);
    }
    return [...combined.values()].sort((left, right) =>
      left.runnerId.localeCompare(right.runnerId) || left.leg.localeCompare(right.leg) ||
      left.id.localeCompare(right.id) || (left.version ?? 1) - (right.version ?? 1)
    );
  }

  private runnerContractProjection(contract: Row, now = Date.now()): RunnerContract {
    const base = {
      id: text(contract.id),
      runnerId: text(contract.runner_id),
      version: numeric(contract.version ?? 1),
      channel: RunnerChannelSchema.parse(contract.channel),
      enabled: Boolean(contract.active),
      active: Boolean(contract.active) &&
        millis(contract.effective_from) <= now &&
        (contract.effective_to === null || millis(contract.effective_to) > now),
      effectiveFrom: millis(contract.effective_from),
      effectiveTo: contract.effective_to === null ? null : millis(contract.effective_to),
    };
    if (contract.leg === "first-mile") {
      return { ...base, leg: "first-mile", fixedConsignmentFeeKobo: numeric(contract.fixed_consignment_fee_kobo) };
    }
    if (contract.leg === "second-mile") {
      if (contract.weight_capacity_kg === null || contract.volume_capacity_cm3 === null) {
        throw new LogisticsError(503, "contract-invalid", "Second-Mile Runner Contract requires weight and volume capacities");
      }
      return {
        ...base,
        leg: "second-mile",
        rate: {
          amountKobo: numeric(contract.rate_amount_kobo),
          weightAmount: numeric(contract.rate_weight_amount),
          weightUnitKg: numeric(contract.rate_weight_unit_kg),
          distanceKm: numeric(contract.rate_distance_km),
        },
        weightCapacityKg: numeric(contract.weight_capacity_kg),
        volumeCapacityCm3: numeric(contract.volume_capacity_cm3),
      };
    }
    if (contract.leg === "last-mile") {
      const floorRate = parseJson(contract.floor_rate as { baseKobo: number; perKilometerKobo: number; perMinuteKobo: number });
      return { ...base, leg: "last-mile", floorRate };
    }
    throw new LogisticsError(503, "contract-invalid", "Runner Contract has an unsupported leg");
  }

  async saveRunnerContract(actor: OpsActor, contract: RunnerContractWrite, now: number) {
    RunnerLegSchema.parse(contract.leg);
    RunnerChannelSchema.parse(contract.channel);
    if (contract.leg === "first-mile" && (!Number.isSafeInteger(contract.fixedConsignmentFeeKobo) || contract.fixedConsignmentFeeKobo! < 0)) {
      throw new LogisticsError(400, "invalid-contract", "First-Mile Runner Contract requires a fixed consignment fee");
    }
    if (contract.leg === "second-mile" && (!contract.rate || !contract.weightCapacityKg || !contract.volumeCapacityCm3)) {
      throw new LogisticsError(400, "invalid-contract", "Second-Mile Runner Contract requires normalized rates and weight/volume capacities");
    }
    if (contract.leg === "last-mile" && !contract.floorRate) {
      throw new LogisticsError(400, "invalid-contract", "Last-Mile Runner Contract requires a Floor Rate");
    }
    const floorRate = contract.floorRate ? {
      ...contract.floorRate,
      ...(contract.bagCapacity !== null && contract.bagCapacity !== undefined ? { bagCapacity: contract.bagCapacity } : {}),
    } : null;
    await afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const existing = await one(tx, sql`SELECT version FROM runner_contracts WHERE id = ${contract.id} FOR UPDATE`);
      const historical = await one(tx, sql`SELECT MAX(version)::int AS version FROM runner_contract_history WHERE id = ${contract.id}`);
      const version = Math.max(numeric(existing?.version ?? 0), numeric(historical?.version ?? 0)) + 1;
      await tx.execute(sql`
        INSERT INTO runner_contracts (
          id, runner_id, leg, channel, version, active, fixed_consignment_fee_kobo, rate_amount_kobo,
          rate_weight_amount, rate_weight_unit_kg, rate_distance_km, weight_capacity_kg, volume_capacity_cm3, floor_rate,
          effective_from, effective_to, created_at
        ) VALUES (
          ${contract.id}, ${contract.runnerId}, ${contract.leg}, ${contract.channel}, ${version}, ${contract.active},
          ${contract.fixedConsignmentFeeKobo ?? null}, ${contract.rate?.amountKobo ?? null},
          ${contract.rate?.weightAmount ?? null}, ${contract.rate?.weightUnitKg ?? null},
          ${contract.rate?.distanceKm ?? null}, ${contract.weightCapacityKg ?? null}, ${contract.volumeCapacityCm3 ?? null},
          ${floorRate ? JSON.stringify(floorRate) : null}::jsonb, ${date(contract.effectiveFrom)}, ${date(contract.effectiveTo)}, ${date(now)}
        )
        ON CONFLICT (id) DO UPDATE SET
          runner_id = EXCLUDED.runner_id, leg = EXCLUDED.leg, channel = EXCLUDED.channel, version = EXCLUDED.version, active = EXCLUDED.active,
          fixed_consignment_fee_kobo = EXCLUDED.fixed_consignment_fee_kobo, rate_amount_kobo = EXCLUDED.rate_amount_kobo,
          rate_weight_amount = EXCLUDED.rate_weight_amount, rate_weight_unit_kg = EXCLUDED.rate_weight_unit_kg,
          rate_distance_km = EXCLUDED.rate_distance_km, weight_capacity_kg = EXCLUDED.weight_capacity_kg,
          volume_capacity_cm3 = EXCLUDED.volume_capacity_cm3, floor_rate = EXCLUDED.floor_rate,
          effective_from = EXCLUDED.effective_from, effective_to = EXCLUDED.effective_to
      `);
      const stored = requireRow(await one(tx, sql`SELECT * FROM runner_contracts WHERE id = ${contract.id}`), "Runner Contract was not saved");
      const snapshot = this.runnerContractProjection(stored, now);
      await tx.execute(sql`
        INSERT INTO runner_contract_history (id, version, snapshot, created_by, created_at)
        VALUES (${contract.id}, ${version}, ${JSON.stringify(snapshot)}::jsonb, ${actor.id}, ${date(now)})
      `);
      await appendOutbox(tx, {
        id: `outbox:runner-contract:${contract.id}:${now}`,
        aggregateType: "runner-contract",
        aggregateId: contract.id,
        eventType: "logistics.runner-contract.saved",
        dedupeKey: `logistics.runner-contract.saved:${contract.id}:${now}`,
        payload: { actorId: actor.id, contractId: contract.id, runnerId: contract.runnerId, version, active: contract.active },
        now,
      });
    }), { config: true });
    const stored = requireRow(await one(this.db, sql`SELECT * FROM runner_contracts WHERE id = ${contract.id}`), "Runner Contract was not saved");
    return this.runnerContractProjection(stored);
  }

  async retireRunnerContract(actor: OpsActor, contractId: string, now: number) {
    await afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const changed = await rows(tx, sql`
        UPDATE runner_contracts SET active = false, version = version + 1 WHERE id = ${contractId} AND active = true RETURNING *
      `);
      if (changed.length === 0) throw new LogisticsError(404, "not-found", "Active Runner Contract not found");
      const snapshot = this.runnerContractProjection(changed[0]!);
      await tx.execute(sql`
        INSERT INTO runner_contract_history (id, version, snapshot, created_by, created_at)
        VALUES (${contractId}, ${snapshot.version}, ${JSON.stringify(snapshot)}::jsonb, ${actor.id}, ${date(now)})
      `);
      await appendOutbox(tx, {
        id: `outbox:runner-contract-retired:${contractId}:${now}`,
        aggregateType: "runner-contract",
        aggregateId: contractId,
        eventType: "logistics.runner-contract.retired",
        dedupeKey: `logistics.runner-contract.retired:${contractId}:${now}`,
        payload: { actorId: actor.id, contractId },
        now,
      });
    }), { config: true });
  }

  async listDispatchPolicies() {
    const result = await rows(this.db, sql`
      SELECT p.*, m.name AS market_name FROM dispatch_policies p
      JOIN markets m ON m.id = p.market_id
      ORDER BY p.market_id, p.leg, p.created_at
    `);
    return result.map((policy) => ({
      id: text(policy.id),
      marketId: text(policy.market_id),
      marketName: text(policy.market_name),
      leg: text(policy.leg),
      legKind: text(policy.leg),
      preferredChannel: text(policy.preferred_channel ?? "internal"),
      advantageWindowMs: numeric(policy.preferred_window_ms),
      openWindowMs: numeric(policy.all_runner_window_ms),
      gigEnabled: Boolean(policy.gig_enabled),
      active: Boolean(policy.active),
    }));
  }

  async saveDispatchPolicy(actor: OpsActor, policy: DispatchPolicyWrite, now: number) {
    const normalized = runnerDispatchPolicy({
      marketId: policy.marketId,
      leg: policy.leg,
      preferredChannel: policy.preferredChannel,
      gigEnabled: policy.gigEnabled,
      advantageWindowMs: policy.advantageWindowMs,
      openWindowMs: policy.openWindowMs,
    });
    const id = policy.id ?? `dispatch-policy:${policy.marketId}:${policy.leg}`;
    await afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      requireRow(await one(tx, sql`SELECT id FROM markets WHERE id = ${policy.marketId}`), "Market not found");
      if (policy.active) {
        await tx.execute(sql`
          UPDATE dispatch_policies SET active = false, updated_at = ${date(now)}
          WHERE market_id = ${policy.marketId} AND leg = ${policy.leg} AND id <> ${id} AND active = true
        `);
      }
      await tx.execute(sql`
        INSERT INTO dispatch_policies (
          id, market_id, leg, preferred_channel, preferred_window_ms, all_runner_window_ms,
          gig_enabled, active, created_at, updated_at
        ) VALUES (
          ${id}, ${policy.marketId}, ${policy.leg}, ${policy.preferredChannel}, ${policy.advantageWindowMs},
          ${policy.openWindowMs}, ${policy.gigEnabled}, ${policy.active}, ${date(now)}, ${date(now)}
        )
        ON CONFLICT (id) DO UPDATE SET
          market_id = EXCLUDED.market_id, leg = EXCLUDED.leg, preferred_channel = EXCLUDED.preferred_channel,
          preferred_window_ms = EXCLUDED.preferred_window_ms, all_runner_window_ms = EXCLUDED.all_runner_window_ms,
          gig_enabled = EXCLUDED.gig_enabled, active = EXCLUDED.active, updated_at = EXCLUDED.updated_at
      `);
      await appendOutbox(tx, {
        id: `outbox:dispatch-policy:${id}:${now}`,
        aggregateType: "dispatch-policy",
        aggregateId: id,
        eventType: "logistics.dispatch-policy.saved",
        dedupeKey: `logistics.dispatch-policy.saved:${id}:${now}`,
        payload: { actorId: actor.id, policy: normalized, active: policy.active },
        now,
      });
    }), { config: true });
    const saved = (await this.listDispatchPolicies()).find((candidate) => candidate.id === id);
    if (!saved) throw new LogisticsError(503, "policy-unavailable", "Dispatch Policy could not be read after writing");
    return saved;
  }

  private async plannedRoutes(executor: Executor, pointId: string | undefined, now: number): Promise<Array<Record<string, unknown>>> {
    const plans = await rows(executor, sql`
      SELECT p.*,
        COALESCE((SELECT jsonb_agg(pg.delivery_group_id ORDER BY pg.sequence)
          FROM fulfillment_plan_groups pg WHERE pg.plan_id = p.id), '[]'::jsonb) AS group_ids
      FROM fulfillment_plans p
      ${pointId === undefined ? sql`` : sql`
        WHERE EXISTS (
          SELECT 1 FROM fulfillment_trips filter_trip
          LEFT JOIN logistics_routes filter_route ON filter_route.id = filter_trip.route_id AND filter_route.version = filter_trip.route_version
          LEFT JOIN fulfillment_trip_stops filter_stop ON filter_stop.trip_id = filter_trip.id
          WHERE filter_trip.plan_id = p.id AND (
            filter_route.origin_point_id = ${pointId} OR filter_route.destination_point_id = ${pointId} OR filter_stop.point_id = ${pointId}
          )
        )
      `}
      ORDER BY p.created_at, p.id
    `);
    const result: Array<Record<string, unknown>> = [];
    for (const plan of plans) {
      const groupIds = parseJson(plan.group_ids as string[]);
      const [tripRows, groups, loads] = await Promise.all([
        rows(executor, sql`
          SELECT t.*, COALESCE(origin.market_id, (
          SELECT cart.market_id FROM fulfillment_plan_groups plan_group
          JOIN fulfillment_carts cart ON cart.delivery_group_id = plan_group.delivery_group_id
          WHERE plan_group.plan_id = t.plan_id ORDER BY cart.market_id, cart.cart_id LIMIT 1
        )) AS market_id, r.origin_point_id, r.destination_point_id,
            origin.name AS origin_name, origin.latitude AS origin_latitude, origin.longitude AS origin_longitude,
            destination.name AS destination_name, destination.latitude AS destination_latitude, destination.longitude AS destination_longitude,
            a.id AS assignment_id, a.runner_id, a.runner_channel, a.runner_payable_kobo
          FROM fulfillment_trips t
          LEFT JOIN logistics_routes r ON r.id = t.route_id AND r.version = t.route_version
          LEFT JOIN logistics_network_points origin ON origin.id = r.origin_point_id
          LEFT JOIN logistics_network_points destination ON destination.id = r.destination_point_id
          LEFT JOIN dispatch_assignments a ON a.trip_id = t.id
          WHERE t.plan_id = ${text(plan.id)}
          ORDER BY t.created_at, t.id
        `),
        groupIds.length === 0 ? [] : rows(executor, sql`
          SELECT g.*, COALESCE((SELECT jsonb_agg(c.cart_id ORDER BY c.cart_id)
            FROM fulfillment_carts c WHERE c.delivery_group_id = g.id), '[]'::jsonb) AS cart_ids
          FROM delivery_groups g WHERE g.id = ANY(${textArray(groupIds)}::text[])
        `),
        rows(executor, sql`
          SELECT l.*, COALESCE((SELECT jsonb_agg(lc.cart_id ORDER BY lc.sequence)
            FROM second_mile_load_carts lc WHERE lc.load_id = l.id), '[]'::jsonb) AS cart_ids
          FROM second_mile_loads l
          WHERE EXISTS (SELECT 1 FROM fulfillment_trips t WHERE t.plan_id = ${text(plan.id)} AND t.second_mile_load_id = l.id)
        `),
      ]);
      const legs: Array<Record<string, unknown>> = [];
      for (const trip of tripRows) {
        const stops = await rows(executor, sql`
          SELECT * FROM fulfillment_trip_stops WHERE trip_id = ${text(trip.id)} ORDER BY sequence, id
        `);
        const last = stops.at(-1);
        const origin = {
          name: text(trip.origin_name ?? stops[0]?.kind ?? "Origin"),
          location: stops[0] ? { latitude: numeric(stops[0].latitude), longitude: numeric(stops[0].longitude) } : {
            latitude: numeric(trip.origin_latitude), longitude: numeric(trip.origin_longitude),
          },
        };
        const destination = last ? {
          name: text(trip.destination_name ?? last.kind ?? "Destination"),
          location: { latitude: numeric(last.latitude), longitude: numeric(last.longitude) },
        } : {
          name: text(trip.destination_name ?? "Destination"),
          location: { latitude: numeric(trip.destination_latitude), longitude: numeric(trip.destination_longitude) },
        };
        const load = loads.find((candidate) => candidate.id === trip.second_mile_load_id);
        legs.push({
          id: text(trip.id),
          kind: text(trip.leg),
          origin,
          destination,
          geometry: parseJson(trip.proposed_geometry),
          distanceMeters: numeric(trip.proposed_distance_meters),
          durationMs: numeric(trip.proposed_duration_ms),
          capacity: load?.actual_weight_kg !== null && load?.actual_weight_kg !== undefined && load.weight_capacity_kg !== null
            ? { used: numeric(load.actual_weight_kg), limit: numeric(load.weight_capacity_kg), unit: "kg" }
            : null,
          runnerChannelPreference: null,
          status: text(trip.status),
          assignmentId: optional(trip.assignment_id as string | null),
          runnerId: optional(trip.runner_id as string | null),
          runnerChannel: optional(trip.runner_channel as string | null),
          runnerPayableKobo: trip.runner_payable_kobo === null ? null : numeric(trip.runner_payable_kobo),
          stops: stops.map((stop) => this.stopProjection(stop)),
        });
      }
      const cartRows = groupIds.length === 0 ? [] : await rows(executor, sql`
        SELECT c.cart_id, c.delivery_group_id, lc.load_id, l.pallet_id
        FROM fulfillment_carts c
        LEFT JOIN second_mile_load_carts lc ON lc.cart_id = c.cart_id
        LEFT JOIN second_mile_loads l ON l.id = lc.load_id
        WHERE c.delivery_group_id = ANY(${textArray(groupIds)}::text[])
        ORDER BY c.cart_id
      `);
      result.push({
        id: text(plan.id),
        marketId: text(tripRows[0]?.market_id ?? "multi-market"),
        active: !["completed", "cancelled"].includes(text(plan.status)),
        status: text(plan.status),
        createdAt: millis(plan.created_at),
        updatedAt: millis(plan.updated_at),
        legs,
        carts: cartRows.map((cart) => ({ id: text(cart.cart_id), deliveryGroupId: text(cart.delivery_group_id), palletId: optional(cart.pallet_id as string | null) })),
        pallets: loads.map((load) => ({
          id: text(load.pallet_id),
          loadId: text(load.id),
          cartIds: parseJson(load.cart_ids as string[]),
          status: text(load.status),
          declaredBagCount: numeric(load.declared_bag_count),
          actualWeightKg: load.actual_weight_kg === null ? null : numeric(load.actual_weight_kg),
          actualVolumeCm3: load.actual_volume_cm3 === null ? null : numeric(load.actual_volume_cm3),
          weightCapacityKg: load.weight_capacity_kg === null ? null : numeric(load.weight_capacity_kg),
          sealedAt: load.sealed_at === null ? null : millis(load.sealed_at),
        })),
        deliveryGroups: groups.map((group) => {
          const destination = parseJson(group.destination as Record<string, unknown>);
          return {
            id: text(group.id),
            name: `Delivery Group ${text(group.id)}`,
            destination: text(destination.address ?? group.mode),
            cartIds: parseJson(group.cart_ids as string[]),
            lockedAt: group.locked_at === null ? null : millis(group.locked_at),
          };
        }),
        now,
      });
    }
    return result;
  }

  private stopProjection(stop: Row) {
    return {
      id: text(stop.id),
      sequence: numeric(stop.sequence),
      kind: text(stop.kind),
      pointId: optional(stop.point_id as string | null),
      deliveryGroupId: optional(stop.delivery_group_id as string | null),
      location: { latitude: numeric(stop.latitude), longitude: numeric(stop.longitude) },
      instructions: optional(stop.instructions as string | null),
      ...(stop.manifest !== null && stop.manifest !== undefined ? { manifest: parseJson(stop.manifest) } : {}),
    };
  }

  async listSellerTrips(actor: ParticipantActor) {
    if (actor.role !== "seller") throw new LogisticsError(403, "forbidden", "Seller Trips require the Seller role");
    return rows(this.db, sql`
      SELECT trip.id AS trip_id, trip.status,
        COALESCE(jsonb_agg(DISTINCT cart.market_id), '[]'::jsonb) AS market_ids,
        COALESCE(jsonb_agg(DISTINCT packaging.product_id), '[]'::jsonb) AS product_ids,
        COALESCE(SUM(packaging.bag_count), 0)::int AS bag_count
      FROM fulfillment_trips trip
      JOIN fulfillment_plan_groups membership ON membership.plan_id = trip.plan_id
      JOIN fulfillment_carts cart ON cart.delivery_group_id = membership.delivery_group_id
      JOIN fulfillment_checkout_quotes quote ON quote.cart_id = cart.cart_id
        AND quote.snapshot->'firstMileRoute'->>'id' = trip.route_id
        AND (quote.snapshot->'firstMileRoute'->>'version')::integer = trip.route_version
      JOIN fulfillment_product_packaging packaging ON packaging.cart_id = cart.cart_id
      JOIN seller_listings listing ON listing.id = packaging.seller_listing_id
      WHERE trip.leg = 'first-mile' AND trip.status IN ('assigned', 'in-progress') AND listing.seller_id = ${actor.id}
      GROUP BY trip.id, trip.status, trip.created_at
      ORDER BY trip.created_at, trip.id
    `).then((trips) => trips.map((trip) => ({
      tripId: text(trip.trip_id),
      status: text(trip.status),
      marketIds: parseJson(trip.market_ids as string[]),
      productIds: parseJson(trip.product_ids as string[]),
      bagCount: numeric(trip.bag_count),
    })));
  }

  async listRunnerOffers(actor: RunnerActor, now: number, leg?: RunnerLeg) {
    const result = await rows(this.db, sql`
      SELECT o.*, t.plan_id, t.leg, t.route_id, t.route_version, t.proposed_geometry,
        t.proposed_distance_meters, t.proposed_duration_ms, t.second_mile_load_id, t.fixed_runner_payable_kobo, t.payable_snapshot, t.status AS trip_status,
        origin.market_id, r.origin_point_id, r.destination_point_id
      FROM dispatch_offers o
      JOIN fulfillment_trips t ON t.id = o.trip_id
      LEFT JOIN logistics_routes r ON r.id = t.route_id AND r.version = t.route_version
      LEFT JOIN logistics_network_points origin ON origin.id = r.origin_point_id
      WHERE o.runner_id = ${actor.id} AND o.status = 'open' AND o.expires_at > ${date(now)}
        AND t.leg IN ('first-mile', 'second-mile', 'last-mile') AND t.status IN ('proposed', 'dispatching')
        ${leg ? sql`AND t.leg = ${leg}` : sql``}
      ORDER BY o.offered_at, o.id
    `);
    const offers: RunnerOfferView[] = [];
    for (const row of result) {
      const offer = await this.runnerOfferView(this.db, row, now);
      if (offer && offer.status === "open") offers.push(offer);
    }
    return offers;
  }

  async listFirstMileRunnerAssignments(actor: RunnerActor, now: number): Promise<AssignedRunnerTripView[]> {
    return this.listRunnerAssignments(actor, now, "first-mile");
  }

  async listRunnerAssignments(actor: RunnerActor, now: number, leg?: RunnerLeg): Promise<AssignedRunnerTripView[]> {
    const result = await rows(this.db, sql`
      SELECT o.*, t.plan_id, t.leg, t.route_id, t.route_version, t.proposed_geometry,
        t.proposed_distance_meters, t.proposed_duration_ms, t.second_mile_load_id, t.fixed_runner_payable_kobo, t.payable_snapshot, t.status AS trip_status,
        origin.market_id, r.origin_point_id, r.destination_point_id,
        a.id AS assignment_id, a.accepted_at AS assignment_accepted_at
      FROM dispatch_assignments a
      JOIN dispatch_offers o ON o.id = a.offer_id AND o.runner_id = a.runner_id AND o.status = 'accepted'
      JOIN fulfillment_trips t ON t.id = a.trip_id
      LEFT JOIN logistics_routes r ON r.id = t.route_id AND r.version = t.route_version
      LEFT JOIN logistics_network_points origin ON origin.id = r.origin_point_id
      WHERE a.runner_id = ${actor.id}
        ${leg ? sql`AND t.leg = ${leg}` : sql``}
      ORDER BY a.accepted_at, a.id
    `);
    const assignments: AssignedRunnerTripView[] = [];
    for (const row of result) {
      const offer = await this.runnerOfferView(this.db, row, now, true);
      if (!offer) continue;
      assignments.push({
        offer,
        assignment: {
          assignmentId: text(row.assignment_id),
          status: "assigned",
          acceptedAt: millis(row.assignment_accepted_at),
        },
      });
    }
    return assignments;
  }

  async assertRunnerCustodyCapture(actor: RunnerActor, tripId: string): Promise<void> {
    const assigned = await one(this.db, sql`
      SELECT 1 AS allowed FROM dispatch_assignments
      WHERE trip_id = ${tripId} AND runner_id = ${actor.id}
    `);
    if (!assigned) throw new LogisticsError(403, "forbidden", "Custody evidence requires the assigned Runner");
  }

  async runnerTripSellerContacts(actor: RunnerActor, tripId: string) {
    const trip = await one(this.db, sql`
      SELECT t.leg, a.runner_id AS assigned_runner_id
      FROM fulfillment_trips t
      LEFT JOIN dispatch_assignments a ON a.trip_id = t.id
      WHERE t.id = ${tripId}
    `);
    if (!trip) throw new LogisticsError(404, "trip-not-found", "Runner Trip not found");
    if (trip.leg !== "first-mile" || trip.assigned_runner_id === null || text(trip.assigned_runner_id) !== actor.id) {
      throw new LogisticsError(403, "first-mile-assignment-required", "An assigned First-Mile Trip for this Runner is required");
    }
    const contacts = await rows(this.db, sql`
      SELECT DISTINCT
        store.id AS store_id,
        profile.display_name AS display_name,
        profile.email AS email,
        store.pickup_address AS pickup_address,
        store.exchange_point AS exchange_point,
        store.pickup_instructions AS pickup_instructions
      FROM fulfillment_trips t
      JOIN fulfillment_plan_groups plan_group ON plan_group.plan_id = t.plan_id
      JOIN fulfillment_carts cart ON cart.delivery_group_id = plan_group.delivery_group_id
      JOIN fulfillment_checkout_quotes quote ON quote.cart_id = cart.cart_id
        AND quote.snapshot->'firstMileRoute'->>'id' = t.route_id
      JOIN fulfillment_product_packaging packaging ON packaging.cart_id = cart.cart_id
      JOIN seller_listings listing ON listing.id = packaging.seller_listing_id
      JOIN stores store ON store.id = listing.store_id
      JOIN participant_profiles profile ON profile.participant_id = store.seller_id
      WHERE t.id = ${tripId} AND profile.email IS NOT NULL
      ORDER BY store.id
    `);
    if (contacts.length === 0) {
      throw new LogisticsError(404, "seller-contacts-not-found", "No seller contacts are available for this assigned First-Mile Trip");
    }
    return {
      tripId,
      sellers: contacts.map((contact) => ({
        storeId: text(contact.store_id),
        displayName: text(contact.display_name),
        email: text(contact.email),
        pickupAddress: contact.pickup_address === null ? null : text(contact.pickup_address),
        exchangePoint: text(contact.exchange_point),
        pickupInstructions: contact.pickup_instructions === null ? null : text(contact.pickup_instructions),
      })),
    };
  }

  async runnerOffer(actor: RunnerActor, offerId: string, now: number) {
    const row = requireRow(await one(this.db, sql`
      SELECT o.*, t.plan_id, t.leg, t.route_id, t.route_version, t.proposed_geometry,
        t.proposed_distance_meters, t.proposed_duration_ms, t.second_mile_load_id, t.fixed_runner_payable_kobo, t.payable_snapshot, t.status AS trip_status,
        origin.market_id, r.origin_point_id, r.destination_point_id
      FROM dispatch_offers o
      JOIN fulfillment_trips t ON t.id = o.trip_id
      LEFT JOIN logistics_routes r ON r.id = t.route_id AND r.version = t.route_version
      LEFT JOIN logistics_network_points origin ON origin.id = r.origin_point_id
      WHERE o.id = ${offerId} AND o.runner_id = ${actor.id}
    `), "Runner Offer not found");
    const offer = await this.runnerOfferView(this.db, row, now, true);
    if (!offer) throw new LogisticsError(409, "offer-unavailable", "Runner Offer is not currently eligible");
    return offer;
  }

  private async runnerOfferView(executor: Executor, row: Row, now: number, includeClosed = false): Promise<RunnerOfferView | null> {
    const leg = text(row.leg);
    const rawSnapshot = parseJson(row.route_snapshot as Record<string, unknown>);
    if (leg !== "first-mile" && leg !== "second-mile" && leg !== "last-mile") return null;
    const storedEarning = rawSnapshot.earningSnapshot === undefined ? undefined : record(rawSnapshot.earningSnapshot);
    if (!includeClosed && !storedEarning) return null;
    if (rawSnapshot.earningSnapshot !== undefined && !storedEarning) {
      throw new LogisticsError(503, "earning-snapshot-invalid", "Runner earning snapshot is invalid");
    }
    const offeredContractId = storedEarning && typeof storedEarning.contractId === "string" && storedEarning.contractId.length > 0
      ? storedEarning.contractId : null;
    if (storedEarning && !offeredContractId) {
      throw new LogisticsError(503, "earning-snapshot-invalid", "Runner earning snapshot requires its offered Contract id");
    }
    const contract = offeredContractId ? await one(executor, sql`
      SELECT * FROM runner_contracts
      WHERE id = ${offeredContractId} AND runner_id = ${text(row.runner_id)} AND leg = ${leg}
        AND channel = ${text(row.runner_channel)}
    `) : await one(executor, sql`
      SELECT * FROM runner_contracts
      WHERE runner_id = ${text(row.runner_id)} AND leg = ${leg} AND channel = ${text(row.runner_channel)}
        AND active = true AND effective_from <= ${date(now)}
        AND (effective_to IS NULL OR effective_to > ${date(now)})
      ORDER BY effective_from DESC, id DESC LIMIT 1
    `);
    if (!contract) return null;
    if (storedEarning && !offeredContractCommercialsMatch(contract, leg, storedEarning, rawSnapshot)) return null;
    const policyRow = rawSnapshot.policySnapshot ? null : await one(executor, sql`
      SELECT * FROM dispatch_policies
      WHERE market_id = ${row.market_id} AND leg = ${leg} AND active = true
      ORDER BY updated_at DESC LIMIT 1
    `);
    const snapshot = rawSnapshot.policySnapshot as Record<string, unknown> | undefined;
    const policy = runnerDispatchPolicy({
      marketId: text(row.market_id),
      leg,
      preferredChannel: (snapshot?.preferredChannel ?? policyRow?.preferred_channel ?? "internal") as RunnerChannel,
      gigEnabled: Boolean(snapshot?.gigEnabled ?? policyRow?.gig_enabled ?? false),
      advantageWindowMs: numeric(snapshot?.advantageWindowMs ?? policyRow?.preferred_window_ms ?? 120_000),
      openWindowMs: numeric(snapshot?.openWindowMs ?? policyRow?.all_runner_window_ms ?? 480_000),
    });
    const offeredAt = millis(row.offered_at);
    if (!includeClosed && !channelMayAccept(policy, text(row.runner_channel) as RunnerChannel, offeredAt, now)) return null;
    if (!includeClosed && now >= millis(row.expires_at)) return null;

    const firstMileCart = leg === "first-mile" ? await one(executor, sql`
      SELECT cart_id FROM fulfillment_checkout_quotes
      WHERE snapshot->'firstMileRoute'->>'id' = ${text(row.route_id)}
      ORDER BY created_at DESC LIMIT 1
    `) : null;
    if (leg === "first-mile" && !firstMileCart) throw new LogisticsError(503, "offer-incomplete", "First-Mile Runner Offer has no route-linked Cart");
    const firstMileCartId = firstMileCart ? text(firstMileCart.cart_id) : null;
    const cartFilter = firstMileCartId ? sql`AND c.cart_id = ${firstMileCartId}` : sql``;
    const [stops, planGroups] = await Promise.all([
      rows(executor, sql`SELECT * FROM fulfillment_trip_stops WHERE trip_id = ${text(row.trip_id)} ORDER BY sequence, id`),
      rows(executor, sql`
        SELECT g.id, g.buyer_id, g.mode, g.destination, g.locked_at, g.consolidation_point_id,
          COALESCE((SELECT jsonb_agg(c.cart_id ORDER BY c.cart_id) FROM fulfillment_carts c
            WHERE c.delivery_group_id = g.id ${cartFilter}), '[]'::jsonb) AS cart_ids,
          COALESCE((SELECT SUM(c.bag_count) FROM fulfillment_carts c WHERE c.delivery_group_id = g.id ${cartFilter}), 0)::int AS bag_count,
          COALESCE((SELECT SUM(c.declared_bag_volume_cm3) FROM fulfillment_carts c WHERE c.delivery_group_id = g.id ${cartFilter}), 0)::float AS volume_cm3,
          (SELECT COUNT(*)::int FROM fulfillment_carts c WHERE c.delivery_group_id = g.id ${cartFilter}) AS cart_count,
          (SELECT COUNT(*)::int FROM fulfillment_carts c WHERE c.delivery_group_id = g.id ${cartFilter}
            AND (c.buyer_id <> g.buyer_id OR c.payment_status <> 'paid'
              ${leg === "last-mile" ? sql`OR c.preparation_status <> 'ready-for-collection'` : sql``})) AS unavailable_cart_count
        FROM fulfillment_plan_groups pg
        JOIN delivery_groups g ON g.id = pg.delivery_group_id
        WHERE pg.plan_id = ${text(row.plan_id)}
        ORDER BY pg.sequence, g.id
      `),
    ]);
    const groups = firstMileCartId
      ? planGroups.filter((group) => parseJson(group.cart_ids as string[]).length > 0)
      : planGroups;
    if (groups.length === 0 || stops.length < 2) throw new LogisticsError(503, "offer-incomplete", "Runner Offer requires Delivery Groups and complete stops");
    for (const group of groups) {
      if (numeric(group.cart_count) === 0 || numeric(group.unavailable_cart_count) > 0) return null;
      if (leg === "last-mile" && group.locked_at === null) return null;
    }

    const snapshotRoute = (rawSnapshot.route ?? rawSnapshot) as unknown;
    const parsedRoute = LogisticsRouteSchema.safeParse(snapshotRoute);
    const baseRoute = parsedRoute.success ? parsedRoute.data : null;
    const route = LogisticsRouteSchema.parse({
      ...(baseRoute ?? {}),
      id: text(row.route_id),
      version: numeric(row.route_version),
      leg,
      originPointId: text(row.origin_point_id ?? baseRoute?.originPointId ?? stops[0]?.point_id ?? stops[0]?.id),
      destinationPointId: optional(row.destination_point_id as string | null) ?? baseRoute?.destinationPointId ?? optional(stops.at(-1)?.point_id as string | null) ?? optional(stops.at(-1)?.id as string | null),
      geometry: parseJson(row.proposed_geometry),
      distanceMeters: numeric(row.proposed_distance_meters),
      durationMs: numeric(row.proposed_duration_ms),
      stops: stops.map((stop) => this.stopProjection(stop)),
      active: true,
    });
    if (route.stops.length < 2 || route.geometry.coordinates.length < 2) {
      throw new LogisticsError(503, "offer-incomplete", "Runner Offer route must include complete map geometry and stops");
    }
    if (leg === "first-mile" && (!route.stops.some((stop) => stop.kind === "pickup") || route.stops.at(-1)?.kind !== "sortation")) {
      throw new LogisticsError(503, "offer-incomplete", "First-Mile Runner Offer requires Seller pickup stops and a final Sortation stop");
    }

    let load: Record<string, unknown>;
    let capacity: { used: number; limit: number; unit: string };
    const bagCount = groups.reduce((sum, group) => sum + numeric(group.bag_count), 0);
    if (leg === "first-mile") {
      const consignmentCount = route.stops.filter((stop) => stop.kind === "pickup").length;
      const fixedConsignmentFeeKobo = numeric(contract.fixed_consignment_fee_kobo);
      const linkedLoad = {
        consignmentCount,
        deliveryGroupIds: groups.map((group) => text(group.id)),
        cartIds: groups.flatMap((group) => parseJson(group.cart_ids as string[])),
        bagCount,
        declaredVolumeCm3: groups.reduce((sum, group) => sum + numeric(group.volume_cm3), 0),
      };
      load = { ...offeredLoad(rawSnapshot, linkedLoad), ...linkedLoad };
      if (numeric(load.consignmentCount) !== consignmentCount || numeric(load.bagCount) !== bagCount) {
        throw new LogisticsError(503, "offer-incomplete", "First-Mile load snapshot does not match its route and Carts");
      }
      capacity = offeredCapacity(rawSnapshot, { used: consignmentCount, limit: consignmentCount, unit: "consignments" }, consignmentCount, "consignments");
      const runnerPayableKobo = consignmentCount * fixedConsignmentFeeKobo;
      return this.completeRunnerOffer(row, route, load, capacity, groups, contract, rawSnapshot, runnerPayableKobo, {
        fixedConsignmentFeeKobo,
        consignmentCount,
      });
    }

    if (leg === "second-mile") {
      const snapshotLoad = record(rawSnapshot.load);
      const snapshotCapacity = record(rawSnapshot.capacity);
      const snapshotEarning = record(rawSnapshot.earningSnapshot);
      if (snapshotLoad && snapshotCapacity && snapshotEarning) {
        const actualWeightKg = numeric(snapshotLoad.actualWeightKg);
        const actualVolumeCm3 = numeric(snapshotLoad.actualVolumeCm3);
        const weightCapacityKg = numeric(contract.weight_capacity_kg);
        const volumeCapacityCm3 = numeric(contract.volume_capacity_cm3);
        if (actualWeightKg <= 0 || actualVolumeCm3 <= 0 || actualWeightKg > weightCapacityKg || actualVolumeCm3 > volumeCapacityCm3) return null;
        load = offeredLoad(rawSnapshot, snapshotLoad);
        capacity = offeredCapacity(rawSnapshot, snapshotCapacity as { used: number; limit: number; unit: string }, actualWeightKg, "kg");
        return this.completeRunnerOffer(
          row,
          route,
          load,
          capacity,
          groups,
          contract,
          rawSnapshot,
          numeric(snapshotEarning.runnerPayableKobo ?? snapshotEarning.amountKobo),
          record(snapshotEarning.calculation) ?? {},
        );
      }
      const secondMileLoad = requireRow(await one(executor, sql`
        SELECT l.*, COALESCE((SELECT jsonb_agg(lc.cart_id ORDER BY lc.sequence)
          FROM second_mile_load_carts lc WHERE lc.load_id = l.id), '[]'::jsonb) AS cart_ids,
          COALESCE((SELECT SUM(p.reference_weight_kg * p.bag_count)
            FROM second_mile_load_carts lc
            JOIN fulfillment_product_packaging p ON p.cart_id = lc.cart_id
            WHERE lc.load_id = l.id), 0)::float AS reference_weight_kg
        FROM second_mile_loads l WHERE l.id = ${row.second_mile_load_id}
      `), "Second-Mile load not found");
      const secondMileLoads = await rows(executor, sql`
        SELECT l.*, COALESCE((SELECT jsonb_agg(lc.cart_id ORDER BY lc.sequence)
          FROM second_mile_load_carts lc WHERE lc.load_id = l.id), '[]'::jsonb) AS cart_ids,
          COALESCE((SELECT SUM(p.reference_weight_kg * p.bag_count)
            FROM second_mile_load_carts lc JOIN fulfillment_product_packaging p ON p.cart_id = lc.cart_id
            WHERE lc.load_id = l.id), 0)::float AS reference_weight_kg
        FROM second_mile_loads l
        WHERE l.id = ${row.second_mile_load_id} OR EXISTS (
          SELECT 1 FROM fulfillment_trip_pallets membership WHERE membership.trip_id = ${text(row.trip_id)} AND membership.load_id = l.id
        )
        ORDER BY l.id
      `);
      const referenceWeightKg = secondMileLoads.reduce((sum, load) => sum + numeric(load.reference_weight_kg), 0);
      const actualWeightKg = secondMileLoads.reduce((sum, load) => sum + numeric(load.actual_weight_kg), 0);
      const actualVolumeCm3 = secondMileLoads.reduce((sum, load) => sum + numeric(load.actual_volume_cm3), 0);
      const totalBagCount = secondMileLoads.reduce((sum, load) => sum + numeric(load.declared_bag_count), 0);
      const weightCapacityKg = numeric(contract.weight_capacity_kg);
      const volumeCapacityCm3 = numeric(contract.volume_capacity_cm3);
      if (actualWeightKg <= 0 || actualVolumeCm3 <= 0 || weightCapacityKg <= 0 || volumeCapacityCm3 <= 0 ||
          actualWeightKg > weightCapacityKg || actualVolumeCm3 > volumeCapacityCm3 ||
          secondMileLoads.some((load) => load.weight_capacity_kg === null || load.volume_capacity_cm3 === null ||
            actualWeightKg > numeric(load.weight_capacity_kg) || actualVolumeCm3 > numeric(load.volume_capacity_cm3))) return null;
      const rate = {
        amountKobo: numeric(contract.rate_amount_kobo),
        weightAmount: numeric(contract.rate_weight_amount),
        weightUnitKg: numeric(contract.rate_weight_unit_kg),
        distanceKm: numeric(contract.rate_distance_km),
      };
      const normalizedKoboPerKgKm = rate.amountKobo / (rate.weightAmount * rate.weightUnitKg * rate.distanceKm);
      const runnerPayableKobo = Math.ceil(referenceWeightKg * (route.distanceMeters / 1000) * normalizedKoboPerKgKm);
      load = offeredLoad(rawSnapshot, {
        secondMileLoadId: text(secondMileLoad.id),
        palletId: text(secondMileLoad.pallet_id),
        palletIds: secondMileLoads.map((load) => text(load.pallet_id)),
        cartIds: [...new Set(secondMileLoads.flatMap((load) => parseJson(load.cart_ids as string[])))],
        bagCount: totalBagCount,
        declaredVolumeCm3: groups.reduce((sum, group) => sum + numeric(group.volume_cm3), 0),
        actualWeightKg,
        actualVolumeCm3,
        referenceWeightKg,
      });
      if (numeric(load.bagCount) !== totalBagCount || numeric(load.referenceWeightKg) !== referenceWeightKg ||
          numeric(load.actualWeightKg) !== actualWeightKg || numeric(load.actualVolumeCm3) !== actualVolumeCm3) {
        throw new LogisticsError(503, "offer-incomplete", "Second-Mile load snapshot does not match its sealed Pallet measurements");
      }
      capacity = offeredCapacity(
        rawSnapshot,
        { used: actualWeightKg, limit: weightCapacityKg, unit: "kg" },
        actualWeightKg,
        "kg",
      );
      return this.completeRunnerOffer(row, route, load, capacity, groups, contract, rawSnapshot, runnerPayableKobo, {
        referenceWeightKg,
        routeKm: route.distanceMeters / 1000,
        rate,
      });
    }

    const floorSnapshot = parseJson(contract.floor_rate as { baseKobo: number; perKilometerKobo: number; perMinuteKobo: number; bagCapacity?: number });
    const contractCapacity = floorSnapshot.bagCapacity ?? null;
    if (rawSnapshot.capacity === undefined && (!Number.isSafeInteger(contractCapacity) || numeric(contractCapacity) <= 0)) {
      throw new LogisticsError(503, "offer-capacity-unavailable", "Last-Mile Runner Offer requires a durable Runner bag capacity");
    }
    capacity = offeredCapacity(
      rawSnapshot,
      { used: bagCount, limit: numeric(contractCapacity), unit: "bags" },
      bagCount,
      "bags",
    );
    load = offeredLoad(rawSnapshot, {
      deliveryGroupIds: groups.map((group) => text(group.id)),
      cartIds: groups.flatMap((group) => parseJson(group.cart_ids as string[])),
      bagCount,
      declaredVolumeCm3: groups.reduce((sum, group) => sum + numeric(group.volume_cm3), 0),
    });
    if (numeric(load.bagCount) !== bagCount) {
      throw new LogisticsError(503, "offer-incomplete", "Last-Mile load snapshot does not match its Delivery Groups");
    }
    const floorRate = { baseKobo: floorSnapshot.baseKobo, perKilometerKobo: floorSnapshot.perKilometerKobo, perMinuteKobo: floorSnapshot.perMinuteKobo };
    const runnerPayableKobo = Math.ceil(
      floorRate.baseKobo + (route.distanceMeters / 1000) * floorRate.perKilometerKobo +
      (route.durationMs / 60_000) * floorRate.perMinuteKobo,
    );
    return this.completeRunnerOffer(row, route, load, capacity, groups, contract, rawSnapshot, runnerPayableKobo, {
      optimizedTrip: true,
      groupCount: groups.length,
      distanceMeters: route.distanceMeters,
      durationMs: route.durationMs,
      floorRate,
    });
  }

  private completeRunnerOffer(
    row: Row,
    route: LogisticsRoute,
    load: Record<string, unknown>,
    capacity: { used: number; limit: number; unit: string },
    groups: Row[],
    contract: Row,
    rawSnapshot: Record<string, unknown>,
    calculatedPayableKobo: number,
    calculation: Record<string, unknown>,
  ): RunnerOfferView {
    const storedEarning = rawSnapshot.earningSnapshot as Record<string, unknown> | undefined;
    const fixedPayable = row.fixed_runner_payable_kobo === null || row.fixed_runner_payable_kobo === undefined ? null : numeric(row.fixed_runner_payable_kobo);
    const runnerPayableKobo = storedEarning ? numeric(storedEarning.runnerPayableKobo ?? storedEarning.amountKobo) : fixedPayable ?? calculatedPayableKobo;
    if (!Number.isSafeInteger(runnerPayableKobo) || runnerPayableKobo < 0) {
      throw new LogisticsError(503, "earning-snapshot-invalid", "Runner earning snapshot is invalid");
    }
    return {
      id: text(row.id),
      tripId: text(row.trip_id),
      runnerId: text(row.runner_id),
      runnerChannel: text(row.runner_channel) as RunnerChannel,
      channelPreference: RunnerChannelPreferenceSchema.parse(row.channel_preference),
      status: text(row.status) as RunnerOfferView["status"],
      offeredAt: millis(row.offered_at),
      expiresAt: millis(row.expires_at),
      route,
      fixedRunnerPayableKobo: runnerPayableKobo,
      tripStatus: text(row.trip_status),
      load,
      capacity,
      earningSnapshot: {
        ...storedEarning,
        contractId: storedEarning?.contractId ? text(storedEarning.contractId) : text(contract.id),
        runnerPayableKobo,
        amountKobo: runnerPayableKobo,
        calculation: storedEarning?.calculation ?? parseJson(row.payable_snapshot as Record<string, unknown> | null) ?? calculation,
      },
      deliveryGroups: groups.map((group) => ({
        id: text(group.id),
        mode: text(group.mode),
        destination: parseJson(group.destination),
        cartIds: parseJson(group.cart_ids),
        bagCount: numeric(group.bag_count),
        lockedAt: group.locked_at === null ? null : millis(group.locked_at),
      })),
    };
  }

  async acceptRunnerOffer(actor: RunnerActor, offerId: string, now: number) {
    const runnerIds = new Set<string>([actor.id]);
    let groupIds: string[] = [];
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const existing = await one(tx, sql`
        SELECT a.*, o.runner_id FROM dispatch_assignments a
        JOIN dispatch_offers o ON o.id = a.offer_id
        WHERE a.offer_id = ${offerId} OR a.trip_id = (SELECT trip_id FROM dispatch_offers WHERE id = ${offerId})
        LIMIT 1
      `);
      if (existing) {
        if (text(existing.runner_id) !== actor.id || text(existing.offer_id) !== offerId) {
          throw new LogisticsError(409, "offer-already-assigned", "Another Runner has already accepted this Delivery Leg");
        }
        return this.assignmentProjection(existing, true);
      }
      const row = requireRow(await one(tx, sql`
        SELECT o.*, t.plan_id, t.leg, t.route_id, t.route_version, t.proposed_geometry,
          t.proposed_distance_meters, t.proposed_duration_ms, t.second_mile_load_id, t.fixed_runner_payable_kobo, t.payable_snapshot, t.status AS trip_status,
          origin.market_id, r.origin_point_id, r.destination_point_id
        FROM dispatch_offers o
        JOIN fulfillment_trips t ON t.id = o.trip_id
        LEFT JOIN logistics_routes r ON r.id = t.route_id AND r.version = t.route_version
        LEFT JOIN logistics_network_points origin ON origin.id = r.origin_point_id
        WHERE o.id = ${offerId} AND o.runner_id = ${actor.id}
        FOR UPDATE OF o, t
      `), "Runner Offer not found");
      if (row.status !== "open" || millis(row.expires_at) <= now || !["proposed", "dispatching"].includes(text(row.trip_status))) {
        throw new LogisticsError(409, "offer-unavailable", "Runner Offer is no longer open");
      }
      const offer = await this.runnerOfferView(tx, row, now);
      if (!offer) throw new LogisticsError(409, "offer-not-eligible", "Runner channel, Dispatch window, Contract, or Delivery Group readiness is not eligible");
      groupIds = offer.deliveryGroups.map((group) => String(group.id));
      if (offer.capacity.used > offer.capacity.limit) throw new LogisticsError(409, "capacity-exceeded", "Runner Trip exceeds its declared capacity");
      const accepted = await rows(tx, sql`
        UPDATE dispatch_offers SET status = 'accepted'
        WHERE id = ${offerId} AND runner_id = ${actor.id} AND status = 'open' AND expires_at > ${date(now)}
        RETURNING id
      `);
      if (accepted.length === 0) throw new LogisticsError(409, "offer-unavailable", "Runner Offer was concurrently consumed");
      const assignmentId = `dispatch-assignment:${offerId}`;
      const inserted = await rows(tx, sql`
        INSERT INTO dispatch_assignments (
          id, trip_id, offer_id, contract_id, runner_id, runner_channel, runner_payable_kobo, accepted_at
        ) VALUES (
          ${assignmentId}, ${offer.tripId}, ${offerId}, ${text(offer.earningSnapshot.contractId)}, ${actor.id},
          ${offer.runnerChannel}, ${offer.earningSnapshot.runnerPayableKobo}, ${date(now)}
        )
        ON CONFLICT DO NOTHING RETURNING *
      `);
      if (inserted.length === 0) throw new LogisticsError(409, "offer-already-assigned", "Only the first eligible Runner acceptance can win");
      const trip = await rows(tx, sql`
        UPDATE fulfillment_trips SET status = 'assigned'
        WHERE id = ${offer.tripId} AND status IN ('proposed', 'dispatching')
        RETURNING id
      `);
      if (trip.length === 0) throw new LogisticsError(409, "trip-unavailable", "Runner Trip changed before assignment");
      const expiredOffers = await rows(tx, sql`
        UPDATE dispatch_offers SET status = 'expired'
        WHERE trip_id = ${offer.tripId} AND id <> ${offerId} AND status = 'open'
        RETURNING runner_id
      `);
      for (const expired of expiredOffers) runnerIds.add(text(expired.runner_id));
      await appendOutbox(tx, {
        id: `outbox:runner-assignment:${assignmentId}`,
        aggregateType: "fulfillment-trip",
        aggregateId: offer.tripId,
        eventType: "logistics.runner-offer.accepted",
        dedupeKey: `logistics.runner-offer.accepted:${offerId}`,
        payload: { offerId, tripId: offer.tripId, assignmentId, runnerId: actor.id, runnerPayableKobo: offer.earningSnapshot.runnerPayableKobo },
        now,
      });
      return this.assignmentProjection(inserted[0]!, false);
    }), () => ({ runnerIds: [...runnerIds], groupIds }));
  }

  private assignmentProjection(assignment: Row, idempotent: boolean) {
    return {
      id: text(assignment.id),
      assignmentId: text(assignment.id),
      tripId: text(assignment.trip_id),
      offerId: text(assignment.offer_id),
      contractId: text(assignment.contract_id),
      runnerId: text(assignment.runner_id),
      runnerChannel: text(assignment.runner_channel),
      runnerPayableKobo: numeric(assignment.runner_payable_kobo),
      acceptedAt: millis(assignment.accepted_at),
      status: "assigned",
      idempotent,
    };
  }

  async declineRunnerOffer(actor: RunnerActor, offerId: string, now: number) {
    let groupIds: string[] = [];
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const offer = requireRow(await one(tx, sql`
        SELECT o.*, COALESCE((
          SELECT jsonb_agg(pg.delivery_group_id) FROM fulfillment_plan_groups pg
          JOIN fulfillment_trips t ON t.plan_id = pg.plan_id
          WHERE t.id = o.trip_id
        ), '[]'::jsonb) AS group_ids
        FROM dispatch_offers o WHERE o.id = ${offerId} AND o.runner_id = ${actor.id} FOR UPDATE OF o
      `), "Runner Offer not found");
      groupIds = parseJson(offer.group_ids as string[]);
      if (offer.status === "rejected") return { offerId, status: "rejected", idempotent: true };
      if (offer.status !== "open") throw new LogisticsError(409, "offer-unavailable", "Only an open Runner Offer can be declined");
      await tx.execute(sql`UPDATE dispatch_offers SET status = 'rejected' WHERE id = ${offerId} AND status = 'open'`);
      await appendOutbox(tx, {
        id: `outbox:runner-offer-declined:${offerId}`,
        aggregateType: "dispatch-offer",
        aggregateId: offerId,
        eventType: "logistics.runner-offer.declined",
        dedupeKey: `logistics.runner-offer.declined:${offerId}`,
        payload: { offerId, tripId: text(offer.trip_id), runnerId: actor.id, declinedAt: now },
        now,
      });
      return { offerId, status: "rejected", idempotent: false };
    }), () => ({ runnerIds: [actor.id], groupIds }));
  }

  async buyerDeliveryGroup(buyerId: string, deliveryGroupId: string): Promise<BuyerFulfillmentProjection> {
    const group = requireRow(await one(this.db, sql`
      SELECT * FROM delivery_groups WHERE id = ${deliveryGroupId} AND buyer_id = ${buyerId}
    `), "Buyer Delivery Group not found");
    const carts = await rows(this.db, sql`
      SELECT * FROM fulfillment_carts WHERE delivery_group_id = ${deliveryGroupId} AND buyer_id = ${buyerId}
      ORDER BY cart_id
    `);
    if (carts.length === 0) throw new LogisticsError(404, "not-found", "Buyer Delivery Group not found");
    const cartIds = carts.map((cart) => text(cart.cart_id));
    const [finalEvents, activeTrips, executionTrips, homePlans] = await Promise.all([
      rows(this.db, sql`
        SELECT DISTINCT s.subject_id FROM custody_events e
        JOIN custody_event_subjects s ON s.event_id = e.id
        WHERE s.subject_type = 'cart' AND s.subject_id = ANY(${textArray(cartIds)}::text[])
          AND e.action IN ('delivery', 'collection') AND e.confirmation_state = 'confirmed'
      `),
      rows(this.db, sql`
        SELECT t.status FROM fulfillment_trips t
        JOIN fulfillment_plan_groups pg ON pg.plan_id = t.plan_id
        WHERE pg.delivery_group_id = ${deliveryGroupId} AND t.leg = 'last-mile'
          AND t.status IN ('assigned', 'in-progress')
      `),
      rows(this.db, sql`
        SELECT t.leg, t.status, t.created_at, t.completed_at, t.proposed_duration_ms
        FROM fulfillment_trips t
        JOIN fulfillment_plan_groups pg ON pg.plan_id = t.plan_id
        WHERE pg.delivery_group_id = ${deliveryGroupId} AND t.status <> 'cancelled'
          AND (t.execution_plan_id IS NOT NULL OR t.leg = 'last-mile')
        ORDER BY t.created_at, t.id
      `),
      rows(this.db, sql`
        SELECT version, snapshot, created_at FROM execution_plans
        WHERE delivery_group_id = ${deliveryGroupId} AND status NOT IN ('draft', 'cancelled')
        ORDER BY version DESC LIMIT 1
      `),
    ]);
    const allReady = carts.every((cart) => cart.payment_status === "paid" && cart.preparation_status === "ready-for-collection");
    const allPaid = carts.every((cart) => cart.payment_status === "paid");
    const derivedStatus = finalEvents.length === cartIds.length ? "completed" : activeTrips.length > 0 ? "out-for-delivery" :
      allReady ? "ready-for-collection" : allPaid ? "being-prepared" : "confirmed";
    const status = text(group.buyer_status ?? derivedStatus) as typeof derivedStatus;
    const destination = parseJson(group.destination as Record<string, unknown>);
    const charges = parseJson(group.charge_snapshot as Record<string, unknown> | null) ?? {};
    const itemized = charges.charges as Record<string, unknown> | undefined;
    const deliveryKobo = numeric(charges.deliveryKobo ?? charges.deliveryTotalKobo ?? charges.totalKobo ?? itemized?.totalKobo ?? 0);
    const goodsKobo = numeric(charges.goodsKobo ?? charges.goodsTotalKobo ?? 0);
    const updatedAt = Math.max(
      millis(group.updated_at),
      ...carts.map((cart) => millis(cart.updated_at)),
      ...executionTrips.map((trip) => millis(trip.created_at)),
      ...homePlans.map((plan) => millis(plan.created_at)),
    );
    const quotedArrivals = (Array.isArray(charges.cartQuotes) ? charges.cartQuotes : []).flatMap((value) => {
      const quote = record(value);
      const snapshot = record(quote?.snapshot);
      const path = record(snapshot?.cartPath);
      if (!quote || !snapshot || !path) return [];
      const lastMile = record(snapshot.standaloneLastMileRoute);
      const durationMs = numeric(path.totalEstimatedDurationMs) + numeric(lastMile?.durationMs ?? 0);
      const createdAt = numeric(quote.createdAt);
      if (!Number.isSafeInteger(createdAt) || !Number.isFinite(durationMs)) return [];
      return [{ earliestAt: createdAt + durationMs, latestAt: createdAt + durationMs }];
    });
    let etaRange = quotedArrivals.length > 0 ? {
      earliestAt: Math.max(...quotedArrivals.map((range) => range.earliestAt)),
      latestAt: Math.max(...quotedArrivals.map((range) => range.latestAt)),
    } : null;
    const lastMileTrips = executionTrips.filter((trip) => text(trip.leg) === "last-mile");
    const secondMileTrips = executionTrips.filter((trip) => text(trip.leg) === "second-mile");
    const homePlan = homePlans[0];
    if (lastMileTrips.length > 0) {
      const arrivalAt = Math.max(...lastMileTrips.map((trip) => trip.completed_at === null
        ? millis(trip.created_at) + numeric(trip.proposed_duration_ms)
        : millis(trip.completed_at)));
      etaRange = { earliestAt: arrivalAt, latestAt: arrivalAt };
    } else if (homePlan) {
      const snapshot = parseJson(homePlan.snapshot as { route?: { durationMs?: number } });
      const durationMs = numeric(snapshot.route?.durationMs);
      if (Number.isFinite(durationMs)) {
        const arrivalAt = millis(homePlan.created_at) + durationMs;
        etaRange = { earliestAt: arrivalAt, latestAt: arrivalAt };
      }
    } else if (secondMileTrips.length > 0) {
      const lastMileDurationMs = group.mode === "home" ? Math.max(0, ...(Array.isArray(charges.standaloneLastMileRoutes) ? charges.standaloneLastMileRoutes : []).map((entry) => {
        const route = record(record(entry)?.route);
        return numeric(route?.durationMs ?? 0);
      })) : 0;
      const arrivalAt = Math.max(...secondMileTrips.map((trip) =>
        (trip.completed_at === null ? millis(trip.created_at) + numeric(trip.proposed_duration_ms) : millis(trip.completed_at)) + lastMileDurationMs));
      etaRange = { earliestAt: arrivalAt, latestAt: arrivalAt };
    }
    return projectBuyerFulfillment({
      id: deliveryGroupId,
      status,
      destination: {
        kind: text(group.mode) as "collection" | "home",
        label: text(destination.label ?? (group.mode === "home" ? "Home delivery" : "Collection")),
        instructions: text(destination.instructions ?? "Use your current custody code"),
      },
      goodsKobo,
      deliveryKobo,
      etaRange,
      outstandingDemurrageKobo: numeric(group.outstanding_demurrage_kobo ?? charges.outstandingDemurrageKobo ?? 0),
      collectionAvailableFrom: group.collection_available_from ? millis(group.collection_available_from) : charges.collectionAvailableFrom === undefined ? null : numeric(charges.collectionAvailableFrom),
      prepaidStorageEndsAt: group.prepaid_storage_ends_at ? millis(group.prepaid_storage_ends_at) : charges.prepaidStorageEndsAt === undefined ? null : numeric(charges.prepaidStorageEndsAt),
      ...(charges.actionRequired !== undefined || group.action_state !== undefined ? { actionRequired: group.action_state === "awaiting-collection" ? "collect" as const : group.action_state === "awaiting-demurrage-payment" ? "pay-demurrage" as const : group.action_state === "awaiting-payment" ? "await-triage" as const : (charges.actionRequired as "none" | "collect" | "pay-demurrage" | "await-triage" | undefined) ?? "none" as const } : {}),
      updatedAt,
    });
  }

  async resolveOperatorScope(userId: string, organizationId: string, pointId: string) {
    const row = await one(this.db, sql`
      SELECT m.id AS member_id, m.organization_id, m.role AS member_role,
        link.participant_id, link.user_id, m.role AS point_role
      FROM participant_auth_participant_link link
      JOIN operator_member m ON m.user_id = link.user_id
      JOIN operator_organization organization ON organization.id = m.organization_id
      JOIN logistics_network_points point ON point.organization_id = m.organization_id
      WHERE link.user_id = ${userId} AND m.organization_id = ${organizationId}
        AND point.id = ${pointId}
      LIMIT 1
    `);
    if (!row) throw new LogisticsError(403, "point-scope-required", "Authenticated Participant has no active Organization Point Role");
    const role = text(row.point_role ?? row.member_role) as OperatorScope["role"];
    if (!OPERATOR_ROLES.has(role)) throw new LogisticsError(403, "forbidden", "Organization Point Role is not recognized");
    return {
      kind: "operator" as const,
      participantId: text(row.participant_id),
      userId: text(row.user_id),
      memberId: text(row.member_id),
      organizationId: text(row.organization_id),
      pointId,
      role,
    };
  }

  async listOperatorPoints(userId: string, organizationId: string) {
    const result = await rows(this.db, sql`
      SELECT p.id, p.name, p.kind, p.operational_state,
        COALESCE((
          SELECT jsonb_agg(mapping.market_id ORDER BY (mapping.market_id = p.market_id) DESC, mapping.market_id)
          FROM logistics_market_points mapping WHERE mapping.point_id = p.id
        ), jsonb_build_array(p.market_id)) AS market_ids
      FROM participant_auth_participant_link link
      JOIN operator_member member ON member.user_id = link.user_id
      JOIN logistics_network_points p ON p.organization_id = member.organization_id
      WHERE link.user_id = ${userId} AND member.organization_id = ${organizationId}
      ORDER BY p.name, p.id
    `);
    return result.map((point): OperatorPointView => ({
      id: text(point.id),
      name: text(point.name),
      kind: text(point.kind),
      operationalState: text(point.operational_state),
      marketIds: parseJson(point.market_ids as string[]),
    }));
  }

  private async assertOperatorScope(
    executor: Executor,
    scope: OperatorScope,
    pointId: string,
    permission?: "custody" | "inventory" | "dispatch" | "manage",
  ): Promise<void> {
    if (scope.pointId !== pointId) throw new LogisticsError(403, "point-scope-required", "Organization Point Role does not match this Point");
    const row = await one(executor, sql`
      SELECT member.role AS point_role, member.role AS member_role
      FROM participant_auth_participant_link link
      JOIN operator_member member ON member.user_id = link.user_id AND member.id = ${scope.memberId}
      JOIN logistics_network_points point ON point.organization_id = member.organization_id
      WHERE link.participant_id = ${scope.participantId} AND link.user_id = ${scope.userId}
        AND member.organization_id = ${scope.organizationId} AND point.id = ${pointId}
    `);
    if (!row) throw new LogisticsError(403, "point-scope-required", "A current mapped Organization Point Role is required");
    const role = text(row.point_role ?? row.member_role) as OperatorScope["role"];
    if (!OPERATOR_ROLES.has(role) || (permission && !operatorRoleCan(role, permission))) {
      throw new LogisticsError(403, "forbidden", `Organization Point Role cannot perform ${permission ?? "this operation"}`);
    }
  }

  private cartPointCondition(pointId: string): SQL {
    return sql`(
      g.consolidation_point_id = ${pointId} OR EXISTS (
        SELECT 1 FROM fulfillment_plan_groups scope_pg
        JOIN fulfillment_trips scope_t ON scope_t.plan_id = scope_pg.plan_id
        LEFT JOIN logistics_routes scope_r ON scope_r.id = scope_t.route_id AND scope_r.version = scope_t.route_version
        LEFT JOIN fulfillment_trip_stops scope_s ON scope_s.trip_id = scope_t.id
        WHERE scope_pg.delivery_group_id = g.id AND (
          scope_r.origin_point_id = ${pointId} OR scope_r.destination_point_id = ${pointId} OR scope_s.point_id = ${pointId}
        )
      )
    )`;
  }

  async operatorDashboard(scope: OperatorScope, pointId: string, now: number) {
    await this.assertOperatorScope(this.db, scope, pointId);
    const [inventory, routes, discrepancies] = await Promise.all([
      this.operatorInventory(scope, pointId),
      this.operatorRoutes(scope, pointId, now),
      this.listPackagingDiscrepancies(scope, pointId),
    ]);
    const items = inventory.items as Array<Record<string, unknown>>;
    return {
      pointId,
      incomingCarts: numeric(inventory.incomingCarts),
      storedCarts: items.length,
      awaitingCollection: items.filter((item) => item.status === "ready-for-collection").length,
      activeRuns: routes.filter((route) => route.active === true).length,
      exceptions: discrepancies.filter((item) => item.status === "open").map((item) => ({
        id: item.id,
        kind: "packaging_discrepancy",
        status: item.status,
        message: `Packaging discrepancy for ${item.productId}`,
        createdAt: item.recordedAt,
      })),
    };
  }

  async operatorIncomingCarts(scope: OperatorScope, pointId: string) {
    await this.assertOperatorScope(this.db, scope, pointId);
    return rows(this.db, sql`
      SELECT c.cart_id, c.market_id, c.buyer_id, c.payment_status, c.preparation_status,
        c.bag_count, c.declared_bag_volume_cm3, c.delivery_group_id, g.mode, g.destination
      FROM fulfillment_carts c
      JOIN delivery_groups g ON g.id = c.delivery_group_id
      WHERE ${this.cartPointCondition(pointId)}
        AND NOT EXISTS (
          SELECT 1 FROM custody_event_subjects s JOIN custody_events e ON e.id = s.event_id
          WHERE s.subject_type = 'cart' AND s.subject_id = c.cart_id
            AND e.action IN ('sortation-receipt', 'consolidation-receipt') AND e.confirmation_state = 'confirmed'
        )
      ORDER BY c.created_at, c.cart_id
    `).then((items) => items.map((item) => ({
      cartId: text(item.cart_id),
      marketId: text(item.market_id),
      buyerId: text(item.buyer_id),
      paymentStatus: text(item.payment_status),
      preparationStatus: text(item.preparation_status),
      bagCount: numeric(item.bag_count),
      declaredBagVolumeCm3: numeric(item.declared_bag_volume_cm3),
      deliveryGroupId: text(item.delivery_group_id),
      mode: text(item.mode),
      destination: parseJson(item.destination),
    })));
  }

  async operatorInventory(scope: OperatorScope, pointId: string) {
    await this.assertOperatorScope(this.db, scope, pointId);
    const point = requireRow(await one(this.db, sql`SELECT * FROM logistics_network_points WHERE id = ${pointId}`), "Logistics Point not found");
    const items = await rows(this.db, sql`
      SELECT c.cart_id, c.bag_count, c.preparation_status, c.updated_at, movement.to_location,
        movement.created_at AS moved_at, discrepancy.verified_weight_kg
      FROM fulfillment_carts c
      JOIN delivery_groups g ON g.id = c.delivery_group_id
      LEFT JOIN LATERAL (
        SELECT m.metadata->>'toLocation' AS to_location, m.occurred_at AS created_at FROM governance_audit m
        WHERE m.action = 'logistics.inventory.moved' AND m.entity_type = 'fulfillment-cart'
          AND m.entity_id = c.cart_id AND m.metadata->>'pointId' = ${pointId}
        ORDER BY m.occurred_at DESC LIMIT 1
      ) movement ON true
      LEFT JOIN LATERAL (
        SELECT (d.observed_snapshot->>'verifiedWeightKg')::float AS verified_weight_kg
        FROM packaging_discrepancies d WHERE d.cart_id = c.cart_id ORDER BY d.recorded_at DESC LIMIT 1
      ) discrepancy ON true
      WHERE ${this.cartPointCondition(pointId)}
        AND EXISTS (
          SELECT 1 FROM custody_event_subjects s JOIN custody_events e ON e.id = s.event_id
          WHERE s.subject_type = 'cart' AND s.subject_id = c.cart_id
            AND e.action IN ('sortation-receipt', 'consolidation-receipt') AND e.confirmation_state = 'confirmed'
        )
        AND NOT EXISTS (
          SELECT 1 FROM custody_event_subjects s JOIN custody_events e ON e.id = s.event_id
          WHERE s.subject_type = 'cart' AND s.subject_id = c.cart_id
            AND e.action IN ('delivery', 'collection') AND e.confirmation_state = 'confirmed'
        )
      ORDER BY c.updated_at, c.cart_id
    `);
    const incoming = await one(this.db, sql`
      SELECT COUNT(*)::int AS count FROM fulfillment_carts c JOIN delivery_groups g ON g.id = c.delivery_group_id
      WHERE ${this.cartPointCondition(pointId)} AND NOT EXISTS (
        SELECT 1 FROM custody_event_subjects s JOIN custody_events e ON e.id = s.event_id
        WHERE s.subject_type = 'cart' AND s.subject_id = c.cart_id
          AND e.action IN ('sortation-receipt', 'consolidation-receipt') AND e.confirmation_state = 'confirmed'
      )
    `);
    return {
      pointId,
      capacity: { occupied: items.reduce((sum, item) => sum + numeric(item.bag_count), 0), total: numeric(point.bag_capacity), unit: "bags" },
      incomingCarts: numeric(incoming?.count),
      locations: [...new Map(items.filter((item) => item.to_location !== null).map((item) => [text(item.to_location), text(item.to_location)])).values()]
        .map((name) => ({ id: name, name, occupied: items.filter((item) => item.to_location === name).length })),
      items: items.map((item) => ({
        cartId: text(item.cart_id),
        storageLocation: optional(item.to_location as string | null),
        packageCount: numeric(item.bag_count),
        measuredWeightKg: item.verified_weight_kg === null ? undefined : numeric(item.verified_weight_kg),
        receivedAt: millis(item.updated_at),
        movedAt: item.moved_at === null ? null : millis(item.moved_at),
        status: text(item.preparation_status),
      })),
    };
  }

  async recordInventoryMovement(scope: OperatorScope, pointId: string, input: { id: string; cartId: string; fromLocation: string; toLocation: string; note?: string }, now: number) {
    let groupId = "";
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      await this.assertOperatorScope(tx, scope, pointId, "inventory");
      const cart = requireRow(await one(tx, sql`
        SELECT c.cart_id, c.delivery_group_id FROM fulfillment_carts c JOIN delivery_groups g ON g.id = c.delivery_group_id
        WHERE c.cart_id = ${input.cartId} AND ${this.cartPointCondition(pointId)}
          AND EXISTS (
            SELECT 1 FROM custody_event_subjects s JOIN custody_events e ON e.id = s.event_id
            WHERE s.subject_type = 'cart' AND s.subject_id = c.cart_id
              AND e.action IN ('sortation-receipt', 'consolidation-receipt') AND e.confirmation_state = 'confirmed'
          )
        FOR UPDATE OF c
      `), "Received Cart at this Point not found");
      groupId = text(cart.delivery_group_id);
      const metadata = {
        pointId,
        cartId: input.cartId,
        fromLocation: input.fromLocation,
        toLocation: input.toLocation,
        note: input.note ?? null,
      };
      await tx.execute(sql`
        INSERT INTO governance_audit (
          id, actor_id, entity_type, entity_id, action, evidence_refs, metadata, occurred_at
        ) VALUES (
          ${input.id}, ${scope.participantId}, 'fulfillment-cart', ${input.cartId}, 'logistics.inventory.moved',
          '{}'::text[], ${JSON.stringify(metadata)}::jsonb, ${date(now)}
        )
        ON CONFLICT (id) DO NOTHING
      `);
      const stored = requireRow(await one(tx, sql`SELECT * FROM governance_audit WHERE id = ${input.id}`), "Inventory movement was not stored");
      const storedMetadata = parseJson(stored.metadata as Record<string, unknown>);
      if (text(stored.entity_id) !== input.cartId || text(storedMetadata.pointId) !== pointId || text(stored.actor_id) !== scope.participantId) {
        throw new LogisticsError(409, "idempotency-conflict", "Inventory movement idempotency key names a different operation");
      }
      await appendOutbox(tx, {
        id: `outbox:inventory-movement:${input.id}`,
        aggregateType: "fulfillment-cart",
        aggregateId: input.cartId,
        eventType: "logistics.inventory.moved",
        dedupeKey: `logistics.inventory.moved:${input.id}`,
        payload: { ...input, pointId, actorParticipantId: scope.participantId },
        now,
      });
      return { id: input.id, cartId: input.cartId, pointId, fromLocation: input.fromLocation, toLocation: input.toLocation, createdAt: millis(stored.occurred_at) };
    }), () => ({ groupIds: [groupId] }));
  }

  async operatorRoutes(scope: OperatorScope, pointId: string, now: number) {
    await this.assertOperatorScope(this.db, scope, pointId);
    return this.plannedRoutes(this.db, pointId, now);
  }

  async operatorRunnerAssociations(scope: OperatorScope, pointId: string) {
    await this.assertOperatorScope(this.db, scope, pointId);
    const result = await rows(this.db, sql`
      SELECT association.id, association.legal_name, association.status,
        COUNT(DISTINCT membership.runner_id)::int AS runner_count
      FROM rider_associations association
      JOIN runner_pools pool ON pool.rider_association_id = association.id
      JOIN logistics_network_points point ON point.market_id = pool.market_id
      LEFT JOIN runner_pool_memberships membership ON membership.pool_id = pool.id AND membership.active = true
      WHERE point.id = ${pointId} AND pool.active = true
      GROUP BY association.id, association.legal_name, association.status
      ORDER BY association.legal_name, association.id
    `);
    return result.map((association) => ({
      id: text(association.id),
      name: text(association.legal_name),
      status: text(association.status),
      runnerCount: numeric(association.runner_count),
    }));
  }

  async createDispatchOffer(scope: OperatorScope, pointId: string, input: { offerId: string; tripId: string; runnerId: string }, now: number) {
    let groupIds: string[] = [];
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      await this.assertOperatorScope(tx, scope, pointId, "dispatch");
      const trip = requireRow(await one(tx, sql`
        SELECT t.*, COALESCE(origin.market_id, (
          SELECT cart.market_id FROM fulfillment_plan_groups plan_group
          JOIN fulfillment_carts cart ON cart.delivery_group_id = plan_group.delivery_group_id
          WHERE plan_group.plan_id = t.plan_id ORDER BY cart.market_id, cart.cart_id LIMIT 1
        )) AS market_id, r.origin_point_id, r.destination_point_id,
          COALESCE((SELECT jsonb_agg(pg.delivery_group_id) FROM fulfillment_plan_groups pg WHERE pg.plan_id = t.plan_id), '[]'::jsonb) AS group_ids
        FROM fulfillment_trips t
        LEFT JOIN logistics_routes r ON r.id = t.route_id AND r.version = t.route_version
        LEFT JOIN logistics_network_points origin ON origin.id = r.origin_point_id
        WHERE t.id = ${input.tripId} AND t.leg IN ('second-mile', 'last-mile')
          AND t.status IN ('proposed', 'dispatching')
          AND (r.origin_point_id = ${pointId} OR r.destination_point_id = ${pointId} OR EXISTS (
            SELECT 1 FROM fulfillment_trip_stops s WHERE s.trip_id = t.id AND s.point_id = ${pointId}
          ))
        FOR UPDATE OF t
      `), "Proposed Runner Trip at this Point not found");
      groupIds = parseJson(trip.group_ids as string[]);
      const policy = requireRow(await one(tx, sql`
        SELECT * FROM dispatch_policies WHERE market_id = ${trip.market_id} AND leg = ${trip.leg} AND active = true
      `), "Active per-Market/per-leg Dispatch Policy not found");
      const contract = requireRow(await one(tx, sql`
        SELECT * FROM runner_contracts
        WHERE runner_id = ${input.runnerId} AND leg = ${trip.leg} AND active = true
          AND effective_from <= ${date(now)} AND (effective_to IS NULL OR effective_to > ${date(now)})
        ORDER BY effective_from DESC LIMIT 1
      `), "Eligible Runner Contract not found");
      if (contract.channel === "gig" && !policy.gig_enabled) throw new LogisticsError(409, "gig-disabled", "Gig participation is disabled for this Delivery Leg");
      const expiresAt = now + numeric(policy.preferred_window_ms) + numeric(policy.all_runner_window_ms);
      const policySnapshot = {
        preferredChannel: text(policy.preferred_channel ?? "internal"),
        gigEnabled: Boolean(policy.gig_enabled),
        advantageWindowMs: numeric(policy.preferred_window_ms),
        openWindowMs: numeric(policy.all_runner_window_ms),
      };
      await tx.execute(sql`
        INSERT INTO dispatch_offers (
          id, trip_id, runner_id, runner_channel, channel_preference, route_snapshot,
          status, offered_at, expires_at
        ) VALUES (
          ${input.offerId}, ${input.tripId}, ${input.runnerId}, ${text(contract.channel)}, 'any',
          ${JSON.stringify({ routeId: text(trip.route_id), routeVersion: numeric(trip.route_version), policySnapshot })}::jsonb,
          'open', ${date(now)}, ${date(expiresAt)}
        )
        ON CONFLICT (id) DO NOTHING
      `);
      const stored = requireRow(await one(tx, sql`SELECT * FROM dispatch_offers WHERE id = ${input.offerId}`), "Runner Offer was not stored");
      if (text(stored.trip_id) !== input.tripId || text(stored.runner_id) !== input.runnerId) {
        throw new LogisticsError(409, "idempotency-conflict", "Runner Offer id names a different Trip or Runner");
      }
      const storedRouteSnapshot = parseJson(stored.route_snapshot as Record<string, unknown>);
      if (!storedRouteSnapshot.earningSnapshot) {
        const offerRow = requireRow(await one(tx, sql`
          SELECT o.*, t.plan_id, t.leg, t.route_id, t.route_version, t.proposed_geometry,
            t.proposed_distance_meters, t.proposed_duration_ms, t.second_mile_load_id, t.fixed_runner_payable_kobo, t.payable_snapshot, t.status AS trip_status,
            origin.market_id, r.origin_point_id, r.destination_point_id
          FROM dispatch_offers o JOIN fulfillment_trips t ON t.id = o.trip_id
          LEFT JOIN logistics_routes r ON r.id = t.route_id AND r.version = t.route_version
          LEFT JOIN logistics_network_points origin ON origin.id = r.origin_point_id
          WHERE o.id = ${input.offerId}
        `), "Runner Offer was not stored");
        const view = await this.runnerOfferView(tx, offerRow, now, true);
        if (!view) throw new LogisticsError(409, "group-not-ready", "Runner Offer requires an eligible Contract and locked, fully ready Delivery Groups");
        const earningSnapshot = view.earningSnapshot;
        const routeSnapshot = { ...storedRouteSnapshot, earningSnapshot };
        await tx.execute(sql`
          UPDATE dispatch_offers SET route_snapshot = ${JSON.stringify(routeSnapshot)}::jsonb WHERE id = ${input.offerId}
        `);
        stored.route_snapshot = routeSnapshot;
      }
      await appendOutbox(tx, {
        id: `outbox:runner-offer-created:${input.offerId}`,
        aggregateType: "fulfillment-trip",
        aggregateId: input.tripId,
        eventType: "logistics.runner-offer.created",
        dedupeKey: `logistics.runner-offer.created:${input.offerId}`,
        payload: { ...input, pointId, actorParticipantId: scope.participantId, offeredAt: now, expiresAt },
        now,
      });
      return { id: input.offerId, offerId: input.offerId, tripId: input.tripId, runnerId: input.runnerId, status: text(stored.status), offeredAt: millis(stored.offered_at), expiresAt: millis(stored.expires_at) };
    }), () => ({ runnerIds: [input.runnerId], groupIds }));
  }

  async listPackagingDiscrepancies(scope?: OperatorScope, pointId?: string) {
    if (scope && pointId) await this.assertOperatorScope(this.db, scope, pointId);
    const result = await rows(this.db, sql`
      SELECT d.* FROM packaging_discrepancies d
      ${scope && pointId ? sql`
        JOIN fulfillment_carts c ON c.cart_id = d.cart_id
        JOIN delivery_groups g ON g.id = c.delivery_group_id
        WHERE ${this.cartPointCondition(pointId)}
      ` : sql``}
      ORDER BY d.recorded_at DESC, d.id
    `);
    return result.map((discrepancy) => this.discrepancyProjection(discrepancy));
  }

  private discrepancyProjection(discrepancy: Row) {
    return {
      id: text(discrepancy.id),
      subjectKind: "product",
      subjectId: text(discrepancy.product_id),
      productId: text(discrepancy.product_id),
      cartId: text(discrepancy.cart_id),
      expected: parseJson(discrepancy.expected_snapshot),
      declared: parseJson(discrepancy.expected_snapshot),
      observed: parseJson(discrepancy.observed_snapshot),
      sortationActual: parseJson(discrepancy.observed_snapshot),
      evidenceRefs: discrepancy.evidence_refs,
      status: text(discrepancy.status),
      recordedBy: text(discrepancy.recorded_by),
      recordedAt: millis(discrepancy.recorded_at),
      resolvedBy: optional(discrepancy.resolved_by as string | null),
      resolvedAt: discrepancy.resolved_at === null ? null : millis(discrepancy.resolved_at),
      financialExposureKobo: null,
      exposureBasis: "Operational observation only; paid Cart charges are never repriced.",
    };
  }

  async recordPackagingDiscrepancy(scope: OperatorScope, pointId: string, input: PackagingDiscrepancyWrite) {
    let groupId = "";
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      await this.assertOperatorScope(tx, scope, pointId, "inventory");
      const packaging = requireRow(await one(tx, sql`
        SELECT p.*, c.delivery_group_id FROM fulfillment_product_packaging p
        JOIN fulfillment_carts c ON c.cart_id = p.cart_id
        JOIN delivery_groups g ON g.id = c.delivery_group_id
        WHERE p.product_id = ${input.productId} AND p.cart_id = ${input.cartId}
          AND ${this.cartPointCondition(pointId)}
        FOR UPDATE OF p, c
      `), "Accepted Product packaging at this Point not found");
      groupId = text(packaging.delivery_group_id);
      const expected = {
        bagCategoryId: text(packaging.bag_category_id),
        bagCategoryVersion: numeric(packaging.bag_category_version),
        bagCount: numeric(packaging.bag_count),
        lengthCm: numeric(packaging.length_cm),
        widthCm: numeric(packaging.width_cm),
        heightCm: numeric(packaging.height_cm),
        maxWeightKg: numeric(packaging.max_weight_kg),
        referenceWeightKg: numeric(packaging.reference_weight_kg),
        svgRef: text(packaging.svg_ref),
      };
      await tx.execute(sql`
        INSERT INTO packaging_discrepancies (
          id, product_id, cart_id, expected_snapshot, observed_snapshot, evidence_refs,
          status, recorded_by, recorded_at
        ) VALUES (
          ${input.id}, ${input.productId}, ${input.cartId}, ${JSON.stringify(expected)}::jsonb,
          ${JSON.stringify(input.observed)}::jsonb, ${textArray(input.evidenceRefs)}::text[], 'open',
          ${scope.participantId}, ${date(input.recordedAt)}
        )
        ON CONFLICT (id) DO NOTHING
      `);
      const stored = requireRow(await one(tx, sql`SELECT * FROM packaging_discrepancies WHERE id = ${input.id}`), "Packaging discrepancy was not stored");
      if (text(stored.product_id) !== input.productId || text(stored.cart_id) !== input.cartId || text(stored.recorded_by) !== scope.participantId) {
        throw new LogisticsError(409, "idempotency-conflict", "Packaging discrepancy id names a different observation");
      }
      await appendOutbox(tx, {
        id: `outbox:packaging-discrepancy:${input.id}`,
        aggregateType: "fulfillment-cart",
        aggregateId: input.cartId,
        eventType: "logistics.packaging-discrepancy.recorded",
        dedupeKey: `logistics.packaging-discrepancy.recorded:${input.id}`,
        payload: { ...input, pointId, actorParticipantId: scope.participantId, expected },
        now: input.recordedAt,
      });
      return this.discrepancyProjection(stored);
    }), () => ({ groupIds: [groupId] }));
  }

  async reviewPackagingDiscrepancy(actor: OpsActor, discrepancyId: string, status: "accepted" | "resolved", now: number) {
    let groupId = "";
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const discrepancy = requireRow(await one(tx, sql`
        SELECT d.*, c.delivery_group_id FROM packaging_discrepancies d
        JOIN fulfillment_carts c ON c.cart_id = d.cart_id
        WHERE d.id = ${discrepancyId} FOR UPDATE OF d
      `), "Packaging discrepancy not found");
      groupId = text(discrepancy.delivery_group_id);
      if (discrepancy.status !== "open" && discrepancy.status !== status) {
        throw new LogisticsError(409, "discrepancy-write-once", "A reviewed Packaging discrepancy cannot be reviewed again with a different decision");
      }
      if (discrepancy.status === "open") {
        await tx.execute(sql`
          UPDATE packaging_discrepancies SET status = ${status}, resolved_by = ${actor.id}, resolved_at = ${date(now)}
          WHERE id = ${discrepancyId} AND status = 'open'
        `);
        await appendOutbox(tx, {
          id: `outbox:packaging-discrepancy-review:${discrepancyId}`,
          aggregateType: "packaging-discrepancy",
          aggregateId: discrepancyId,
          eventType: "logistics.packaging-discrepancy.reviewed",
          dedupeKey: `logistics.packaging-discrepancy.reviewed:${discrepancyId}`,
          payload: { discrepancyId, status, actorId: actor.id },
          now,
        });
      }
      const stored = requireRow(await one(tx, sql`SELECT * FROM packaging_discrepancies WHERE id = ${discrepancyId}`), "Packaging discrepancy not found");
      return this.discrepancyProjection(stored);
    }), () => ({ groupIds: [groupId] }));
  }

  async lockDeliveryGroup(actor: OpsActor | OperatorScope, deliveryGroupId: string, pointId: string | undefined, now: number) {
    return afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      if (actor.kind === "operator") {
        if (!pointId) throw new LogisticsError(403, "point-scope-required", "Point scope is required");
        await this.assertOperatorScope(tx, actor, pointId, "manage");
      }
      const group = requireRow(await one(tx, sql`
        SELECT * FROM delivery_groups WHERE id = ${deliveryGroupId}
          ${actor.kind === "operator" ? sql`AND consolidation_point_id = ${pointId}` : sql``}
        FOR UPDATE
      `), "Delivery Group not found at the authorized Point");
      const carts = await rows(tx, sql`
        SELECT * FROM fulfillment_carts WHERE delivery_group_id = ${deliveryGroupId}
        ORDER BY cart_id FOR UPDATE
      `);
      if (carts.length === 0) throw new LogisticsError(409, "group-not-ready", "Delivery Group requires at least one durable Cart");
      if (carts.some((cart) => cart.buyer_id !== group.buyer_id || cart.payment_status !== "paid" || cart.preparation_status !== "ready-for-collection")) {
        throw new LogisticsError(409, "group-not-ready", "Every existing Cart must be paid and ready; triage cannot mark an absent Cart ready");
      }
      if (group.locked_at === null) {
        const locked = await rows(tx, sql`
          UPDATE delivery_groups SET locked_at = ${date(now)}, updated_at = ${date(now)}
          WHERE id = ${deliveryGroupId} AND locked_at IS NULL
            AND EXISTS (SELECT 1 FROM fulfillment_carts WHERE delivery_group_id = ${deliveryGroupId})
            AND NOT EXISTS (
              SELECT 1 FROM fulfillment_carts WHERE delivery_group_id = ${deliveryGroupId}
                AND (buyer_id <> ${text(group.buyer_id)} OR payment_status <> 'paid' OR preparation_status <> 'ready-for-collection')
            )
          RETURNING locked_at
        `);
        if (locked.length === 0) throw new LogisticsError(409, "group-not-ready", "Delivery Group readiness changed concurrently");
        await appendOutbox(tx, {
          id: `outbox:delivery-group-locked:${deliveryGroupId}`,
          aggregateType: "delivery-group",
          aggregateId: deliveryGroupId,
          eventType: "logistics.delivery-group.locked",
          dedupeKey: `logistics.delivery-group.locked:${deliveryGroupId}`,
          payload: { deliveryGroupId, cartIds: carts.map((cart) => text(cart.cart_id)), actorId: actor.kind === "ops" ? actor.id : actor.participantId },
          now,
        });
      }
      const stored = requireRow(await one(tx, sql`SELECT * FROM delivery_groups WHERE id = ${deliveryGroupId}`), "Delivery Group not found");
      return {
        id: deliveryGroupId,
        deliveryGroupId,
        status: "locked",
        lockedAt: millis(stored.locked_at),
        carts: carts.map((cart) => ({ cartId: text(cart.cart_id), marketId: text(cart.market_id), paymentStatus: text(cart.payment_status), preparationStatus: text(cart.preparation_status) })),
      };
    }), { groupIds: [deliveryGroupId] });
  }

  async issueCustodyChallenge(actor: ParticipantActor | OperatorScope, challenge: CustodyChallengeWrite) {
    return this.db.transaction(async (tx) => {
      await this.assertCustodyActor(tx, actor, challenge.action, challenge.subjects, challenge.tripId, challenge.pointId);
      const challengeSubjects = {
        ...challenge.subjects,
        action: challenge.action,
        pointId: challenge.pointId ?? null,
      };
      await tx.execute(sql`
        INSERT INTO custody_challenges (
          id, trip_id, kind, challenge_digest, subjects, issued_to_actor_id, issued_by_actor_id,
          issued_at, expires_at, consumed_at
        ) VALUES (
          ${challenge.id}, ${challenge.tripId ?? null}, 'short-code', ${challenge.codeDigest},
          ${JSON.stringify(challengeSubjects)}::jsonb, ${challenge.issuedBy}, ${challenge.issuedBy},
          ${date(challenge.issuedAt)}, ${date(challenge.expiresAt)}, NULL
        )
      `);
      return {
        id: challenge.id,
        challengeId: challenge.id,
        action: challenge.action,
        subjects: challenge.subjects,
        tripId: challenge.tripId,
        pointId: challenge.pointId,
        issuedAt: challenge.issuedAt,
        expiresAt: challenge.expiresAt,
      };
    });
  }

  async verifyCustodyChallenge(actor: ParticipantActor | OperatorScope, proof: CustodyProofInput, secret: string, now: number) {
    return this.db.transaction(async (tx) => {
      const challenge = await this.lockAndVerifyChallenge(tx, actor, proof, secret, now, false);
      return this.challengeProjection(challenge);
    });
  }

  async confirmCustodyChallenge(actor: ParticipantActor | OperatorScope, input: CustodyConfirmationInput, secret: string, now: number) {
    let invalidation: EpochInvalidation = {};
    const projection = await afterLogisticsCommit(this.redis, () => this.db.transaction(async (tx) => {
      const prior = await one(tx, sql`SELECT * FROM custody_events WHERE id = ${input.eventId}`);
      if (prior) {
        const actorId = actor.kind === "operator" ? actor.participantId : actor.id;
        if (text(prior.actor_id) !== actorId) {
          throw new LogisticsError(409, "idempotency-conflict", "Custody idempotency key belongs to another actor");
        }
        return this.custodyEventProjection(prior, true);
      }
      const challenge = await this.lockAndVerifyChallenge(tx, actor, input.proof, secret, now, input.connectivity === "online");
      const decoded = this.decodeChallenge(challenge);
      const subjects = decoded.subjects;
      invalidation = await this.custodyDisplayInvalidation(
        tx,
        challenge.trip_id === null ? null : text(challenge.trip_id),
        subjects,
      );
      const issuedAt = millis(challenge.issued_at);
      const expiresAt = millis(challenge.expires_at);
      if (input.photos.some((photo) => photo.capturedAt < issuedAt || photo.capturedAt > now || now - photo.capturedAt > expiresAt - issuedAt)) {
        throw new LogisticsError(409, "stale-photo", "Custody requires a fresh photo captured after challenge issue and within its validity window");
      }
      const photoRefs = input.photos.map((photo) => photo.ref);
      if (new Set(photoRefs).size !== photoRefs.length) {
        throw new LogisticsError(409, "photo-reused", "Each Custody Event requires distinct fresh photo references");
      }
      if (actor.kind === "operator" && !(await linkedCaptureEvidenceMatches(tx, input.photos, {
        subjectKind: "custody-challenge", subjectId: text(challenge.id), pointId: decoded.pointId ?? actor.pointId, participantId: actor.participantId,
      }))) {
        throw new LogisticsError(409, "linked-camera-required", "Muster custody evidence must come from this challenge's linked mobile capture session");
      }
      const reusedPhoto = await one(tx, sql`
        SELECT id FROM custody_events
        WHERE photo_refs && ${textArray(photoRefs)}::text[] AND challenge_id <> ${text(challenge.id)}
        LIMIT 1
      `);
      if (reusedPhoto) throw new LogisticsError(409, "photo-reused", "A custody photo reference cannot be reused across transfers");
      if (input.connectivity === "online") {
        const consumed = await rows(tx, sql`
          UPDATE custody_challenges SET consumed_at = ${date(now)}
          WHERE id = ${text(challenge.id)} AND consumed_at IS NULL AND expires_at > ${date(now)}
          RETURNING consumed_at
        `);
        if (consumed.length === 0) throw new LogisticsError(409, "challenge-consumed", "One-time custody code was consumed or expired");
      }
      const state = input.connectivity === "online" ? "confirmed" : "pending";
      await tx.execute(sql`
        INSERT INTO custody_events (
          id, trip_id, challenge_id, actor_id, action, photo_refs, connectivity,
          confirmation_state, occurred_at, recorded_at
        ) VALUES (
          ${input.eventId}, ${challenge.trip_id}, ${challenge.id},
          ${actor.kind === "operator" ? actor.participantId : actor.id}, ${decoded.action},
          ${textArray(photoRefs)}::text[], ${input.connectivity}, ${state}, ${date(input.occurredAt)}, ${date(now)}
        )
      `);
      for (const [subjectType, ids] of [["product", subjects.productIds], ["cart", subjects.cartIds], ["pallet", subjects.palletIds]] as const) {
        for (const subjectId of new Set(ids ?? [])) {
          await tx.execute(sql`
            INSERT INTO custody_event_subjects (event_id, subject_type, subject_id)
            VALUES (${input.eventId}, ${subjectType}, ${subjectId})
            ON CONFLICT DO NOTHING
          `);
        }
      }
      await appendOutbox(tx, {
        id: input.outboxId,
        aggregateType: "custody-event",
        aggregateId: input.eventId,
        eventType: state === "confirmed" ? "logistics.custody.confirmed" : "logistics.custody.pending",
        dedupeKey: `logistics.custody.${state}:${input.eventId}`,
        payload: {
          eventId: input.eventId,
          challengeId: text(challenge.id),
          action: decoded.action,
          subjects,
          actorId: actor.kind === "operator" ? actor.participantId : actor.id,
          photoRefs: input.photos.map((photo) => photo.ref),
          state,
          occurredAt: input.occurredAt,
        },
        now,
      });
      if (state === "confirmed" && challenge.trip_id) {
        await this.applyConfirmedTripCustody(tx, {
          tripId: text(challenge.trip_id),
          action: decoded.action,
          ...(decoded.pointId ? { pointId: decoded.pointId } : {}),
          subjects,
          actorId: actor.kind === "operator" ? actor.participantId : actor.id,
          eventId: input.eventId,
          challengeId: text(challenge.id),
          photoRefs,
          occurredAt: input.occurredAt,
          now,
        });
        await this.recordSecondMileWorksheet(tx, {
          tripId: text(challenge.trip_id),
          actorId: actor.kind === "operator" ? actor.participantId : actor.id,
          photoRefs,
          now,
        });
      }
      if (state === "confirmed" && decoded.action === "sortation-receipt" && decoded.pointId) {
        await planSecondMileLoadsAtPoint(tx, decoded.pointId, now, this.presence);
      }
      const stored = requireRow(await one(tx, sql`SELECT * FROM custody_events WHERE id = ${input.eventId}`), "Custody Event was not stored");
      return this.custodyEventProjection(stored, false);
    }), () => invalidation);
    const completed = await one(this.db, sql`
      SELECT assignment.id AS assignment_id, trip.id AS trip_id
      FROM custody_events event
      JOIN fulfillment_trips trip ON trip.id = event.trip_id AND trip.status = 'completed'
      JOIN dispatch_assignments assignment ON assignment.trip_id = trip.id
      WHERE event.id = ${input.eventId}
    `);
    if (completed) {
      const assignmentId = text(completed.assignment_id);
      try {
        await settleCompletedRunnerAssignment(new DrizzleFulfillmentPayoutStore(this.db), assignmentId);
      } catch (error) {
        await this.db.execute(sql`
          INSERT INTO fulfillment_outbox (id, aggregate_type, aggregate_id, event_type, dedupe_key, payload, status, available_at, created_at)
          VALUES (
            ${`outbox:payment-triage:${assignmentId}`}, 'fulfillment-trip', ${text(completed.trip_id)},
            'fulfillment.payment.triage', ${`fulfillment.payment.triage:${assignmentId}`},
            ${JSON.stringify({ assignmentId, reason: error instanceof Error ? error.message : String(error) })}::jsonb,
            'pending', ${date(now)}, ${date(now)}
          ) ON CONFLICT (dedupe_key) DO NOTHING
        `);
      }
    }
    return projection;
  }

  private async custodyDisplayInvalidation(tx: Transaction, tripId: string | null, subjects: CustodySubjectsInput): Promise<EpochInvalidation> {
    const cartIds = subjects.cartIds ?? [];
    const productIds = subjects.productIds ?? [];
    const palletIds = subjects.palletIds ?? [];
    const [runners, tripGroups, subjectGroups] = await Promise.all([
      tripId ? rows(tx, sql`SELECT runner_id FROM dispatch_offers WHERE trip_id = ${tripId}`) : [],
      tripId ? rows(tx, sql`
        SELECT pg.delivery_group_id FROM fulfillment_trips t
        JOIN fulfillment_plan_groups pg ON pg.plan_id = t.plan_id WHERE t.id = ${tripId}
      `) : [],
      rows(tx, sql`
        SELECT DISTINCT c.delivery_group_id FROM fulfillment_carts c
        WHERE c.cart_id = ANY(${textArray(cartIds)}::text[])
          OR c.cart_id IN (
            SELECT p.cart_id FROM fulfillment_product_packaging p WHERE p.product_id = ANY(${textArray(productIds)}::text[])
          )
          OR c.cart_id IN (
            SELECT lc.cart_id FROM second_mile_loads l JOIN second_mile_load_carts lc ON lc.load_id = l.id
            WHERE l.pallet_id = ANY(${textArray(palletIds)}::text[])
          )
      `),
    ]);
    return {
      runnerIds: runners.map((row) => text(row.runner_id)),
      groupIds: [...new Set([...tripGroups, ...subjectGroups].map((row) => text(row.delivery_group_id)))],
    };
  }

  private async recordSecondMileWorksheet(tx: Transaction, input: {
    tripId: string;
    actorId: string;
    photoRefs: string[];
    now: number;
  }): Promise<void> {
    const completed = await one(tx, sql`
      SELECT t.id, t.started_at, t.completed_at, t.proposed_distance_meters, t.actual_distance_meters,
        t.fixed_runner_payable_kobo, t.payable_snapshot, a.runner_id, a.contract_id, a.runner_payable_kobo,
        offer.id AS offer_id, offer.route_snapshot
      FROM fulfillment_trips t
      JOIN dispatch_assignments a ON a.trip_id = t.id
      JOIN dispatch_offers offer ON offer.id = a.offer_id
      WHERE t.id = ${input.tripId} AND t.leg = 'second-mile' AND t.status = 'completed'
      LIMIT 1
    `);
    if (!completed) return;
    const totals = requireRow(await one(tx, sql`
      SELECT COUNT(*)::int AS load_count, SUM(actual_weight_kg)::float8 AS actual_weight_kg,
        SUM(actual_volume_cm3)::float8 AS actual_volume_cm3
      FROM second_mile_loads
      WHERE id IN (
        SELECT load_id FROM fulfillment_trip_pallets WHERE trip_id = ${input.tripId}
        UNION
        SELECT second_mile_load_id FROM fulfillment_trips WHERE id = ${input.tripId}
      )
    `), "Completed Second-Mile Pallets were not stored");
    const contractRow = requireRow(await one(tx, sql`SELECT * FROM runner_contracts WHERE id = ${text(completed.contract_id)}`), "Accepted Runner Contract was not stored");
    const assignedContract = this.runnerContractProjection(contractRow, input.now);
    if (assignedContract.leg !== "second-mile") throw new LogisticsError(503, "contract-invalid", "Second-Mile Worksheet requires its accepted Second-Mile Contract");
    const acceptedRunnerPayableKobo = numeric(completed.runner_payable_kobo);
    if (completed.fixed_runner_payable_kobo !== null && numeric(completed.fixed_runner_payable_kobo) !== acceptedRunnerPayableKobo) {
      throw new LogisticsError(503, "accepted-payable-mismatch", "Trip and assignment accepted payables disagree");
    }
    const routeSnapshot = parseJson(completed.route_snapshot as Record<string, unknown>);
    const earningSnapshot = parseJson(routeSnapshot.earningSnapshot as Record<string, unknown>);
    if (numeric(earningSnapshot.runnerPayableKobo) !== acceptedRunnerPayableKobo) {
      throw new LogisticsError(503, "accepted-payable-mismatch", "Offer and assignment accepted payables disagree");
    }
    const actualDistanceKm = completed.actual_distance_meters === null ? null : numeric(completed.actual_distance_meters) / 1_000;
    const worksheet = actualSecondMileWorksheet({
      acceptedRunnerPayableKobo,
      verifiedWeightKg: numeric(totals.actual_weight_kg),
      actualDistanceKm,
      assignedContract,
    });
    const discrepancies = await rows(tx, sql`
      SELECT discrepancy.id FROM packaging_discrepancies discrepancy
      WHERE discrepancy.status = 'open' AND discrepancy.cart_id IN (
        SELECT membership.cart_id FROM fulfillment_trip_pallets trip_pallet
        JOIN second_mile_load_carts membership ON membership.load_id = trip_pallet.load_id
        WHERE trip_pallet.trip_id = ${input.tripId}
        UNION
        SELECT membership.cart_id FROM second_mile_load_carts membership
        WHERE membership.load_id = (SELECT second_mile_load_id FROM fulfillment_trips WHERE id = ${input.tripId})
      )
      ORDER BY discrepancy.id
    `);
    const calculationSnapshot = {
      formula: "accepted fixed whole-trip Runner payable; actuals are reconciliation facts",
      acceptedOfferId: text(completed.offer_id),
      acceptedRunnerPayableKobo,
      acceptedPayableSnapshot: parseJson(completed.payable_snapshot as Record<string, unknown>),
      acceptedOfferSnapshot: routeSnapshot,
      estimatedDistanceMeters: numeric(completed.proposed_distance_meters),
      actualDistanceMeters: completed.actual_distance_meters === null ? null : numeric(completed.actual_distance_meters),
      actualVolumeCm3: numeric(totals.actual_volume_cm3),
      palletCount: numeric(totals.load_count),
      openDiscrepancyIds: discrepancies.map((row) => text(row.id)),
      evidenceRefs: input.photoRefs,
    };
    const worksheetId = `second-mile-worksheet:${input.tripId}`;
    await tx.execute(sql`
      INSERT INTO manual_payout_worksheets (
        id, worksheet_type, trip_id, runner_id, contract_id, actual_weight_kg, actual_distance_km,
        normalized_rate, period_start, period_end, calculation_snapshot, calculated_amount_kobo,
        proposed_amount_kobo, status, created_by, created_at
      ) VALUES (
        ${worksheetId}, 'second-mile', ${input.tripId}, ${worksheet.runnerId}, ${worksheet.contractId},
        ${worksheet.verifiedWeightKg}, ${worksheet.actualDistanceKm},
        ${JSON.stringify({ numerator: worksheet.normalizedRate.numerator.toString(), denominator: worksheet.normalizedRate.denominator.toString() })}::jsonb,
        ${date(millis(completed.started_at))}, ${date(millis(completed.completed_at))}, ${JSON.stringify(calculationSnapshot)}::jsonb,
        ${worksheet.amountKobo}, ${worksheet.amountKobo}, ${discrepancies.length > 0 ? "pending" : "approved"},
        ${input.actorId}, ${date(input.now)}
      ) ON CONFLICT (id) DO NOTHING
    `);
    const stored = requireRow(await one(tx, sql`SELECT * FROM manual_payout_worksheets WHERE id = ${worksheetId}`), "Second-Mile Worksheet was not stored");
    const storedSnapshot = parseJson(stored.calculation_snapshot as Record<string, unknown>);
    if (text(stored.trip_id) !== input.tripId || text(stored.runner_id) !== worksheet.runnerId ||
        numeric(stored.calculated_amount_kobo) !== acceptedRunnerPayableKobo ||
        numeric(stored.actual_weight_kg) !== worksheet.verifiedWeightKg ||
        text(storedSnapshot.acceptedOfferId) !== text(completed.offer_id)) {
      throw new LogisticsError(409, "worksheet-write-once", "A completed Trip cannot replace its accepted Worksheet");
    }
  }

  private async applyConfirmedTripCustody(tx: Transaction, input: {
    tripId: string;
    action: CustodyChallengeWrite["action"];
    pointId?: string;
    subjects: CustodySubjectsInput;
    actorId: string;
    eventId: string;
    challengeId: string;
    photoRefs: string[];
    occurredAt: number;
    now: number;
  }): Promise<void> {
    const trip = requireRow(await one(tx, sql`SELECT * FROM fulfillment_trips WHERE id = ${input.tripId} FOR UPDATE`), "Custody Trip not found");
    const evidence = {
      eventId: input.eventId,
      challengeId: input.challengeId,
      actorId: input.actorId,
      photoRefs: input.photoRefs,
      occurredAt: input.occurredAt,
      confirmedAt: input.now,
    };
    if (input.action === "pickup" || input.action === "load") {
      if (input.action === "load" && trip.status === "in-progress") {
        if (!input.pointId) throw new LogisticsError(409, "custody-stop-mismatch", "Mid-trip loading requires its Point");
        const stop = requireRow(await one(tx, sql`
          SELECT * FROM fulfillment_trip_stops
          WHERE trip_id = ${input.tripId} AND point_id = ${input.pointId} AND kind = 'sortation' AND sequence > 1
            AND completed_at IS NULL FOR UPDATE
        `), "Mid-trip load must match one incomplete Sortation stop");
        const manifest = parseJson(stop.manifest as { loadPalletIds?: string[]; unloadPalletIds?: string[] } | null);
        const loadPalletIds = manifest?.loadPalletIds ?? [];
        const subjectIds = new Set(input.subjects.palletIds ?? []);
        if (loadPalletIds.length === 0 || subjectIds.size !== loadPalletIds.length || loadPalletIds.some((id) => !subjectIds.has(id))) {
          throw new LogisticsError(409, "custody-subject-mismatch", "Mid-trip loading must name exactly the stop's load Pallets");
        }
        const loads = await rows(tx, sql`
          SELECT id, pallet_id FROM second_mile_loads WHERE pallet_id = ANY(${textArray(loadPalletIds)}::text[]) FOR UPDATE
        `);
        if (loads.length !== loadPalletIds.length) throw new LogisticsError(409, "custody-subject-mismatch", "Load Pallets are unavailable");
        await tx.execute(sql`
          UPDATE second_mile_loads SET status = 'in-transit'
          WHERE pallet_id = ANY(${textArray(loadPalletIds)}::text[]) AND status = 'sealed'
        `);
        await appendOutbox(tx, {
          id: `outbox:stop-loaded:${text(stop.id)}:${input.eventId}`,
          aggregateType: "fulfillment-trip",
          aggregateId: input.tripId,
          eventType: "logistics.trip-stop.loaded",
          dedupeKey: `logistics.trip-stop.loaded:${text(stop.id)}:${input.eventId}`,
          payload: { tripId: input.tripId, stopId: text(stop.id), pointId: input.pointId, palletIds: loadPalletIds, evidence },
          now: input.now,
        });
        const receipt = manifest?.unloadPalletIds?.length ? await one(tx, sql`
          SELECT event.id FROM custody_events event
          JOIN custody_challenges challenge ON challenge.id = event.challenge_id
          WHERE event.trip_id = ${input.tripId} AND event.action = 'sortation-receipt' AND event.confirmation_state = 'confirmed'
            AND challenge.subjects->>'pointId' = ${input.pointId}
          LIMIT 1
        `) : { id: "not-required" };
        if (receipt) {
          await tx.execute(sql`UPDATE fulfillment_trip_stops SET completed_at = ${date(input.occurredAt)} WHERE id = ${text(stop.id)} AND completed_at IS NULL`);
        }
        const incomplete = await one(tx, sql`SELECT COUNT(*)::int AS count FROM fulfillment_trip_stops WHERE trip_id = ${input.tripId} AND completed_at IS NULL`);
        if (numeric(incomplete?.count) === 0) {
          await tx.execute(sql`UPDATE fulfillment_trips SET status = 'completed', completed_at = ${date(input.occurredAt)} WHERE id = ${input.tripId} AND status = 'in-progress'`);
        }
        return;
      }
      if (trip.status !== "assigned" || trip.started_at !== null) {
        throw new LogisticsError(409, "manifest-already-locked", "A Trip manifest can be locked only once before pickup");
      }
      const assignment = await one(tx, sql`SELECT runner_id FROM dispatch_assignments WHERE trip_id = ${input.tripId}`);
      if (!assignment) throw new LogisticsError(409, "trip-not-assigned", "Manifest lock requires an assigned Runner");
      const origin = requireRow(await one(tx, sql`
        SELECT * FROM fulfillment_trip_stops WHERE trip_id = ${input.tripId} AND sequence = 1 FOR UPDATE
      `), "Trip origin stop not found");
      const expectedKind = trip.leg === "first-mile" ? "pickup" : trip.leg === "last-mile" ? "consolidation" : "sortation";
      if (origin.kind !== expectedKind || (input.pointId && input.pointId !== text(origin.point_id))) {
        throw new LogisticsError(409, "custody-stop-mismatch", "Pickup or load must occur at the Trip origin Point");
      }
      const locked = await rows(tx, sql`
        UPDATE fulfillment_trips SET status = 'in-progress', started_at = ${date(input.now)}
        WHERE id = ${input.tripId} AND status = 'assigned' AND started_at IS NULL RETURNING id
      `);
      if (locked.length === 0) throw new LogisticsError(409, "manifest-already-locked", "Trip manifest was locked concurrently");
      await tx.execute(sql`
        UPDATE fulfillment_trip_stops SET completed_at = ${date(input.now)} WHERE id = ${text(origin.id)} AND completed_at IS NULL
      `);
      const [stops, manifestGroups, manifestCarts, manifestPallets] = await Promise.all([
        rows(tx, sql`SELECT id, delivery_group_id FROM fulfillment_trip_stops WHERE trip_id = ${input.tripId} ORDER BY sequence`),
        rows(tx, sql`SELECT delivery_group_id FROM fulfillment_plan_groups WHERE plan_id = ${text(trip.plan_id)} ORDER BY sequence`),
        rows(tx, sql`
          SELECT c.cart_id FROM fulfillment_carts c JOIN fulfillment_plan_groups pg ON pg.delivery_group_id = c.delivery_group_id
          WHERE pg.plan_id = ${text(trip.plan_id)} ORDER BY c.cart_id
        `),
        rows(tx, sql`SELECT pallet_id FROM second_mile_loads WHERE id = ${trip.second_mile_load_id}`),
      ]);
      await appendOutbox(tx, {
        id: `outbox:manifest-locked:${input.tripId}`,
        aggregateType: "fulfillment-trip",
        aggregateId: input.tripId,
        eventType: "logistics.trip.manifest-locked",
        dedupeKey: `logistics.trip.manifest-locked:${input.tripId}`,
        payload: {
          tripId: input.tripId,
          runnerId: text(assignment.runner_id),
          lockedBy: input.actorId,
          lockedAt: input.now,
          routeId: text(trip.route_id),
          routeVersion: numeric(trip.route_version),
          manifest: {
            stopIds: stops.map((stop) => text(stop.id)),
            deliveryGroupIds: manifestGroups.map((group) => text(group.delivery_group_id)),
            cartIds: manifestCarts.map((cart) => text(cart.cart_id)),
            palletIds: manifestPallets.map((pallet) => text(pallet.pallet_id)),
          },
          originStopId: text(origin.id),
          evidence,
        },
        now: input.now,
      });
      return;
    }
    if (input.action === "sortation-receipt" && trip.leg === "first-mile") {
      if (trip.status !== "in-progress" || trip.started_at === null) {
        throw new LogisticsError(409, "trip-not-in-progress", "Sortation receipt requires an in-progress First-Mile Trip");
      }
      if (!input.pointId) throw new LogisticsError(409, "custody-stop-mismatch", "Sortation receipt requires its destination Point");
      const destinationStop = requireRow(await one(tx, sql`
        SELECT * FROM fulfillment_trip_stops
        WHERE trip_id = ${input.tripId} AND kind = 'sortation' AND point_id = ${input.pointId}
        ORDER BY sequence DESC LIMIT 1 FOR UPDATE
      `), "First-Mile Sortation destination stop not found");
      if (destinationStop.completed_at !== null) throw new LogisticsError(409, "stop-already-completed", "Sortation destination stop is already complete");
      await tx.execute(sql`UPDATE fulfillment_trip_stops SET completed_at = ${date(input.occurredAt)} WHERE id = ${destinationStop.id} AND completed_at IS NULL`);
      await appendOutbox(tx, {
        id: `outbox:trip-stop-completed:${text(destinationStop.id)}:${input.eventId}`,
        aggregateType: "fulfillment-trip",
        aggregateId: input.tripId,
        eventType: "logistics.trip-stop.completed",
        dedupeKey: `logistics.trip-stop.completed:${text(destinationStop.id)}`,
        payload: { tripId: input.tripId, stopId: text(destinationStop.id), pointId: input.pointId, evidence },
        now: input.now,
      });
      const incomplete = await one(tx, sql`SELECT COUNT(*)::int AS count FROM fulfillment_trip_stops WHERE trip_id = ${input.tripId} AND completed_at IS NULL`);
      if (numeric(incomplete?.count) === 0) {
        await tx.execute(sql`UPDATE fulfillment_trips SET status = 'completed', completed_at = ${date(input.occurredAt)} WHERE id = ${input.tripId} AND status = 'in-progress'`);
        await appendOutbox(tx, {
          id: `outbox:trip-completed:${input.tripId}`,
          aggregateType: "fulfillment-trip",
          aggregateId: input.tripId,
          eventType: "logistics.trip.completed",
          dedupeKey: `logistics.trip.completed:${input.tripId}`,
          payload: { tripId: input.tripId, completedAt: input.occurredAt, finalStopId: text(destinationStop.id), evidence },
          now: input.now,
        });
      }
      return;
    }
    if (input.action === "sortation-receipt") {
      if (trip.leg !== "second-mile" || trip.status !== "in-progress" || trip.started_at === null) {
        throw new LogisticsError(409, "trip-not-in-progress", "Sortation transfer receipt requires an in-progress Second-Mile Trip with a locked manifest");
      }
      if (!input.pointId) throw new LogisticsError(409, "custody-stop-mismatch", "Sortation transfer receipt requires its destination Point");
      const destinationStop = requireRow(await one(tx, sql`
        SELECT * FROM fulfillment_trip_stops
        WHERE trip_id = ${input.tripId} AND kind = 'sortation' AND point_id = ${input.pointId} AND sequence > 1
          AND completed_at IS NULL FOR UPDATE
      `), "Sortation transfer receipt must match one incomplete destination stop");
      const manifest = parseJson(destinationStop.manifest as { loadPalletIds?: string[]; unloadPalletIds?: string[] } | null);
      const unloadPalletIds = manifest?.unloadPalletIds ?? [];
      const subjectIds = new Set(input.subjects.palletIds ?? []);
      if (unloadPalletIds.length === 0 || subjectIds.size !== unloadPalletIds.length || unloadPalletIds.some((id) => !subjectIds.has(id))) {
        throw new LogisticsError(409, "custody-subject-mismatch", "Sortation receipt must name exactly the stop's unload Pallets");
      }
      const loads = await rows(tx, sql`
        SELECT id, pallet_id FROM second_mile_loads WHERE pallet_id = ANY(${textArray(unloadPalletIds)}::text[]) FOR UPDATE
      `);
      if (loads.length !== unloadPalletIds.length) throw new LogisticsError(409, "custody-subject-mismatch", "Unload Pallets are unavailable");
      await tx.execute(sql`
        UPDATE second_mile_loads SET status = 'received', received_at = ${date(input.occurredAt)}
        WHERE pallet_id = ANY(${textArray(unloadPalletIds)}::text[]) AND status IN ('sealed', 'in-transit')
      `);
      await appendOutbox(tx, {
        id: `outbox:second-mile-loads-received:${text(destinationStop.id)}:${input.eventId}`,
        aggregateType: "fulfillment-trip",
        aggregateId: input.tripId,
        eventType: "logistics.second-mile-loads.received",
        dedupeKey: `logistics.second-mile-loads.received:${text(destinationStop.id)}:${input.eventId}`,
        payload: { tripId: input.tripId, stopId: text(destinationStop.id), pointId: input.pointId, palletIds: unloadPalletIds, receivedAt: input.occurredAt, evidence },
        now: input.now,
      });
      if (!manifest?.loadPalletIds?.length) {
        await tx.execute(sql`UPDATE fulfillment_trip_stops SET completed_at = ${date(input.occurredAt)} WHERE id = ${text(destinationStop.id)} AND completed_at IS NULL`);
      }
      const incomplete = await one(tx, sql`SELECT COUNT(*)::int AS count FROM fulfillment_trip_stops WHERE trip_id = ${input.tripId} AND completed_at IS NULL`);
      if (numeric(incomplete?.count) === 0) {
        await tx.execute(sql`UPDATE fulfillment_trips SET status = 'completed', completed_at = ${date(input.occurredAt)} WHERE id = ${input.tripId} AND status = 'in-progress'`);
        await appendOutbox(tx, {
          id: `outbox:trip-completed:${input.tripId}`,
          aggregateType: "fulfillment-trip",
          aggregateId: input.tripId,
          eventType: "logistics.trip.completed",
          dedupeKey: `logistics.trip.completed:${input.tripId}`,
          payload: { tripId: input.tripId, completedAt: input.occurredAt, finalStopId: text(destinationStop.id), evidence },
          now: input.now,
        });
      }
      return;
    }
    if (input.action === "consolidation-receipt") {
      if (trip.leg !== "second-mile" || trip.status !== "in-progress" || trip.started_at === null) {
        throw new LogisticsError(409, "trip-not-in-progress", "Consolidation receipt requires an in-progress Second-Mile Trip with a locked manifest");
      }
      const rawSubjects = [
        ...(input.subjects.productIds ?? []),
        ...(input.subjects.cartIds ?? []),
        ...(input.subjects.palletIds ?? []),
      ];
      if (new Set(rawSubjects).size !== rawSubjects.length) {
        throw new LogisticsError(409, "custody-subject-mismatch", "Consolidation receipt subjects must be unique");
      }
      const destinationStops = await rows(tx, sql`
        SELECT * FROM fulfillment_trip_stops
        WHERE trip_id = ${input.tripId} AND kind = 'consolidation' AND point_id = ${input.pointId}
        FOR UPDATE
      `);
      if (destinationStops.length !== 1) {
        throw new LogisticsError(409, "custody-stop-mismatch", "Consolidation receipt subjects must match exactly one destination stop");
      }
      const destinationStop = destinationStops[0]!;
      if (destinationStop.completed_at !== null) {
        throw new LogisticsError(409, "stop-already-completed", "Consolidation destination stop is already complete");
      }
      const manifest = parseJson(destinationStop.manifest as { unloadPalletIds?: string[] } | null);
      const manifestPalletIds = manifest?.unloadPalletIds ?? [];
      if (manifestPalletIds.length > 0) {
        const subjectIds = new Set(input.subjects.palletIds ?? []);
        if (subjectIds.size !== manifestPalletIds.length || manifestPalletIds.some((id) => !subjectIds.has(id))) {
          throw new LogisticsError(409, "custody-subject-mismatch", "Consolidation receipt must name exactly the stop's unload Pallets");
        }
        const manifestLoads = await rows(tx, sql`
          SELECT * FROM second_mile_loads WHERE pallet_id = ANY(${textArray(manifestPalletIds)}::text[]) FOR UPDATE
        `);
        if (manifestLoads.length !== manifestPalletIds.length || manifestLoads.some((load) =>
          text(load.consolidation_point_id) !== input.pointId || !["sealed", "in-transit"].includes(text(load.status))
        )) throw new LogisticsError(409, "load-not-ready", "Every manifest Pallet must be sealed and bound for this Consolidation Point");
        await tx.execute(sql`
          UPDATE second_mile_loads SET status = 'received', received_at = ${date(input.occurredAt)}
          WHERE pallet_id = ANY(${textArray(manifestPalletIds)}::text[])
        `);
        const manifestMembers = await rows(tx, sql`
          SELECT DISTINCT c.cart_id FROM second_mile_loads load
          JOIN second_mile_load_carts membership ON membership.load_id = load.id
          JOIN fulfillment_carts c ON c.cart_id = membership.cart_id
          WHERE load.pallet_id = ANY(${textArray(manifestPalletIds)}::text[])
        `);
        const manifestCartIds = manifestMembers.map((cart) => text(cart.cart_id));
        await tx.execute(sql`
          UPDATE fulfillment_carts SET preparation_status = 'ready-for-collection', ready_at = ${date(input.occurredAt)}, updated_at = ${date(input.now)}
          WHERE cart_id = ANY(${textArray(manifestCartIds)}::text[]) AND payment_status = 'paid'
        `);
        await tx.execute(sql`UPDATE fulfillment_trip_stops SET completed_at = ${date(input.occurredAt)} WHERE id = ${text(destinationStop.id)} AND completed_at IS NULL`);
        for (const load of manifestLoads) {
          await appendOutbox(tx, {
            id: `outbox:second-mile-load-received:${text(load.id)}`,
            aggregateType: "second-mile-load",
            aggregateId: text(load.id),
            eventType: "logistics.second-mile-load.received",
            dedupeKey: `logistics.second-mile-load.received:${text(load.id)}`,
            payload: { loadId: text(load.id), palletId: text(load.pallet_id), tripId: input.tripId, pointId: input.pointId, receivedAt: input.occurredAt, evidence },
            now: input.now,
          });
        }
        const incomplete = await one(tx, sql`SELECT COUNT(*)::int AS count FROM fulfillment_trip_stops WHERE trip_id = ${input.tripId} AND completed_at IS NULL`);
        if (numeric(incomplete?.count) === 0) {
          await tx.execute(sql`UPDATE fulfillment_trips SET status = 'completed', completed_at = ${date(input.occurredAt)} WHERE id = ${input.tripId} AND status = 'in-progress'`);
          await appendOutbox(tx, {
            id: `outbox:trip-completed:${input.tripId}`,
            aggregateType: "fulfillment-trip",
            aggregateId: input.tripId,
            eventType: "logistics.trip.completed",
            dedupeKey: `logistics.trip.completed:${input.tripId}`,
            payload: { tripId: input.tripId, completedAt: input.occurredAt, finalStopId: text(destinationStop.id), evidence },
            now: input.now,
          });
        }
        return;
      }
      const load = requireRow(await one(tx, sql`
        SELECT * FROM second_mile_loads WHERE id = ${trip.second_mile_load_id} FOR UPDATE
      `), "Second-Mile load not found for consolidation receipt");
      if (load.status !== "sealed") {
        throw new LogisticsError(409, "load-not-sealed", "Consolidation receipt requires a sealed Second-Mile load");
      }
      if (!input.pointId || input.pointId !== text(load.consolidation_point_id)) {
        throw new LogisticsError(409, "custody-stop-mismatch", "Consolidation receipt must occur at the load's destination Point");
      }
      const members = await rows(tx, sql`
        SELECT c.* FROM second_mile_load_carts lc
        JOIN fulfillment_carts c ON c.cart_id = lc.cart_id
        WHERE lc.load_id = ${text(load.id)}
        ORDER BY lc.sequence, c.cart_id
        FOR UPDATE OF c
      `);
      if (members.length === 0) throw new LogisticsError(409, "load-empty", "Consolidation receipt requires whole-Cart load membership");
      const memberCartIds = new Set(members.map((cart) => text(cart.cart_id)));
      const palletIds = input.subjects.palletIds ?? [];
      if (palletIds.length > 0 && (palletIds.length !== 1 || palletIds[0] !== load.pallet_id)) {
        throw new LogisticsError(409, "custody-subject-mismatch", "Pallet subjects must identify this Trip's Second-Mile load");
      }
      const subjectCartIds = new Set(input.subjects.cartIds ?? []);
      if (subjectCartIds.size > 0) {
        const matchedCarts = await rows(tx, sql`
          SELECT cart_id FROM second_mile_load_carts
          WHERE load_id = ${text(load.id)} AND cart_id = ANY(${textArray([...subjectCartIds])}::text[])
        `);
        if (matchedCarts.length !== subjectCartIds.size) {
          throw new LogisticsError(409, "custody-subject-mismatch", "Every Cart subject must belong to this Second-Mile load");
        }
      }
      const productIds = [...new Set(input.subjects.productIds ?? [])];
      if (productIds.length > 0) {
        const products = await rows(tx, sql`
          SELECT packaging.product_id, packaging.cart_id
          FROM fulfillment_product_packaging packaging
          JOIN second_mile_load_carts membership ON membership.cart_id = packaging.cart_id
          WHERE membership.load_id = ${text(load.id)} AND packaging.product_id = ANY(${textArray(productIds)}::text[])
        `);
        if (products.length !== productIds.length) {
          throw new LogisticsError(409, "custody-subject-mismatch", "Every Product subject must belong to this Second-Mile load");
        }
        for (const product of products) subjectCartIds.add(text(product.cart_id));
      }
      if ((input.subjects.cartIds?.length || productIds.length > 0) &&
          (subjectCartIds.size !== memberCartIds.size || [...memberCartIds].some((cartId) => !subjectCartIds.has(cartId)))) {
        throw new LogisticsError(409, "partial-load-receipt", "Consolidation receipt must name every member Cart, or use the whole Pallet subject");
      }
      if (members.some((cart) => cart.payment_status !== "paid")) {
        throw new LogisticsError(409, "cart-not-paid", "Consolidation readiness requires every member Cart to remain paid");
      }
      await tx.execute(sql`
        UPDATE second_mile_loads SET status = 'received', received_at = ${date(input.occurredAt)}
        WHERE id = ${text(load.id)} AND status = 'sealed'
      `);
      const readyCarts = await rows(tx, sql`
        UPDATE fulfillment_carts SET
          preparation_status = 'ready-for-collection', ready_at = ${date(input.occurredAt)}, updated_at = ${date(input.now)}
        WHERE cart_id = ANY(${textArray([...memberCartIds])}::text[]) AND payment_status = 'paid'
        RETURNING cart_id
      `);
      if (readyCarts.length !== memberCartIds.size) {
        throw new LogisticsError(409, "cart-readiness-changed", "Every member Cart must become ready atomically");
      }
      await tx.execute(sql`
        UPDATE fulfillment_trip_stops SET completed_at = ${date(input.occurredAt)}
        WHERE id = ${text(destinationStop.id)} AND completed_at IS NULL
      `);
      await appendOutbox(tx, {
        id: `outbox:second-mile-load-received:${text(load.id)}`,
        aggregateType: "second-mile-load",
        aggregateId: text(load.id),
        eventType: "logistics.second-mile-load.received",
        dedupeKey: `logistics.second-mile-load.received:${text(load.id)}`,
        payload: {
          loadId: text(load.id),
          palletId: text(load.pallet_id),
          tripId: input.tripId,
          pointId: input.pointId,
          cartIds: [...memberCartIds],
          receivedAt: input.occurredAt,
          evidence,
        },
        now: input.now,
      });
      for (const cartId of [...memberCartIds].sort()) {
        await appendOutbox(tx, {
          id: `outbox:cart-ready-for-collection:${cartId}`,
          aggregateType: "fulfillment-cart",
          aggregateId: cartId,
          eventType: "logistics.cart.ready-for-collection",
          dedupeKey: `logistics.cart.ready-for-collection:${cartId}`,
          payload: { cartId, loadId: text(load.id), tripId: input.tripId, readyAt: input.occurredAt, evidence },
          now: input.now,
        });
      }
      await appendOutbox(tx, {
        id: `outbox:trip-stop-completed:${text(destinationStop.id)}:${input.eventId}`,
        aggregateType: "fulfillment-trip",
        aggregateId: input.tripId,
        eventType: "logistics.trip-stop.completed",
        dedupeKey: `logistics.trip-stop.completed:${text(destinationStop.id)}`,
        payload: { tripId: input.tripId, stopId: text(destinationStop.id), pointId: input.pointId, evidence },
        now: input.now,
      });
      const incomplete = await one(tx, sql`
        SELECT COUNT(*)::int AS count FROM fulfillment_trip_stops WHERE trip_id = ${input.tripId} AND completed_at IS NULL
      `);
      if (numeric(incomplete?.count) === 0) {
        await tx.execute(sql`
          UPDATE fulfillment_trips SET status = 'completed', completed_at = ${date(input.occurredAt)}
          WHERE id = ${input.tripId} AND status = 'in-progress'
        `);
        await appendOutbox(tx, {
          id: `outbox:trip-completed:${input.tripId}`,
          aggregateType: "fulfillment-trip",
          aggregateId: input.tripId,
          eventType: "logistics.trip.completed",
          dedupeKey: `logistics.trip.completed:${input.tripId}`,
          payload: { tripId: input.tripId, completedAt: input.occurredAt, finalStopId: text(destinationStop.id), evidence },
          now: input.now,
        });
      }
      return;
    }
    if (input.action !== "delivery" && input.action !== "collection") return;
    if (trip.status !== "in-progress" || trip.started_at === null) {
      throw new LogisticsError(409, "trip-not-in-progress", "Final Handoff requires a photo-confirmed pickup and locked manifest");
    }
    const cartIds = new Set(input.subjects.cartIds ?? []);
    const productIds = [...(input.subjects.productIds ?? [])];
    if (productIds.length > 0) {
      const products = await rows(tx, sql`
        SELECT cart_id FROM fulfillment_product_packaging WHERE product_id = ANY(${textArray(productIds)}::text[])
      `);
      for (const product of products) cartIds.add(text(product.cart_id));
    }
    const groupIds = new Set<string>();
    const ids = [...cartIds];
    if (ids.length > 0) {
      const carts = await rows(tx, sql`
        SELECT delivery_group_id FROM fulfillment_carts WHERE cart_id = ANY(${textArray(ids)}::text[])
      `);
      for (const cart of carts) groupIds.add(text(cart.delivery_group_id));
    }
    const stopKind = input.action === "delivery" ? "delivery" : "collection";
    const matchingStops = await rows(tx, sql`
      SELECT * FROM fulfillment_trip_stops WHERE trip_id = ${input.tripId} AND kind = ${stopKind}
        AND delivery_group_id = ANY(${textArray([...groupIds])}::text[]) FOR UPDATE
    `);
    if (matchingStops.length !== 1) {
      throw new LogisticsError(409, "custody-stop-mismatch", "Final Handoff subjects must match exactly one Trip stop");
    }
    const stop = matchingStops[0]!;
    if (stop.completed_at !== null) throw new LogisticsError(409, "stop-already-completed", "Trip stop is already complete");
    await tx.execute(sql`UPDATE fulfillment_trip_stops SET completed_at = ${date(input.now)} WHERE id = ${text(stop.id)}`);
    await appendOutbox(tx, {
      id: `outbox:trip-stop-completed:${text(stop.id)}:${input.eventId}`,
      aggregateType: "fulfillment-trip",
      aggregateId: input.tripId,
      eventType: "logistics.trip-stop.completed",
      dedupeKey: `logistics.trip-stop.completed:${text(stop.id)}`,
      payload: { tripId: input.tripId, stopId: text(stop.id), deliveryGroupId: text(stop.delivery_group_id), evidence },
      now: input.now,
    });
    const incomplete = await one(tx, sql`
      SELECT COUNT(*)::int AS count FROM fulfillment_trip_stops WHERE trip_id = ${input.tripId} AND completed_at IS NULL
    `);
    if (numeric(incomplete?.count) === 0) {
      await tx.execute(sql`
        UPDATE fulfillment_trips SET status = 'completed', completed_at = ${date(input.now)}
        WHERE id = ${input.tripId} AND status = 'in-progress'
      `);
      await appendOutbox(tx, {
        id: `outbox:trip-completed:${input.tripId}`,
        aggregateType: "fulfillment-trip",
        aggregateId: input.tripId,
        eventType: "logistics.trip.completed",
        dedupeKey: `logistics.trip.completed:${input.tripId}`,
        payload: { tripId: input.tripId, completedAt: input.now, finalStopId: text(stop.id), evidence },
        now: input.now,
      });
    }
  }

  private decodeChallenge(challenge: Row): { action: CustodyChallengeWrite["action"]; pointId?: string; subjects: CustodySubjectsInput } {
    const stored = parseJson(challenge.subjects as Record<string, unknown>);
    return {
      action: text(stored.action) as CustodyChallengeWrite["action"],
      ...(stored.pointId ? { pointId: text(stored.pointId) } : {}),
      subjects: {
        ...(Array.isArray(stored.productIds) ? { productIds: stored.productIds as string[] } : {}),
        ...(Array.isArray(stored.cartIds) ? { cartIds: stored.cartIds as string[] } : {}),
        ...(Array.isArray(stored.palletIds) ? { palletIds: stored.palletIds as string[] } : {}),
      },
    };
  }

  private async lockAndVerifyChallenge(
    tx: Transaction,
    actor: ParticipantActor | OperatorScope,
    proof: CustodyProofInput,
    secret: string,
    now: number,
    requireUnconsumed: boolean,
  ): Promise<Row> {
    const parsedQr = proof.kind === "qr" ? parseCustodyQrPayload(proof.payload) : null;
    if (proof.kind === "qr" && !parsedQr) throw new LogisticsError(400, "invalid-challenge", "Custody QR payload is invalid");
    const challengeId = proof.kind === "qr" ? parsedQr!.challengeId : proof.challengeId;
    const challenge = requireRow(await one(tx, sql`SELECT * FROM custody_challenges WHERE id = ${challengeId} FOR UPDATE`), "Custody challenge not found");
    const decoded = this.decodeChallenge(challenge);
    await this.assertCustodyActor(
      tx,
      actor,
      decoded.action,
      decoded.subjects,
      optional(challenge.trip_id as string | null),
      decoded.pointId,
    );
    const code = proof.kind === "qr" ? parsedQr!.code : proof.code;
    const matches = await custodyCodeMatches({
      secret,
      challengeId: text(challenge.id),
      code,
      expectedDigest: text(challenge.challenge_digest),
      consumedAt: requireUnconsumed || challenge.consumed_at !== null ? challenge.consumed_at === null ? null : millis(challenge.consumed_at) : null,
      expiresAt: millis(challenge.expires_at),
      now,
    });
    if (!matches) throw new LogisticsError(409, "challenge-invalid", "Custody QR or one-time short code is invalid, expired, or consumed");
    return challenge;
  }

  private async assertCustodyActor(
    executor: Executor,
    actor: ParticipantActor | OperatorScope,
    action: CustodyChallengeWrite["action"],
    subjects: CustodySubjectsInput,
    tripId?: string,
    pointId?: string,
  ): Promise<void> {
    await this.assertCustodySubjects(executor, subjects, action, tripId, pointId);
    if (actor.kind === "operator") {
      if (!pointId || actor.pointId !== pointId) throw new LogisticsError(403, "point-scope-required", "Custody requires the matching Point Role");
      await this.assertOperatorScope(executor, actor, pointId, "custody");
      return;
    }
    const actorId = actor.id;
    if (tripId) {
      const assigned = await one(executor, sql`
        SELECT 1 AS allowed FROM dispatch_assignments WHERE trip_id = ${tripId} AND runner_id = ${actorId}
      `);
      if (assigned) return;
      const sellerPickup = actor.role === "seller" && action === "pickup" && (subjects.productIds?.length ?? 0) > 0
        ? await one(executor, sql`SELECT 1 AS allowed FROM fulfillment_trips WHERE id = ${tripId} AND leg = 'first-mile' AND status = 'assigned'`)
        : null;
      if (!sellerPickup) throw new LogisticsError(403, "forbidden", "Custody requires the assigned Runner or the First-Mile Product Seller");
    }
    const ids = [...(subjects.cartIds ?? []), ...(subjects.productIds ?? []), ...(subjects.palletIds ?? [])];
    if (ids.length === 0) throw new LogisticsError(400, "custody-subjects-required", "Custody requires Product, Cart, or Pallet subjects");
    for (const cartId of subjects.cartIds ?? []) {
      const allowed = await one(executor, sql`
        SELECT 1 AS allowed FROM fulfillment_carts c
        WHERE c.cart_id = ${cartId} AND (
          c.buyer_id = ${actorId} OR EXISTS (
            SELECT 1 FROM fulfillment_product_packaging p JOIN seller_listings listing ON listing.id = p.seller_listing_id
            WHERE p.cart_id = c.cart_id AND listing.seller_id = ${actorId}
          )
        )
      `);
      if (!allowed) throw new LogisticsError(403, "forbidden", "Participant is not a Buyer or Seller for every Cart subject");
    }
    for (const productId of subjects.productIds ?? []) {
      const allowed = await one(executor, sql`
        SELECT 1 AS allowed FROM fulfillment_product_packaging p
        JOIN fulfillment_carts c ON c.cart_id = p.cart_id
        LEFT JOIN seller_listings listing ON listing.id = p.seller_listing_id
        WHERE p.product_id = ${productId} AND (c.buyer_id = ${actorId} OR listing.seller_id = ${actorId})
      `);
      if (!allowed) throw new LogisticsError(403, "forbidden", "Participant is not authorized for every Product subject");
    }
    for (const palletId of subjects.palletIds ?? []) {
      const allowed = await one(executor, sql`
        SELECT 1 AS allowed FROM second_mile_loads load
        JOIN fulfillment_trips trip ON trip.second_mile_load_id = load.id OR EXISTS (
          SELECT 1 FROM fulfillment_trip_pallets membership WHERE membership.trip_id = trip.id AND membership.load_id = load.id
        )
        JOIN dispatch_assignments assignment ON assignment.trip_id = trip.id
        WHERE load.pallet_id = ${palletId} AND assignment.runner_id = ${actorId}
      `);
      if (!allowed) throw new LogisticsError(403, "forbidden", "Pallet custody requires its assigned Runner");
    }
    if (actor.role === "buyer" && !["delivery", "collection"].includes(action)) {
      throw new LogisticsError(403, "forbidden", "Buyer custody is limited to Final Handoff actions");
    }
    if (actor.role === "seller" && action !== "pickup") {
      throw new LogisticsError(403, "forbidden", "Seller custody is limited to First-Mile pickup");
    }
  }

  private async assertCustodySubjects(
    executor: Executor,
    subjects: CustodySubjectsInput,
    action: CustodyChallengeWrite["action"],
    tripId?: string,
    pointId?: string,
  ): Promise<void> {
    const count = (subjects.productIds?.length ?? 0) + (subjects.cartIds?.length ?? 0) + (subjects.palletIds?.length ?? 0);
    if (count === 0) throw new LogisticsError(400, "custody-subjects-required", "Custody requires Product, Cart, or Pallet subjects");
    for (const cartId of new Set(subjects.cartIds ?? [])) {
      const cart = await one(executor, sql`
        SELECT c.cart_id FROM fulfillment_carts c JOIN delivery_groups g ON g.id = c.delivery_group_id
        WHERE c.cart_id = ${cartId}
          ${tripId ? sql`AND EXISTS (
            SELECT 1 FROM fulfillment_plan_groups pg JOIN fulfillment_trips t ON t.plan_id = pg.plan_id
            WHERE pg.delivery_group_id = g.id AND t.id = ${tripId}
          )` : sql``}
          ${pointId ? action === "sortation-receipt" && !tripId ? sql`
            AND EXISTS (
              SELECT 1 FROM fulfillment_cart_paths cp WHERE cp.cart_id = c.cart_id AND cp.point_ids[2] = ${pointId}
            )
          ` : sql`AND (
            g.consolidation_point_id = ${pointId} OR EXISTS (
              SELECT 1 FROM fulfillment_cart_paths cp WHERE cp.cart_id = c.cart_id AND ${pointId} = ANY(cp.point_ids)
            ) OR EXISTS (
              SELECT 1 FROM fulfillment_plan_groups pg
              JOIN fulfillment_trips t ON t.plan_id = pg.plan_id
              LEFT JOIN logistics_routes r ON r.id = t.route_id AND r.version = t.route_version
              LEFT JOIN fulfillment_trip_stops s ON s.trip_id = t.id
              WHERE pg.delivery_group_id = g.id AND (
                r.origin_point_id = ${pointId} OR r.destination_point_id = ${pointId} OR s.point_id = ${pointId}
              )
            )
          )` : sql``}
      `);
      if (!cart) throw new LogisticsError(409, "custody-subject-mismatch", "Every Cart subject must exist and belong to the authorized Trip and Point");
    }
    for (const productId of new Set(subjects.productIds ?? [])) {
      const product = await one(executor, sql`
        SELECT p.product_id FROM fulfillment_product_packaging p
        JOIN fulfillment_carts c ON c.cart_id = p.cart_id
        JOIN delivery_groups g ON g.id = c.delivery_group_id
        WHERE p.product_id = ${productId}
          ${tripId ? sql`AND EXISTS (
            SELECT 1 FROM fulfillment_plan_groups pg JOIN fulfillment_trips t ON t.plan_id = pg.plan_id
            WHERE pg.delivery_group_id = g.id AND t.id = ${tripId}
          )` : sql``}
          ${pointId ? action === "sortation-receipt" && !tripId ? sql`
            AND EXISTS (
              SELECT 1 FROM fulfillment_cart_paths cp WHERE cp.cart_id = c.cart_id AND cp.point_ids[2] = ${pointId}
            )
          ` : sql`AND (
            g.consolidation_point_id = ${pointId} OR EXISTS (
              SELECT 1 FROM fulfillment_cart_paths cp WHERE cp.cart_id = c.cart_id AND ${pointId} = ANY(cp.point_ids)
            ) OR EXISTS (
              SELECT 1 FROM fulfillment_plan_groups pg
              JOIN fulfillment_trips t ON t.plan_id = pg.plan_id
              LEFT JOIN logistics_routes r ON r.id = t.route_id AND r.version = t.route_version
              LEFT JOIN fulfillment_trip_stops s ON s.trip_id = t.id
              WHERE pg.delivery_group_id = g.id AND (
                r.origin_point_id = ${pointId} OR r.destination_point_id = ${pointId} OR s.point_id = ${pointId}
              )
            )
          )` : sql``}
      `);
      if (!product) throw new LogisticsError(409, "custody-subject-mismatch", "Every Product subject must exist and belong to the authorized Trip and Point");
    }
    for (const palletId of new Set(subjects.palletIds ?? [])) {
      const pallet = await one(executor, sql`
        SELECT load.id FROM second_mile_loads load
        LEFT JOIN fulfillment_trips t ON t.second_mile_load_id = load.id OR EXISTS (
          SELECT 1 FROM fulfillment_trip_pallets membership WHERE membership.trip_id = t.id AND membership.load_id = load.id
        )
        LEFT JOIN logistics_routes r ON r.id = t.route_id AND r.version = t.route_version
        LEFT JOIN fulfillment_trip_stops s ON s.trip_id = t.id
        WHERE load.pallet_id = ${palletId}
          ${tripId ? sql`AND t.id = ${tripId}` : sql``}
          ${pointId ? sql`AND (load.consolidation_point_id = ${pointId} OR r.origin_point_id = ${pointId} OR r.destination_point_id = ${pointId} OR s.point_id = ${pointId})` : sql``}
        LIMIT 1
      `);
      if (!pallet) throw new LogisticsError(409, "custody-subject-mismatch", "Every Pallet subject must exist and belong to the authorized Trip and Point");
    }
  }

  private challengeProjection(challenge: Row) {
    const decoded = this.decodeChallenge(challenge);
    return {
      id: text(challenge.id),
      challengeId: text(challenge.id),
      action: decoded.action,
      subjects: decoded.subjects,
      tripId: optional(challenge.trip_id as string | null),
      pointId: decoded.pointId ?? null,
      issuedAt: millis(challenge.issued_at),
      expiresAt: millis(challenge.expires_at),
      consumedAt: challenge.consumed_at === null ? null : millis(challenge.consumed_at),
      valid: true,
    };
  }

  private custodyEventProjection(event: Row, idempotent: boolean) {
    return {
      id: text(event.id),
      eventId: text(event.id),
      tripId: optional(event.trip_id as string | null),
      actorId: text(event.actor_id),
      action: text(event.action),
      connectivity: text(event.connectivity),
      state: text(event.confirmation_state),
      status: text(event.confirmation_state),
      photoRefs: event.photo_refs,
      occurredAt: millis(event.occurred_at),
      recordedAt: millis(event.recorded_at),
      idempotent,
    };
  }

  async listManualWorksheets() {
    const worksheets = await rows(this.db, sql`
      SELECT w.*, t.route_id, t.id AS leg_id, origin.market_id, point.market_id AS point_market_id,
        point.name AS point_name, approval.decision, approval.evidence_ref AS approval_evidence_ref,
        approval.external_payment_reference, approval.external_payment_evidence_ref
      FROM manual_payout_worksheets w
      LEFT JOIN fulfillment_trips t ON t.id = w.trip_id
      LEFT JOIN logistics_routes route ON route.id = t.route_id AND route.version = t.route_version
      LEFT JOIN logistics_network_points origin ON origin.id = route.origin_point_id
      LEFT JOIN logistics_network_points point ON point.id = w.point_id
      LEFT JOIN manual_payout_approvals approval ON approval.worksheet_id = w.id
      WHERE (w.worksheet_type = 'second-mile' AND t.leg = 'second-mile') OR w.worksheet_type = 'consolidation'
      ORDER BY w.created_at, w.id
    `);
    return worksheets.map((worksheet) => {
      const category = text(worksheet.worksheet_type) as "second-mile" | "consolidation";
      const calculationSnapshot = parseJson(worksheet.calculation_snapshot as Record<string, unknown>);
      return {
        id: text(worksheet.id),
        category,
        marketId: text(category === "second-mile" ? worksheet.market_id : worksheet.point_market_id),
        routeId: optional(worksheet.route_id as string | null),
        legId: optional(worksheet.leg_id as string | null),
        recipientId: text(category === "second-mile" ? worksheet.runner_id : worksheet.organization_id),
        recipientLabel: category === "second-mile" ? `Runner ${text(worksheet.runner_id)}` : text(worksheet.point_name),
        calculation: {
          sourceFields: category === "second-mile" ? [
            { label: "Verified weight", value: numeric(worksheet.actual_weight_kg), unit: "kg" },
            { label: "Actual distance", value: worksheet.actual_distance_km === null ? null : numeric(worksheet.actual_distance_km), unit: "km" },
            { label: "Accepted offer", value: text(calculationSnapshot.acceptedOfferId) },
            { label: "Runner Contract", value: text(worksheet.contract_id) },
          ] : [
            { label: "Actual volume-days", value: numeric(worksheet.actual_volume_days), unit: "cm³-days" },
            { label: "Daily rent", value: numeric(worksheet.daily_rent_kobo), unit: "kobo" },
            { label: "Review period start", value: millis(worksheet.period_start) },
            { label: "Review period end", value: millis(worksheet.period_end) },
          ],
          formula: text(calculationSnapshot.formula ?? (category === "second-mile" ? "accepted fixed whole-trip Runner payable; actuals do not change it" : "actual volume-days × externally reviewed daily rent")),
          calculatedAmountKobo: numeric(worksheet.calculated_amount_kobo),
        },
        sourceEvidenceRefs: calculationSnapshot.evidenceRefs ?? worksheet.adjustment_evidence_refs ?? [],
        status: text(worksheet.status),
        approvalEvidenceRef: optional(worksheet.approval_evidence_ref as string | null),
        externalReference: optional(worksheet.external_payment_reference as string | null),
        externalEvidenceRef: optional(worksheet.external_payment_evidence_ref as string | null),
      };
    });
  }

  async reviewManualWorksheet(actor: OpsActor, worksheetId: string, review: ManualWorksheetReview, now: number) {
    return this.db.transaction(async (tx) => {
      const worksheet = requireRow(await one(tx, sql`
        SELECT w.*, assignment.id AS assignment_id FROM manual_payout_worksheets w
        LEFT JOIN fulfillment_trips t ON t.id = w.trip_id
        LEFT JOIN dispatch_assignments assignment ON assignment.trip_id = w.trip_id
        WHERE w.id = ${worksheetId} AND w.worksheet_type = ${review.category}
          AND (${review.category} = 'consolidation' OR t.leg = 'second-mile')
        FOR UPDATE OF w
      `), `${review.category === "second-mile" ? "Second-Mile Runner" : "Consolidation volume-days"} Worksheet not found`);
      if (numeric(worksheet.calculated_amount_kobo) !== review.calculatedAmountKobo) {
        throw new LogisticsError(409, "worksheet-amount-mismatch", "Review cannot alter the calculated worksheet amount");
      }
      const paidAt = review.category === "consolidation" ? now : null;
      await tx.execute(sql`
        INSERT INTO manual_payout_approvals (
          worksheet_id, decision, evidence_ref, note, decided_by, decided_at,
          external_payment_reference, external_payment_evidence_ref, paid_at
        ) VALUES (
          ${worksheetId}, 'approved', ${review.approvalEvidenceRef}, ${review.adjustmentReason}, ${actor.id}, ${date(now)},
          ${review.externalReference}, ${review.externalEvidenceRef}, ${date(paidAt)}
        )
        ON CONFLICT (worksheet_id) DO NOTHING
      `);
      const approval = requireRow(await one(tx, sql`SELECT * FROM manual_payout_approvals WHERE worksheet_id = ${worksheetId}`), "Worksheet review was not stored");
      this.assertManualReviewMatches(approval, actor, review, now);
      const auditMetadata = { category: review.category, approvalReference: review.approvalReference, calculatedAmountKobo: review.calculatedAmountKobo };
      const evidenceRefs = [review.approvalEvidenceRef, ...(review.externalEvidenceRef ? [review.externalEvidenceRef] : [])];
      await tx.execute(sql`
        INSERT INTO governance_audit (id, actor_id, entity_type, entity_id, action, evidence_refs, metadata, occurred_at)
        VALUES (
          ${`manual-worksheet-review:${worksheetId}`}, ${actor.id}, 'manual-payout-worksheet', ${worksheetId},
          'logistics.manual-worksheet.reviewed', ${textArray(evidenceRefs)}::text[],
          ${JSON.stringify(auditMetadata)}::jsonb, ${date(now)}
        )
        ON CONFLICT (id) DO NOTHING
      `);
      const audit = requireRow(await one(tx, sql`SELECT * FROM governance_audit WHERE id = ${`manual-worksheet-review:${worksheetId}`}`), "Worksheet review audit was not stored");
      if (JSON.stringify(parseJson(audit.metadata)) !== JSON.stringify(auditMetadata) || text(audit.actor_id) !== actor.id || millis(audit.occurred_at) !== now) {
        throw new LogisticsError(409, "review-write-once", "Manual approval reference and evidence are write-once");
      }
      if (worksheet.status === "pending") {
        await tx.execute(sql`UPDATE manual_payout_worksheets SET status = 'approved' WHERE id = ${worksheetId} AND status = 'pending'`);
      }
      const settlement = review.category === "second-mile"
        ? await settleCompletedRunnerAssignment(new DrizzleFulfillmentPayoutStore(tx), text(worksheet.assignment_id))
        : null;
      await appendOutbox(tx, {
        id: `outbox:manual-worksheet-review:${worksheetId}`,
        aggregateType: "manual-payout-worksheet",
        aggregateId: worksheetId,
        eventType: "logistics.manual-worksheet.reviewed",
        dedupeKey: `logistics.manual-worksheet.reviewed:${worksheetId}`,
        payload: { worksheetId, category: review.category, actorId: actor.id, calculatedAmountKobo: review.calculatedAmountKobo, approvalReference: review.approvalReference, externalReference: review.externalReference, externalEvidenceRef: review.externalEvidenceRef, settlementId: settlement?.record.id ?? null },
        now,
      });
      return { worksheetId, category: review.category, status: "approved", calculatedAmountKobo: review.calculatedAmountKobo, settlementId: settlement?.record.id ?? null, providerDispatchCreated: false };
    });
  }

  private assertManualReviewMatches(approval: Row, actor: OpsActor, review: ManualWorksheetReview, now: number): void {
    const storedExternalReference = approval.external_payment_reference === null ? null : text(approval.external_payment_reference);
    const storedExternalEvidenceRef = approval.external_payment_evidence_ref === null ? null : text(approval.external_payment_evidence_ref);
    const storedPaidAt = approval.paid_at === null ? null : millis(approval.paid_at);
    const expectedPaidAt = review.category === "consolidation" ? now : null;
    if (text(approval.decided_by) !== actor.id || millis(approval.decided_at) !== now ||
        text(approval.evidence_ref) !== review.approvalEvidenceRef || text(approval.note) !== review.adjustmentReason ||
        storedExternalReference !== review.externalReference || storedExternalEvidenceRef !== review.externalEvidenceRef ||
        storedPaidAt !== expectedPaidAt) {
      throw new LogisticsError(409, "review-write-once", "Manual approval and external payment evidence are write-once");
    }
  }
}
