import type { GeoPoint } from "./geofence.js";

export type RunnerLeg = "first-mile" | "second-mile" | "last-mile";
export type RunnerChannel = "internal" | "gig";
export type SellerListingFulfillment = "runner-pickup" | "seller-self-submit";
export type SellerListingState = "active" | "inactive" | "restock";
export type DeliveryMode = "collection" | "home";
export type BuyerFulfillmentStatus =
  | "confirmed"
  | "being-prepared"
  | "ready-for-collection"
  | "out-for-delivery"
  | "delayed"
  | "completed";

export interface RouteGeometry {
  type: "LineString";
  coordinates: Array<[number, number]>;
}

export interface RouteStop {
  id: string;
  sequence: number;
  kind: "pickup" | "sortation" | "consolidation" | "delivery" | "collection";
  pointId?: string;
  deliveryGroupId?: string;
  location: GeoPoint;
  instructions?: string;
}

export interface LogisticsRoute {
  id: string;
  version: number;
  leg: RunnerLeg;
  originPointId: string;
  destinationPointId?: string;
  geometry: RouteGeometry;
  distanceMeters: number;
  durationMs: number;
  stops: RouteStop[];
  active: boolean;
}

export interface SellerListing {
  id: string;
  sellerId: string;
  storeId: string;
  marketId: string;
  name: string;
  fulfillment: SellerListingFulfillment;
  bagCategoryId: string;
  state: SellerListingState;
  createdAt: number;
  updatedAt: number;
}

export interface BagCategory {
  id: string;
  name: string;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  maxWeightKg: number;
  referenceWeightKg: number;
  svgRef: string;
  active: boolean;
  version: number;
}

export interface PackagingSnapshot {
  bagCategoryId: string;
  bagCategoryVersion: number;
  bagCount: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  maxWeightKg: number;
  referenceWeightKg: number;
  svgRef: string;
}

export interface AcceptedProductFulfillment {
  productId: string;
  packaging: PackagingSnapshot;
}

export function snapshotProductPackaging(
  productId: string,
  category: BagCategory,
  bagCount: number,
): AcceptedProductFulfillment {
  if (productId.length === 0) throw new Error("accepted Product packaging requires a Product id");
  if (!Number.isSafeInteger(bagCount) || bagCount <= 0) {
    throw new RangeError("bagCount must be a positive safe integer");
  }
  const dimensions = [category.lengthCm, category.widthCm, category.heightCm, category.maxWeightKg, category.referenceWeightKg];
  if (dimensions.some((value) => !Number.isFinite(value) || value <= 0) || category.referenceWeightKg > category.maxWeightKg) {
    throw new RangeError("Bag Category dimensions and weights must be positive, with reference weight no greater than maximum weight");
  }
  if (!category.active || !Number.isSafeInteger(category.version) || category.version <= 0) {
    throw new RangeError("packaging requires an active, positively versioned Bag Category");
  }
  return {
    productId,
    packaging: {
      bagCategoryId: category.id,
      bagCategoryVersion: category.version,
      bagCount,
      lengthCm: category.lengthCm,
      widthCm: category.widthCm,
      heightCm: category.heightCm,
      maxWeightKg: category.maxWeightKg,
      referenceWeightKg: category.referenceWeightKg,
      svgRef: category.svgRef,
    },
  };
}

export type CartPaymentStatus = "pending" | "paid";
export type CartPreparationStatus = "being-prepared" | "ready-for-collection";

export interface FulfillmentCart {
  cartId: string;
  marketId: string;
  buyerId: string;
  paymentStatus: CartPaymentStatus;
  preparationStatus: CartPreparationStatus;
  bagCount: number;
  declaredBagVolumeCm3: number;
}

export interface DeliveryDestination {
  mode: DeliveryMode;
  address: string;
  plusCode?: string;
  collectionPointId?: string;
  instructions?: string;
}

export interface DeliveryGroup {
  id: string;
  buyerId: string;
  consolidationPointId: string;
  destination: DeliveryDestination;
  carts: FulfillmentCart[];
  lockedAt?: number;
}

export function deliveryGroupCartsReady(carts: FulfillmentCart[]): boolean {
  return carts.length > 0 && carts.every((cart) =>
    cart.paymentStatus === "paid" && cart.preparationStatus === "ready-for-collection"
  );
}

export function lockDeliveryGroup(group: DeliveryGroup, lockedAt: number): DeliveryGroup {
  if (!Number.isSafeInteger(lockedAt) || lockedAt < 0) {
    throw new RangeError("lockedAt must be a non-negative safe integer timestamp");
  }
  if (group.lockedAt !== undefined) throw new Error("Delivery Group is already locked");
  if (group.carts.length === 0) throw new Error("Delivery Group requires at least one Cart");
  const cartIds = new Set(group.carts.map((cart) => cart.cartId));
  if (cartIds.size !== group.carts.length) throw new Error("Delivery Group cannot contain duplicate Carts");
  if (group.carts.some((cart) => cart.buyerId !== group.buyerId)) {
    throw new Error("Delivery Group requires exactly one Buyer");
  }
  if (!deliveryGroupCartsReady(group.carts)) {
    throw new Error("Delivery Group locks only when every Cart is paid and ready");
  }
  return { ...group, carts: group.carts.map((cart) => ({ ...cart })), lockedAt };
}

export interface FirstMileRunnerContract {
  id: string;
  runnerId: string;
  leg: "first-mile";
  channel: RunnerChannel;
  active: boolean;
  fixedConsignmentFeeKobo: number;
}

export interface RunnerWeightDistanceRate {
  amountKobo: number;
  weightAmount: number;
  /** Kilograms represented by one arbitrary Runner weight unit. */
  weightUnitKg: number;
  distanceKm: number;
}

export interface SecondMileRunnerContract {
  id: string;
  runnerId: string;
  leg: "second-mile";
  channel: RunnerChannel;
  active: boolean;
  rate: RunnerWeightDistanceRate;
}

export interface LastMileRunnerContract {
  id: string;
  runnerId: string;
  leg: "last-mile";
  channel: RunnerChannel;
  active: boolean;
  floorRate: {
    baseKobo: number;
    perKilometerKobo: number;
    perMinuteKobo: number;
  };
}

export type RunnerContract = FirstMileRunnerContract | SecondMileRunnerContract | LastMileRunnerContract;

export interface DispatchPolicy {
  id: string;
  marketId: string;
  leg: RunnerLeg;
  preferredChannel: RunnerChannel;
  gigEnabled: boolean;
  preferredWindowMs: number;
  allRunnerWindowMs: number;
  active: boolean;
}

export const DEFAULT_FULFILLMENT_DISPATCH_POLICY = {
  preferredChannel: "internal",
  gigEnabled: false,
  preferredWindowMs: 2 * 60_000,
  allRunnerWindowMs: 8 * 60_000,
} as const;

export interface DispatchWindows {
  preferredStartsAt: number;
  preferredEndsAt: number;
  allRunnersEndsAt: number;
}

export function fulfillmentDispatchWindows(
  openedAt: number,
  policy: Pick<DispatchPolicy, "preferredWindowMs" | "allRunnerWindowMs"> = DEFAULT_FULFILLMENT_DISPATCH_POLICY,
): DispatchWindows {
  if (!Number.isSafeInteger(openedAt) || openedAt < 0) {
    throw new RangeError("openedAt must be a non-negative safe integer timestamp");
  }
  if (!Number.isSafeInteger(policy.preferredWindowMs) || policy.preferredWindowMs <= 0 ||
      !Number.isSafeInteger(policy.allRunnerWindowMs) || policy.allRunnerWindowMs <= 0) {
    throw new RangeError("dispatch windows must be positive safe integer milliseconds");
  }
  const preferredEndsAt = openedAt + policy.preferredWindowMs;
  const allRunnersEndsAt = preferredEndsAt + policy.allRunnerWindowMs;
  if (!Number.isSafeInteger(allRunnersEndsAt)) throw new RangeError("dispatch window exceeds the safe timestamp range");
  return { preferredStartsAt: openedAt, preferredEndsAt, allRunnersEndsAt };
}

export type RunnerChannelPreference = RunnerChannel | "any";

export interface RouteAwareRunnerOffer {
  id: string;
  tripId: string;
  runnerId: string;
  runnerChannel: RunnerChannel;
  channelPreference: RunnerChannelPreference;
  route: LogisticsRoute;
  offeredAt: number;
  expiresAt: number;
  status: "open" | "accepted" | "expired" | "rejected";
}

export interface SecondMileLoad {
  id: string;
  palletId: string;
  consolidationPointId: string;
  cartIds: string[];
  status: "building" | "sealed" | "in-transit" | "received";
}

export interface FulfillmentTrip {
  id: string;
  planId: string;
  leg: RunnerLeg;
  proposedRoute: LogisticsRoute;
  secondMileLoadId?: string;
  assignmentId?: string;
  status: "proposed" | "dispatching" | "assigned" | "in-progress" | "completed" | "cancelled";
}

export interface FulfillmentPlan {
  id: string;
  deliveryGroupIds: string[];
  tripIds: string[];
  secondMileLoadIds: string[];
  status: "draft" | "locked" | "dispatching" | "in-progress" | "completed" | "cancelled";
  createdAt: number;
}

export interface LogisticsNetworkPoint {
  id: string;
  kind: "sortation" | "consolidation";
  name: string;
  location: GeoPoint;
  operationalState: "active" | "paused" | "closed";
  bagCapacity: number;
  usableVolumeCm3: number;
  verification: "pending" | "verified" | "suspended";
}

export type BatchingIneligibilityReason =
  | "no-groups"
  | "duplicate-group"
  | "unknown-group"
  | "group-not-ready"
  | "different-consolidation"
  | "capacity-exceeded";

export interface RouteBatchingEligibility {
  eligible: boolean;
  reasons: BatchingIneligibilityReason[];
}

export function routeBatchingEligibility(
  groupIds: string[],
  groups: DeliveryGroup[],
  consolidationPointId: string,
  capacityGroups: number,
): RouteBatchingEligibility {
  const reasons = new Set<BatchingIneligibilityReason>();
  if (groupIds.length === 0) reasons.add("no-groups");
  if (!Number.isSafeInteger(capacityGroups) || capacityGroups <= 0 || groupIds.length > capacityGroups) {
    reasons.add("capacity-exceeded");
  }
  if (new Set(groupIds).size !== groupIds.length) reasons.add("duplicate-group");
  const byId = new Map(groups.map((group) => [group.id, group]));
  for (const groupId of groupIds) {
    const group = byId.get(groupId);
    if (group === undefined) {
      reasons.add("unknown-group");
      continue;
    }
    if (group.lockedAt === undefined || !deliveryGroupCartsReady(group.carts)) reasons.add("group-not-ready");
    if (group.consolidationPointId !== consolidationPointId) reasons.add("different-consolidation");
  }
  return { eligible: reasons.size === 0, reasons: [...reasons] };
}

export interface CustodySubjects {
  productIds?: string[];
  cartIds?: string[];
  palletIds?: string[];
}

export type CustodyProof =
  | { kind: "qr"; challengeId: string }
  | { kind: "short-code"; codeHash: string; expiresAt: number; consumedAt?: number };

export interface CustodyEvent {
  id: string;
  actorId: string;
  action: "pickup" | "sortation-receipt" | "load" | "consolidation-receipt" | "delivery" | "collection";
  subjects: CustodySubjects;
  proof: CustodyProof;
  photoRefs: string[];
  connectivity: "online" | "offline";
  state: "pending" | "confirmed";
  occurredAt: number;
}

export function appendCustodyEvent(
  history: readonly CustodyEvent[],
  event: CustodyEvent,
): CustodyEvent[] {
  if (history.some((entry) => entry.id === event.id)) throw new Error("Custody Event ids are append-only and unique");
  const subjectCount = (event.subjects.productIds?.length ?? 0) +
    (event.subjects.cartIds?.length ?? 0) + (event.subjects.palletIds?.length ?? 0);
  if (subjectCount === 0) throw new Error("Custody Event requires a Product, Cart, or Pallet subject");
  if (event.photoRefs.length === 0) throw new Error("Custody Event requires photo evidence");
  if (event.connectivity === "offline" && event.state === "confirmed") {
    throw new Error("offline Custody Events remain pending and never confirm");
  }
  if (event.proof.kind === "short-code") {
    if (!Number.isSafeInteger(event.proof.expiresAt) || event.proof.expiresAt <= event.occurredAt) {
      throw new Error("one-time short-code must expire after the custody attempt");
    }
    if (event.state === "confirmed" && event.proof.consumedAt === undefined) {
      throw new Error("confirmed short-code custody requires consumption");
    }
  }
  return [...history, { ...event, photoRefs: [...event.photoRefs] }];
}
