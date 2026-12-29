import {
  BagCategorySchema,
  BuyerFulfillmentStatusSchema,
  FulfillmentKoboSchema,
  PackagingSnapshotSchema,
  RouteAwareRunnerOfferSchema,
  SellerListingFulfillmentSchema,
  type BagCategory,
  type BuyerFulfillmentStatus,
  type PackagingSnapshot,
  type RouteAwareRunnerOffer,
  type SellerListingFulfillment,
} from "@market-runs/proto";

export type RunnerTripAssignment = {
  assignmentId: string;
  status: "assigned";
  acceptedAt: number;
};

export type RunnerSellerContact = {
  storeId: string;
  displayName: string;
  email: string;
  pickupAddress: string | null;
  exchangePoint: string;
  pickupInstructions: string | null;
};

export type RunnerTripSellerContacts = {
  tripId: string;
  sellers: RunnerSellerContact[];
};

export type RunnerTripCustody = {
  cartIds: string[];
  palletIds: string[];
  deliveries: Array<{ stopId: string; deliveryGroupId: string; cartIds: string[] }>;
};

export type RunnerProposedTrip = {
  offer: RouteAwareRunnerOffer;
  assignment: RunnerTripAssignment | null;
  tripStatus: string;
  custody: RunnerTripCustody;
  originLabel: string;
  destinationLabel: string;
  load: {
    bagCount: number;
    usedCapacity: number;
    capacity: number;
    capacityUnit: "bags" | "consignments" | "kg";
  };
  estimatedEarningsKobo: number;
  earningsLabel?: string;
  cartStopCount?: number;
  consignmentCount?: number;
  deliveryGroupStopCount?: number;
};

export type RunnerCustodyAction = "pickup" | "sortation-receipt" | "load" | "consolidation-receipt" | "collection" | "delivery";
export type RunnerCustodySubjects = { cartIds?: string[]; palletIds?: string[]; productIds?: string[] };
export type RunnerCustodyProof = { kind: "short-code"; challengeId: string; code: string };
export type RunnerCustodyChallenge = {
  challengeId: string;
  action: RunnerCustodyAction;
  subjects: RunnerCustodySubjects;
  tripId: string;
  code: string;
  qrPayload: string;
  issuedAt: number;
  expiresAt: number;
};
export type RunnerCustodyEvent = {
  eventId: string;
  action: RunnerCustodyAction;
  state: "confirmed" | "pending";
  connectivity: "online" | "offline";
  photoRefs: string[];
  occurredAt: number;
};

function parseCustodySubjects(value: unknown, label: string): RunnerCustodySubjects {
  const subjects = record(value, label);
  return {
    ...(subjects.cartIds === undefined ? {} : { cartIds: stringIds(subjects.cartIds, `${label}.cartIds`) }),
    ...(subjects.palletIds === undefined ? {} : { palletIds: stringIds(subjects.palletIds, `${label}.palletIds`) }),
  };
}

function custodyAction(value: unknown, label: string): RunnerCustodyAction {
  const action = text(value, label);
  if (!["pickup", "sortation-receipt", "load", "consolidation-receipt", "collection", "delivery"].includes(action)) throw new Error(`${label} is not a Runner custody action.`);
  return action as RunnerCustodyAction;
}

export function parseRunnerCustodyChallengeResponse(value: unknown): RunnerCustodyChallenge {
  const body = record(value, "Custody challenge response");
  return {
    challengeId: text(body.challengeId, "Custody challenge response.challengeId"),
    action: custodyAction(body.action, "Custody challenge response.action"),
    subjects: parseCustodySubjects(body.subjects, "Custody challenge response.subjects"),
    tripId: text(body.tripId, "Custody challenge response.tripId"),
    code: text(body.code, "Custody challenge response.code"),
    qrPayload: text(body.qrPayload, "Custody challenge response.qrPayload"),
    issuedAt: finiteNumber(body.issuedAt, "Custody challenge response.issuedAt"),
    expiresAt: finiteNumber(body.expiresAt, "Custody challenge response.expiresAt"),
  };
}

export function parseRunnerCustodyVerificationResponse(value: unknown): { challengeId: string; valid: true } {
  const body = record(value, "Custody verification response");
  if (body.valid !== true) throw new Error("Custody verification response.valid must be true.");
  return { challengeId: text(body.challengeId, "Custody verification response.challengeId"), valid: true };
}

export function parseRunnerCustodyEventResponse(value: unknown): RunnerCustodyEvent {
  const body = record(value, "Custody event response");
  const state = text(body.state, "Custody event response.state");
  const connectivity = text(body.connectivity, "Custody event response.connectivity");
  if (state !== "confirmed" && state !== "pending") throw new Error("Custody event response.state is invalid.");
  if (connectivity !== "online" && connectivity !== "offline") throw new Error("Custody event response.connectivity is invalid.");
  if (connectivity === "offline" && state !== "pending") throw new Error("Offline custody cannot be confirmed.");
  return {
    eventId: text(body.eventId, "Custody event response.eventId"),
    action: custodyAction(body.action, "Custody event response.action"),
    state,
    connectivity,
    photoRefs: stringIds(body.photoRefs, "Custody event response.photoRefs"),
    occurredAt: finiteNumber(body.occurredAt, "Custody event response.occurredAt"),
  };
}

export function parseRunnerCustodyCaptureResponse(value: unknown): { ref: string; capturedAt: number } {
  const body = record(value, "Custody capture response");
  return {
    ref: text(body.ref, "Custody capture response.ref"),
    capturedAt: finiteNumber(body.capturedAt, "Custody capture response.capturedAt"),
  };
}

export type ProductPackaging = {
  snapshot: PackagingSnapshot;
  submissionMethod: SellerListingFulfillment;
};

export type HistoricalPackagingSuggestion = {
  bagCategoryId: string;
  bagCount: number;
  label?: string;
};

export type ProductPackagingResponse = {
  bagCategories: BagCategory[];
  packaging: ProductPackaging | null;
  historicalRecommendation: HistoricalPackagingSuggestion | null;
};

type WireSchema<T> = {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
};

function parseSchema<T>(schema: WireSchema<T>, value: unknown, label: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error(`${label} does not match the shared fulfillment schema.`);
  return parsed.data;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} must be a non-empty string.`);
  return value;
}

function optionalText(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  return text(value, label);
}

function finiteNumber(value: unknown, label: string, positive = false): number {
  if (typeof value !== "number" || !Number.isFinite(value) || (positive ? value <= 0 : value < 0)) {
    throw new Error(`${label} must be a ${positive ? "positive" : "non-negative"} finite number.`);
  }
  return value;
}

function integer(value: unknown, label: string, positive = false): number {
  const parsed = finiteNumber(value, label, positive);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${label} must be a safe integer.`);
  return parsed;
}

function optionalStopCount(value: unknown, label: string): number | undefined {
  return value === undefined ? undefined : integer(value, label);
}

function nullableString(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new Error(`${label} must be a string or null.`);
  return value;
}

function stringIds(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);
  const ids = value.map((entry, index) => text(entry, `${label}[${index}]`));
  if (new Set(ids).size !== ids.length) throw new Error(`${label} must contain unique ids.`);
  return ids;
}

function parseRunnerTripCustody(value: unknown, label: string): RunnerTripCustody {
  const custody = record(value, label);
  if (!Array.isArray(custody.deliveries)) throw new Error(`${label}.deliveries must be an array.`);
  return {
    cartIds: stringIds(custody.cartIds, `${label}.cartIds`),
    palletIds: stringIds(custody.palletIds, `${label}.palletIds`),
    deliveries: custody.deliveries.map((entry, index) => {
      const delivery = record(entry, `${label}.deliveries[${index}]`);
      return {
        stopId: text(delivery.stopId, `${label}.deliveries[${index}].stopId`),
        deliveryGroupId: text(delivery.deliveryGroupId, `${label}.deliveries[${index}].deliveryGroupId`),
        cartIds: stringIds(delivery.cartIds, `${label}.deliveries[${index}].cartIds`),
      };
    }),
  };
}

function parseRunnerTripAssignment(value: unknown, label: string): RunnerTripAssignment | null {
  if (value === null) return null;
  const assignment = record(value, label);
  if (assignment.status !== "assigned") throw new Error(`${label}.status must be assigned.`);
  return {
    assignmentId: text(assignment.assignmentId, `${label}.assignmentId`),
    status: "assigned",
    acceptedAt: finiteNumber(assignment.acceptedAt, `${label}.acceptedAt`),
  };
}

export function parseRunnerTripSellerContactsResponse(value: unknown): RunnerTripSellerContacts {
  const body = record(value, "Runner Trip seller contacts response");
  if (!Array.isArray(body.sellers)) throw new Error("Runner Trip seller contacts response.sellers must be an array.");
  return {
    tripId: text(body.tripId, "Runner Trip seller contacts response.tripId"),
    sellers: body.sellers.map((entry, index) => {
      const label = `Runner Trip seller contacts response.sellers[${index}]`;
      const seller = record(entry, label);
      return {
        storeId: text(seller.storeId, `${label}.storeId`),
        displayName: text(seller.displayName, `${label}.displayName`),
        email: text(seller.email, `${label}.email`),
        pickupAddress: nullableString(seller.pickupAddress, `${label}.pickupAddress`),
        exchangePoint: nullableString(seller.exchangePoint, `${label}.exchangePoint`) ?? "",
        pickupInstructions: nullableString(seller.pickupInstructions, `${label}.pickupInstructions`),
      };
    }),
  };
}

export function parseRunnerTripsResponse(value: unknown): RunnerProposedTrip[] {
  const body = record(value, "Runner Trips response");
  if (!Array.isArray(body.trips)) throw new Error("Runner Trips response.trips must be an array.");
  return body.trips.map((entry, index): RunnerProposedTrip => {
    const label = `Runner Trips response.trips[${index}]`;
    const trip = record(entry, label);
    const offer = parseSchema(RouteAwareRunnerOfferSchema, trip.offer, `${label}.offer`);
    const assignment = parseRunnerTripAssignment(trip.assignment, `${label}.assignment`);
    if (assignment && offer.status !== "accepted") {
      throw new Error(`${label}.assignment is valid only for an accepted offer.`);
    }
    const custody = parseRunnerTripCustody(trip.custody, `${label}.custody`);
    const load = record(trip.load, `${label}.load`);
    const capacityUnit = text(load.capacityUnit, `${label}.load.capacityUnit`);
    const expectedCapacityUnit = offer.route.leg === "first-mile" ? "consignments" : offer.route.leg === "second-mile" ? "kg" : "bags";
    if (capacityUnit !== expectedCapacityUnit) {
      throw new Error(`${label}.load.capacityUnit must be ${expectedCapacityUnit} for a ${offer.route.leg} offer.`);
    }
    const earningsLabel = optionalText(trip.earningsLabel, `${label}.earningsLabel`);
    const cartStopCount = optionalStopCount(trip.cartStopCount, `${label}.cartStopCount`);
    const consignmentCount = optionalStopCount(trip.consignmentCount, `${label}.consignmentCount`);
    const deliveryGroupStopCount = optionalStopCount(trip.deliveryGroupStopCount, `${label}.deliveryGroupStopCount`);
    if (offer.route.leg === "first-mile" && consignmentCount === undefined) {
      throw new Error(`${label}.consignmentCount is required for a First-Mile offer.`);
    }
    if (offer.route.leg === "second-mile" && cartStopCount === undefined) {
      throw new Error(`${label}.cartStopCount is required for a Second-Mile offer.`);
    }
    if (offer.route.leg === "last-mile" && deliveryGroupStopCount === undefined) {
      throw new Error(`${label}.deliveryGroupStopCount is required for a Last-Mile offer.`);
    }
    return {
      offer,
      assignment,
      tripStatus: text(trip.tripStatus, `${label}.tripStatus`),
      custody,
      originLabel: text(trip.originLabel, `${label}.originLabel`),
      destinationLabel: text(trip.destinationLabel, `${label}.destinationLabel`),
      load: {
        bagCount: integer(load.bagCount, `${label}.load.bagCount`, true),
        usedCapacity: finiteNumber(load.usedCapacity, `${label}.load.usedCapacity`),
        capacity: finiteNumber(load.capacity, `${label}.load.capacity`, true),
        capacityUnit: capacityUnit as "bags" | "consignments" | "kg",
      },
      estimatedEarningsKobo: parseSchema(FulfillmentKoboSchema, trip.estimatedEarningsKobo, `${label}.estimatedEarningsKobo`),
      ...(earningsLabel === undefined ? {} : { earningsLabel }),
      ...(cartStopCount === undefined ? {} : { cartStopCount }),
      ...(consignmentCount === undefined ? {} : { consignmentCount }),
      ...(deliveryGroupStopCount === undefined ? {} : { deliveryGroupStopCount }),
    };
  });
}

export function parseRunnerOfferMutationResponse(
  value: unknown,
  tripId: string,
  status: "accepted" | "rejected",
): RouteAwareRunnerOffer {
  const body = record(value, "Runner Trip mutation response");
  const offer = parseSchema(RouteAwareRunnerOfferSchema, body.offer, "Runner Trip mutation response.offer");
  if (offer.tripId !== tripId || offer.status !== status) {
    throw new Error("Runner Trip mutation returned a different Trip or offer status.");
  }
  return offer;
}

export function parseBuyerFulfillmentStatusResponse(value: unknown): BuyerFulfillmentStatus {
  return parseSchema(BuyerFulfillmentStatusSchema, value, "Buyer fulfillment status response");
}

export function parseProductPackagingResponse(value: unknown): ProductPackagingResponse {
  const body = record(value, "Product packaging response");
  const bagCategories = parseSchema(BagCategorySchema.array(), body.bagCategories, "Product packaging response.bagCategories");
  let packaging: ProductPackaging | null = null;
  if (body.packaging !== null && body.packaging !== undefined) {
    const current = record(body.packaging, "Product packaging response.packaging");
    packaging = {
      snapshot: parseSchema(PackagingSnapshotSchema, current.snapshot, "Product packaging response.packaging.snapshot"),
      submissionMethod: parseSchema(SellerListingFulfillmentSchema, current.submissionMethod, "Product packaging response.packaging.submissionMethod"),
    };
  }

  let historicalRecommendation: HistoricalPackagingSuggestion | null = null;
  if (body.historicalRecommendation !== null && body.historicalRecommendation !== undefined) {
    const recommendation = record(body.historicalRecommendation, "Product packaging response.historicalRecommendation");
    const bagCategoryId = text(recommendation.bagCategoryId, "Product packaging response.historicalRecommendation.bagCategoryId");
    const bagCount = integer(recommendation.bagCount, "Product packaging response.historicalRecommendation.bagCount", true);
    const label = optionalText(recommendation.label, "Product packaging response.historicalRecommendation.label");
    historicalRecommendation = {
      bagCategoryId,
      bagCount,
      ...(label === undefined ? {} : { label }),
    };
  }

  return { bagCategories, packaging, historicalRecommendation };
}
