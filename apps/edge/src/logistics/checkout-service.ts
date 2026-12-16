import {
  estimateSecondMile,
  planCartLogisticsRoute,
  quoteCartFulfillment,
  type CartFulfillmentQuote,
  type FloorRateInputs,
  type LogisticsCartRoutePlan,
  type LogisticsNetwork,
  type LogisticsNetworkEdge,
  type LogisticsPlanningReason,
} from "@market-runs/domain";
import {
  PackagingSnapshotSchema,
  type Cart,
  type LogisticsRoute,
  type LogisticsRouteStop,
  type PaymentHoldView,
  type RunnerContract,
} from "@market-runs/proto";
import {
  planProposedRunnerRoute,
  ProposedRouteUnavailableError,
  type LogisticsRouteCache,
  type LogisticsWaypoint,
  type ProposedLogisticsRoute,
} from "./route-planner.js";
import {
  CheckoutError,
  type CheckoutCartPathSnapshot,
  type CheckoutDestination,
  type CheckoutPlanningContext,
  type CheckoutPoint,
  type CheckoutQuoteSnapshot,
  type CheckoutRoute,
  type CheckoutRepository,
  type StoredCheckoutQuote,
} from "./checkout-repository.js";

export const CHECKOUT_QUOTE_TTL_MS = 5 * 60_000;

export type CheckoutDestinationInput =
  | { mode: "collection"; collectionPointId: string; instructions?: string | undefined }
  | {
      mode: "home";
      address: string;
      plusCode?: string | undefined;
      instructions?: string | undefined;
      location: { latitude: number; longitude: number };
    };

export interface CheckoutQuoteRequest {
  cartId: string;
  destination: CheckoutDestinationInput;
  deliveryGroupId?: string | undefined;
}

export interface DeliveryOptionsRequest {
  cartId: string;
  home?: Omit<Extract<CheckoutDestinationInput, { mode: "home" }>, "mode"> | undefined;
}

interface BuyerDeliveryEstimateBase {
  goodsKobo: number;
  deliveryKobo: number;
  totalKobo: number;
  estimateExpiresAt: number;
}

export type BuyerDeliveryOption =
  | (BuyerDeliveryEstimateBase & {
      kind: "collection";
      collectionPoint: {
        id: string;
        name: string;
        location: { latitude: number; longitude: number };
        collectionHours: Record<string, unknown>;
        instructions?: string;
      };
    })
  | (BuyerDeliveryEstimateBase & { kind: "home" });

export interface BuyerDeliveryOptions {
  cartId: string;
  quoteRequired: true;
  options: BuyerDeliveryOption[];
  unavailableCount: number;
}

export interface CheckoutRequest {
  cartId: string;
  quoteId: string;
  paymentRefs: string[];
}

export interface BuyerCheckoutQuote {
  quoteId: string;
  cartId: string;
  deliveryGroupId: string;
  goodsKobo: number;
  deliveryKobo: number;
  totalKobo: number;
  expiresAt: number;
}

export interface BuyerCheckoutConfirmation {
  deliveryGroupId: string;
  status: "confirmed";
  goodsKobo: number;
  deliveryKobo: number;
  totalKobo: number;
}

export interface FulfillmentCheckoutFinalization {
  cartId: string;
  buyerId: string;
  quoteId: string;
  deliveryGroupId: string;
  planId: string;
  paymentRefs: string[];
  goodsKobo: number;
  deliveryKobo: number;
  totalKobo: number;
  durableCommittedAt: number;
}

export interface CheckoutCartStore {
  read(cartId: string): Promise<Cart>;
  finalize(request: FulfillmentCheckoutFinalization): Promise<{ cartId: string; status: "finalized"; finalizedAt: number }>;
}

export interface CheckoutPayments {
  verifyHold(paymentRef: string): Promise<PaymentHoldView>;
  bindHold(paymentRef: string, input: { cartId: string; deliveryGroupId: string; planId: string }): Promise<void>;
}

export interface FulfillmentCheckoutServiceOptions {
  repository: CheckoutRepository;
  carts: CheckoutCartStore;
  payments: CheckoutPayments;
  routeCache: LogisticsRouteCache;
  osrmBaseUrl: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  id?: () => string;
  quoteTtlMs?: number;
}

function operational(point: CheckoutPoint, now: number): boolean {
  return point.operationalState === "active" && point.verification === "verified" &&
    (point.verificationDueAt === null || point.verificationDueAt > now);
}

function approximateCoordinate(value: number): number {
  return Math.round(value * 1_000) / 1_000;
}

function serviceDay(now: number): string {
  return new Date(now + 60 * 60_000).toISOString().slice(0, 10);
}

function bindingKey(cartId: string): string {
  return `fulfillment-cart:${cartId}`;
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function sameDestination(left: CheckoutDestination, right: CheckoutDestination): boolean {
  if (left.mode !== right.mode || left.address !== right.address || left.instructions !== right.instructions) return false;
  if (left.mode === "collection" && right.mode === "collection") return left.collectionPointId === right.collectionPointId;
  if (left.mode === "home" && right.mode === "home") {
    return left.plusCode === right.plusCode && left.location.latitude === right.location.latitude && left.location.longitude === right.location.longitude;
  }
  return false;
}

function cartFingerprint(cart: Cart): string {
  return JSON.stringify({
    id: cart.id,
    market: cart.market,
    buyerId: cart.buyerId,
    deadline: cart.deadline,
    status: cart.status,
    paymentStatus: cart.paymentStatus,
    products: cart.products,
  });
}

function publicQuote(quote: StoredCheckoutQuote): BuyerCheckoutQuote {
  return {
    quoteId: quote.quoteId,
    cartId: quote.cartId,
    deliveryGroupId: quote.deliveryGroupId,
    goodsKobo: quote.goodsKobo,
    deliveryKobo: quote.deliveryKobo,
    totalKobo: quote.totalKobo,
    expiresAt: quote.expiresAt,
  };
}

function confirmation(quote: StoredCheckoutQuote): BuyerCheckoutConfirmation {
  return {
    deliveryGroupId: quote.deliveryGroupId,
    status: "confirmed",
    goodsKobo: quote.goodsKobo,
    deliveryKobo: quote.deliveryKobo,
    totalKobo: quote.totalKobo,
  };
}

function geoRoute(route: ProposedLogisticsRoute): LogisticsRoute["geometry"] {
  return {
    type: "LineString",
    coordinates: route.geometry.map((point) => [point.longitude, point.latitude]),
  };
}

function routeSnapshot(input: {
  id: string;
  version?: number;
  leg: "first-mile" | "second-mile" | "last-mile";
  route: ProposedLogisticsRoute;
  origin: LogisticsWaypoint & { kind: LogisticsRouteStop["kind"]; pointId?: string };
  stops: Array<LogisticsWaypoint & {
    kind: LogisticsRouteStop["kind"];
    pointId?: string;
    deliveryGroupId?: string;
    instructions?: string;
  }>;
  destinationPointId?: string;
}): LogisticsRoute {
  const byId = new Map(input.stops.map((stop) => [stop.id, stop]));
  const originStop: LogisticsRouteStop = {
    id: input.origin.id,
    sequence: 1,
    kind: input.origin.kind,
    ...(input.origin.pointId ? { pointId: input.origin.pointId } : {}),
    location: input.origin.location,
  };
  const orderedStops = input.route.orderedStopIds.map((id, index): LogisticsRouteStop => {
    const stop = byId.get(id);
    if (!stop) throw new ProposedRouteUnavailableError("OSRM returned an unknown route stop");
    return {
      id: stop.id,
      sequence: index + 2,
      kind: stop.kind,
      ...(stop.pointId ? { pointId: stop.pointId } : {}),
      ...(stop.deliveryGroupId ? { deliveryGroupId: stop.deliveryGroupId } : {}),
      ...(stop.instructions ? { instructions: stop.instructions } : {}),
      location: stop.location,
    };
  });
  return {
    id: input.id,
    version: input.version ?? 1,
    leg: input.leg,
    originPointId: input.origin.id,
    ...(input.destinationPointId ? { destinationPointId: input.destinationPointId } : {}),
    geometry: geoRoute(input.route),
    distanceMeters: input.route.distanceMeters,
    durationMs: input.route.durationMs,
    stops: [originStop, ...orderedStops],
    active: true,
  };
}

export class FulfillmentCheckoutService {
  private readonly now: () => number;
  private readonly id: () => string;
  private readonly quoteTtlMs: number;

  constructor(private readonly options: FulfillmentCheckoutServiceOptions) {
    this.now = options.now ?? Date.now;
    this.id = options.id ?? (() => crypto.randomUUID());
    this.quoteTtlMs = options.quoteTtlMs ?? CHECKOUT_QUOTE_TTL_MS;
  }

  async quote(buyerId: string, input: CheckoutQuoteRequest): Promise<BuyerCheckoutQuote> {
    return publicQuote(await this.createQuote(buyerId, input, true));
  }

  async deliveryOptions(buyerId: string, input: DeliveryOptionsRequest): Promise<BuyerDeliveryOptions> {
    const now = this.now();
    const prior = await this.options.repository.quoteByCart(input.cartId);
    if (prior && prior.status !== "quoted") {
      throw new CheckoutError(409, "checkout-already-committed", "A paid Cart cannot receive new delivery estimates");
    }
    const live = await this.liveCart(buyerId, input.cartId, now);
    this.productSnapshots(live);
    const context = await this.options.repository.planningContext(live.market, now, live.id);
    const preloaded = { now, live, context };
    const options: BuyerDeliveryOption[] = [];
    let unavailableCount = 0;
    const collectionPoints = context.points.filter((point) =>
      point.kind === "consolidation" && point.marketIds.includes(live.market) && operational(point, now)
    );
    for (const point of collectionPoints) {
      try {
        const estimate = await this.createQuote(buyerId, {
          cartId: live.id,
          destination: { mode: "collection", collectionPointId: point.id },
        }, false, preloaded);
        options.push({
          kind: "collection",
          collectionPoint: {
            id: point.id,
            name: point.name,
            location: {
              latitude: approximateCoordinate(point.location.latitude),
              longitude: approximateCoordinate(point.location.longitude),
            },
            collectionHours: point.collectionHours ?? {},
            ...(point.collectionInstructions ? { instructions: point.collectionInstructions } : {}),
          },
          goodsKobo: estimate.goodsKobo,
          deliveryKobo: estimate.deliveryKobo,
          totalKobo: estimate.totalKobo,
          estimateExpiresAt: estimate.expiresAt,
        });
      } catch {
        unavailableCount += 1;
      }
    }
    if (input.home) {
      try {
        const estimate = await this.createQuote(buyerId, {
          cartId: live.id,
          destination: { mode: "home", ...input.home },
        }, false, preloaded);
        options.push({
          kind: "home",
          goodsKobo: estimate.goodsKobo,
          deliveryKobo: estimate.deliveryKobo,
          totalKobo: estimate.totalKobo,
          estimateExpiresAt: estimate.expiresAt,
        });
      } catch {
        unavailableCount += 1;
      }
    }
    return { cartId: live.id, quoteRequired: true, options, unavailableCount };
  }

  private async createQuote(
    buyerId: string,
    input: CheckoutQuoteRequest,
    persist: boolean,
    preloaded?: { now: number; live: Cart; context: CheckoutPlanningContext },
  ): Promise<StoredCheckoutQuote> {
    const now = preloaded?.now ?? this.now();
    if (!preloaded) {
      const prior = await this.options.repository.quoteByCart(input.cartId);
      if (prior && prior.status !== "quoted") {
        throw new CheckoutError(409, "checkout-already-committed", "A paid Cart cannot receive a replacement quote");
      }
    }
    const live = preloaded?.live ?? await this.liveCart(buyerId, input.cartId, now);
    const products = this.productSnapshots(live);
    const context = preloaded?.context ?? await this.options.repository.planningContext(live.market, now, live.id);
    const market = context.markets.find((candidate) => candidate.id === live.market);
    if (!market) throw new CheckoutError(409, "market-unavailable", "The Cart Market is not active");
    const group = input.deliveryGroupId ? await this.options.repository.deliveryGroup(input.deliveryGroupId) : null;
    if (input.deliveryGroupId && !group) throw new CheckoutError(404, "delivery-group-not-found", "Delivery Group not found");
    const day = serviceDay(now);
    if (group && (group.buyerId !== buyerId || group.lockedAt !== null || group.serviceDay !== day)) {
      throw new CheckoutError(409, "group-join-refused", "A group join requires the same Buyer and unlocked service day");
    }

    const destination = this.destination(input.destination, context, now);
    if (group && !sameDestination(group.destination, destination)) {
      throw new CheckoutError(409, "group-destination-mismatch", "A group join requires the same destination and delivery mode");
    }
    const deliveryGroupId = group?.id ?? `group:${live.id}`;
    const planId = group?.planId ?? `plan:${live.id}`;
    const bagCount = products.reduce((sum, product) => sum + product.packaging.bagCount, 0);
    const declaredBagVolumeCm3 = products.reduce((sum, product) => sum +
      product.packaging.lengthCm * product.packaging.widthCm * product.packaging.heightCm * product.packaging.bagCount, 0);
    const referenceWeightKg = products.reduce((sum, product) => sum + product.packaging.referenceWeightKg * product.packaging.bagCount, 0);
    const runnerPickupStoreIds = unique(products.filter((product) => product.fulfillment === "runner-pickup").map((product) => product.storeId));
    const selfSubmissionStoreIds = unique(products.filter((product) => product.fulfillment === "seller-self-submit").map((product) => product.storeId));
    const sortations = context.points.filter((point) =>
      point.kind === "sortation" && point.marketIds.includes(live.market) && operational(point, now) &&
      (context.usedBagsByPoint[point.id] ?? 0) + bagCount <= point.bagCapacity
    );
    const consolidations = context.points.filter((point) =>
      point.kind === "consolidation" && operational(point, now) &&
      (group ? point.id === group.consolidationPointId : point.marketIds.includes(live.market)) &&
      (input.destination.mode === "collection" ? point.id === input.destination.collectionPointId : true) &&
      (context.usedBagsByPoint[point.id] ?? 0) + bagCount <= point.bagCapacity
    );
    if (sortations.length === 0 || consolidations.length === 0) {
      throw new CheckoutError(422, "manual-quote-required", "Declared Bags require manual capacity review", { reason: "bag-capacity" });
    }

    const bags = products.map((product) => ({
      category: {
        id: product.packaging.bagCategoryId,
        name: product.packaging.bagCategoryId,
        version: product.packaging.bagCategoryVersion,
        lengthCm: product.packaging.lengthCm,
        widthCm: product.packaging.widthCm,
        heightCm: product.packaging.heightCm,
        maxWeightKg: product.packaging.maxWeightKg,
        referenceWeightKg: product.packaging.referenceWeightKg,
        svgRef: product.packaging.svgRef,
        active: true,
      },
      quantity: product.packaging.bagCount,
    }));
    const firstContracts = this.eligibleContracts(context, "first-mile");
    const secondContracts = this.eligibleContracts(context, "second-mile")
      .filter((contract): contract is Extract<RunnerContract, { leg: "second-mile" }> => contract.leg === "second-mile");
    const lastContracts = this.eligibleContracts(context, "last-mile");
    const firstFee = runnerPickupStoreIds.length === 0 ? 0 : this.singleFirstMileFee(firstContracts);
    if (secondContracts.length === 0) {
      throw new CheckoutError(409, "runner-rate-unavailable", "Second-Mile pricing requires an eligible active Runner contract");
    }
    const standaloneLastMileAllocated = destination.mode === "home" && !group;
    const lastFloorRate = standaloneLastMileAllocated ? this.singleLastMileFloorRate(lastContracts) : null;
    const stores = new Map(context.stores.map((store) => [store.id, store]));
    const points = new Map(context.points.map((point) => [point.id, point]));
    const routes = new Map(context.routes.map((route) => [`${route.id}:${route.version}`, route]));
    const network = this.logisticsNetwork({
      cart: live,
      context,
      sortations,
      referenceWeightKg,
      firstMileTransportKobo: runnerPickupStoreIds.length * firstFee,
      secondContracts,
      now,
    });
    const candidates: StoredCheckoutQuote[] = [];
    const rejectionReasons: LogisticsPlanningReason[] = [];
    let lastCandidateError: unknown = null;

    for (const sortation of sortations) {
      for (const consolidation of consolidations) {
        const routePlan = planCartLogisticsRoute({
          ...network,
          cart: {
            cartId: live.id,
            buyerId,
            paymentStatus: "paid",
            originMarketId: live.market,
            sortationPointId: sortation.id,
            bagCount,
            bagVolumeCm3: declaredBagVolumeCm3,
            referenceWeightKg,
          },
          finalConsolidationPointId: consolidation.id,
          now,
        });
        if (routePlan.status === "no-path") {
          rejectionReasons.push(...routePlan.reasons);
          continue;
        }
        try {
          const planned = await this.planCandidate({
            cart: live,
            deliveryGroupId,
            routePlan,
            runnerPickupStoreIds,
            stores,
            points,
            routes,
            consolidation,
            destination,
            includeStandaloneLastMile: standaloneLastMileAllocated,
            firstMileTransportKobo: runnerPickupStoreIds.length * firstFee,
            firstMileHandlingKobo: bagCount * market.sortationPerBagKobo,
            referenceWeightKg,
            secondContracts,
            now,
          });
          const durationMs = planned.cartPath.totalEstimatedDurationMs + (planned.standaloneLastMileRoute?.durationMs ?? 0);
          if (now + durationMs + market.bufferMs >= market.cutoffAt) {
            throw new CheckoutError(409, "market-cutoff-unavailable", "The routed work cannot complete before the Market cutoff");
          }
          const lastMileStandalone: FloorRateInputs = lastFloorRate && planned.standaloneLastMileRoute ? {
            ...lastFloorRate,
            distanceMeters: planned.standaloneLastMileRoute.distanceMeters,
            estimatedDurationMs: planned.standaloneLastMileRoute.durationMs,
          } : { distanceMeters: 0, estimatedDurationMs: 0, baseKobo: 0, perKilometerKobo: 0, perMinuteKobo: 0 };
          const transferCount = planned.cartPath.secondMileLegs.filter((leg) => leg.kind === "sortation-transfer").length;
          const pricingInput = {
            bags,
            firstMile: { consignmentCount: runnerPickupStoreIds.length, fixedFeePerConsignmentKobo: firstFee },
            sortationPerBagKobo: market.sortationPerBagKobo * (transferCount + 1),
            secondMile: {
              routeKm: planned.cartPath.secondMileLegs.reduce((sum, leg) => sum + leg.route.distanceMeters, 0) / 1_000,
              contracts: secondContracts,
            },
            storage: {
              dailyRentKobo: consolidation.dailyRentKobo,
              minimumKobo: consolidation.minimumStorageKobo,
              usableVolumeCm3: consolidation.usableVolumeCm3,
              margin: consolidation.storageMargin,
            },
            lastMileStandalone,
            deliveryMargin: market.deliveryMargin,
          };
          const pricing = this.pathPricing(quoteCartFulfillment(pricingInput), pricingInput, planned.cartPath);
          const expiresAt = Math.min(now + this.quoteTtlMs, live.deadline, market.cutoffAt);
          if (expiresAt <= now) throw new CheckoutError(409, "quote-expired", "The Cart or Market cutoff leaves no quote validity window");
          const snapshot: CheckoutQuoteSnapshot = {
            cartFingerprint: cartFingerprint(live),
            bagCount,
            declaredBagVolumeCm3: pricing.storage.declaredBagVolumeCm3,
            products,
            bags,
            runnerPickupStoreIds,
            selfSubmissionStoreIds,
            sortationPoint: sortation,
            consolidationPoint: consolidation,
            reservedPointIds: routePlan.pointIds.filter((pointId) => pointId !== live.market),
            cutoffAt: market.cutoffAt,
            pricingInput,
            pricing,
            ...planned,
            standaloneLastMileAllocated,
            categoryVersions: [...new Map(products.map((product) => [
              `${product.packaging.bagCategoryId}:${product.packaging.bagCategoryVersion}`,
              { bagCategoryId: product.packaging.bagCategoryId, version: product.packaging.bagCategoryVersion },
            ])).values()],
            runnerContractIds: unique([
              ...(runnerPickupStoreIds.length > 0 ? firstContracts.map((contract) => contract.id) : []),
              ...secondContracts.map((contract) => contract.id),
              ...(standaloneLastMileAllocated ? lastContracts.map((contract) => contract.id) : []),
            ]),
          };
          const goodsKobo = live.products.reduce((sum, product) => sum + product.priceKobo, 0);
          candidates.push({
            quoteId: this.id(),
            cartId: live.id,
            buyerId,
            marketId: live.market,
            deliveryGroupId,
            planId,
            serviceDay: day,
            destination,
            goodsKobo,
            deliveryKobo: pricing.totalKobo,
            totalKobo: goodsKobo + pricing.totalKobo,
            createdAt: now,
            expiresAt,
            status: "quoted",
            paymentRefs: [],
            snapshot,
          });
        } catch (error) {
          if (!(error instanceof ProposedRouteUnavailableError) &&
              !(error instanceof CheckoutError && error.code === "market-cutoff-unavailable")) throw error;
          lastCandidateError = error;
        }
      }
    }
    candidates.sort((left, right) => left.deliveryKobo - right.deliveryKobo ||
      left.snapshot.cartPath.totalEstimatedDurationMs - right.snapshot.cartPath.totalEstimatedDurationMs ||
      left.snapshot.cartPath.edgeIds.join(",").localeCompare(right.snapshot.cartPath.edgeIds.join(",")));
    const selected = candidates[0];
    if (selected) {
      if (persist) await this.options.repository.saveQuote(selected);
      return selected;
    }
    if (lastCandidateError instanceof CheckoutError) throw lastCandidateError;
    if (lastCandidateError instanceof ProposedRouteUnavailableError) {
      throw new CheckoutError(503, "route-unavailable", "No current trustworthy OSRM route is available; no instant quote was issued", {
        cause: lastCandidateError instanceof Error ? lastCandidateError.message : undefined,
        reasons: rejectionReasons,
      });
    }
    throw new CheckoutError(422, "no-feasible-path", "No feasible directed Cart Path reaches an eligible Consolidation Point", {
      reasons: rejectionReasons,
    });
  }

  async checkout(buyerId: string, input: CheckoutRequest): Promise<BuyerCheckoutConfirmation> {
    const quote = await this.options.repository.quoteByCart(input.cartId);
    if (!quote || quote.quoteId !== input.quoteId || quote.buyerId !== buyerId) {
      throw new CheckoutError(409, "quote-mismatch", "The quote does not match this Cart and Buyer");
    }
    const paymentRefs = unique(input.paymentRefs);
    if (paymentRefs.length !== input.paymentRefs.length || paymentRefs.length === 0) {
      throw new CheckoutError(400, "invalid-payment-references", "Checkout requires distinct payment references");
    }
    if (quote.status === "finalized") {
      this.assertSamePaymentRefs(quote.paymentRefs, paymentRefs);
      return confirmation(quote);
    }
    if (quote.status === "committed") this.assertSamePaymentRefs(quote.paymentRefs, paymentRefs);
    const now = this.now();
    if (quote.status === "quoted") {
      if (quote.expiresAt <= now) throw new CheckoutError(409, "quote-expired", "The quote expired; request a fresh quote");
      const live = await this.liveCart(buyerId, input.cartId, now);
      if (cartFingerprint(live) !== quote.snapshot.cartFingerprint) {
        throw new CheckoutError(409, "quote-mismatch", "The live Cart changed after quoting; request a fresh quote");
      }
    }

    const holds: PaymentHoldView[] = [];
    let heldKobo = 0;
    for (const paymentRef of paymentRefs) {
      const hold = await this.options.payments.verifyHold(paymentRef);
      if (hold.status !== "held") throw new CheckoutError(409, "payment-hold-not-held", "Checkout requires a server-confirmed held hold");
      if (hold.txRef !== paymentRef || hold.cartId !== quote.cartId || hold.buyerId !== buyerId) {
        throw new CheckoutError(409, "payment-hold-mismatch", "The hold belongs to a different Cart or Buyer");
      }
      if (hold.runId !== null && hold.runId !== bindingKey(quote.cartId)) {
        throw new CheckoutError(409, "payment-hold-mismatch", "The hold is bound to another fulfillment aggregate");
      }
      holds.push(hold);
      heldKobo += hold.amountKobo;
    }
    if (heldKobo < quote.totalKobo) {
      throw new CheckoutError(409, "payment-hold-insufficient", "The confirmed holds do not cover goods and the full Delivery Quote", {
        heldKobo,
        requiredKobo: quote.totalKobo,
        shortfallKobo: quote.totalKobo - heldKobo,
      });
    }

    const committedAt = this.now();
    if (quote.status === "quoted") {
      await this.options.repository.commit({
        quote,
        paymentRefs,
        holds: holds.map((hold) => ({ paymentRef: hold.txRef, amountKobo: hold.amountKobo })),
        now: committedAt,
      });
    }
    for (const hold of holds) {
      if (hold.runId === bindingKey(quote.cartId)) continue;
      await this.options.payments.bindHold(hold.txRef, {
        cartId: quote.cartId,
        deliveryGroupId: quote.deliveryGroupId,
        planId: quote.planId,
      });
    }
    const finalized = await this.options.carts.finalize({
      cartId: quote.cartId,
      buyerId,
      quoteId: quote.quoteId,
      deliveryGroupId: quote.deliveryGroupId,
      planId: quote.planId,
      paymentRefs,
      goodsKobo: quote.goodsKobo,
      deliveryKobo: quote.deliveryKobo,
      totalKobo: quote.totalKobo,
      durableCommittedAt: committedAt,
    });
    if (finalized.cartId !== quote.cartId || finalized.status !== "finalized") {
      throw new CheckoutError(502, "bad-cart-finalization", "CartDO returned an invalid finalization receipt");
    }
    await this.options.repository.markFinalized(quote.cartId, finalized.finalizedAt);
    return confirmation(quote);
  }

  private async liveCart(buyerId: string, cartId: string, now: number): Promise<Cart> {
    const cart = await this.options.carts.read(cartId);
    if (cart.id !== cartId || cart.buyerId !== buyerId) throw new CheckoutError(403, "cart-forbidden", "The Cart belongs to another Buyer");
    if (cart.status !== "open" || (cart.paymentStatus !== undefined && cart.paymentStatus !== "unpaid")) {
      throw new CheckoutError(409, "cart-not-open", "Only an open unpaid Cart can be quoted or checked out");
    }
    if (cart.products.length === 0 || cart.deadline <= now) throw new CheckoutError(409, "cart-deadline", "The Cart is empty or its deadline elapsed");
    return cart;
  }

  private productSnapshots(cart: Cart) {
    return cart.products.map((product) => {
      if (product.status !== "accepted" || !product.packaging || !product.fulfillment || !product.sellerListingId || !product.storeId ||
          product.bagCategoryId !== product.packaging.bagCategoryId || product.bagCount !== product.packaging.bagCount) {
        throw new CheckoutError(409, "packaging-required", `Product ${product.id} requires complete packaging, Listing, Store, and submission method snapshots`);
      }
      return {
        productId: product.id,
        sellerListingId: product.sellerListingId,
        storeId: product.storeId,
        fulfillment: product.fulfillment,
        packaging: PackagingSnapshotSchema.parse(product.packaging),
        acceptedAt: cart.firstAcceptedAt,
      };
    });
  }

  private destination(input: CheckoutDestinationInput, context: CheckoutPlanningContext, now: number): CheckoutDestination {
    if (input.mode === "home") return {
      mode: "home",
      address: input.address,
      ...(input.plusCode ? { plusCode: input.plusCode } : {}),
      ...(input.instructions ? { instructions: input.instructions } : {}),
      location: input.location,
    };
    const point = context.points.find((candidate) => candidate.id === input.collectionPointId && candidate.kind === "consolidation");
    if (!point || !operational(point, now)) throw new CheckoutError(409, "collection-point-unavailable", "Collection requires an operational verified Consolidation Point");
    return {
      mode: "collection",
      collectionPointId: point.id,
      address: point.name,
      ...(input.instructions ? { instructions: input.instructions } : {}),
    };
  }

  private eligibleContracts(context: CheckoutPlanningContext, leg: RunnerContract["leg"]): RunnerContract[] {
    const policy = context.dispatchPolicies.find((candidate) => candidate.leg === leg && candidate.active);
    if (!policy) return [];
    return context.contracts.filter((contract) => contract.leg === leg && contract.active &&
      (contract.channel === "internal" || (contract.channel === "gig" && policy.gigEnabled)));
  }

  private singleFirstMileFee(contracts: RunnerContract[]): number {
    const values = unique(contracts.filter((contract) => contract.leg === "first-mile").map((contract) => contract.fixedConsignmentFeeKobo));
    if (values.length !== 1) throw new CheckoutError(409, "runner-rate-unavailable", "First-Mile pricing requires one consistent active fixed Consignment Fee");
    return values[0]!;
  }

  private singleLastMileFloorRate(contracts: RunnerContract[]): Omit<FloorRateInputs, "distanceMeters" | "estimatedDurationMs"> {
    const values = unique(contracts.filter((contract) => contract.leg === "last-mile").map((contract) => JSON.stringify(contract.floorRate)));
    if (values.length !== 1) throw new CheckoutError(409, "runner-rate-unavailable", "Last-Mile pricing requires one consistent active Floor Rate configuration");
    return JSON.parse(values[0]!) as Omit<FloorRateInputs, "distanceMeters" | "estimatedDurationMs">;
  }

  private async plan(input: { origin: LogisticsWaypoint; stops: LogisticsWaypoint[]; now: number }): Promise<ProposedLogisticsRoute> {
    return planProposedRunnerRoute({
      baseUrl: this.options.osrmBaseUrl,
      origin: input.origin,
      stops: input.stops,
      cache: this.options.routeCache,
      now: input.now,
      ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
    });
  }

  private logisticsNetwork(input: {
    cart: Cart;
    context: CheckoutPlanningContext;
    sortations: CheckoutPoint[];
    referenceWeightKg: number;
    firstMileTransportKobo: number;
    secondContracts: Array<Extract<RunnerContract, { leg: "second-mile" }>>;
    now: number;
  }): LogisticsNetwork {
    const market = input.context.markets.find((candidate) => candidate.id === input.cart.market)!;
    const points: LogisticsNetwork["points"] = [{
      id: input.cart.market,
      kind: "market",
      operational: true,
      verified: true,
      verificationDueAt: null,
      capacityBags: Number.MAX_SAFE_INTEGER,
      occupiedBags: 0,
      cutoffAt: market.cutoffAt,
      receivingHours: [],
    }, ...input.context.points.map((point) => ({
      id: point.id,
      kind: point.kind,
      operational: point.operationalState === "active",
      verified: point.verification === "verified",
      verificationDueAt: point.verificationDueAt,
      capacityBags: point.bagCapacity,
      occupiedBags: input.context.usedBagsByPoint[point.id] ?? 0,
      cutoffAt: point.cutoffAt ?? market.cutoffAt,
      receivingHours: point.receivingHours ?? [],
    }))];
    const rateSnapshotId = `second-mile-rate:${input.secondContracts.map((contract) => contract.id).sort().join(",")}`;
    const firstMileEdges: LogisticsNetworkEdge[] = input.sortations.map((sortation) => ({
      id: `first-mile:${input.cart.market}:${sortation.id}`,
      version: 1,
      kind: "first-mile",
      originPointId: input.cart.market,
      destinationPointId: sortation.id,
      osrmDistanceMeters: 0,
      osrmDurationMs: 0,
      transportEstimateKobo: input.firstMileTransportKobo,
      rateSnapshot: {
        id: `first-mile-rate:${input.cart.market}`,
        version: 1,
        handlingPerBagKobo: market.sortationPerBagKobo,
      },
      active: true,
    }));
    const currentRoutes = new Map<string, CheckoutRoute>();
    for (const route of input.context.routes) {
      const current = currentRoutes.get(route.id);
      if (!current || route.active || !current.active && route.version > current.version) currentRoutes.set(route.id, route);
    }
    const secondMileEdges = [...currentRoutes.values()].map((route): LogisticsNetworkEdge => {
      const destination = input.context.points.find((point) => point.id === route.destinationPointId);
      let transportEstimateKobo = 0;
      try {
        transportEstimateKobo = estimateSecondMile({
          bags: [{ category: {
            id: "routing-weight",
            name: "routing-weight",
            version: 1,
            lengthCm: 1,
            widthCm: 1,
            heightCm: 1,
            maxWeightKg: input.referenceWeightKg,
            referenceWeightKg: input.referenceWeightKg,
            svgRef: "routing-weight",
            active: true,
          }, quantity: 1 }],
          routeKm: route.distanceMeters / 1_000,
          contracts: input.secondContracts,
        }).amountKobo;
      } catch {
        transportEstimateKobo = 0;
      }
      return {
        id: route.id,
        version: route.version,
        kind: destination?.kind === "consolidation" ? "consolidation-route" : "sortation-transfer",
        originPointId: route.originPointId,
        destinationPointId: route.destinationPointId,
        osrmDistanceMeters: route.distanceMeters,
        osrmDurationMs: route.durationMs,
        transportEstimateKobo,
        rateSnapshot: {
          id: rateSnapshotId,
          version: 1,
          handlingPerBagKobo: destination?.kind === "sortation" ? market.sortationPerBagKobo : 0,
        },
        active: route.active && route.distanceMeters > 0 && transportEstimateKobo >= 0,
      };
    });
    return { points, edges: [...firstMileEdges, ...secondMileEdges] };
  }

  private pathPricing(
    base: CartFulfillmentQuote,
    input: CheckoutQuoteSnapshot["pricingInput"],
    path: CheckoutCartPathSnapshot,
  ): CartFulfillmentQuote {
    const secondMileKobo = path.secondMileLegs.reduce((sum, leg) => sum + leg.transportEstimateKobo, 0);
    const subtotal = BigInt(base.charges.firstMileKobo) + BigInt(base.charges.sortationKobo) + BigInt(secondMileKobo) +
      BigInt(base.charges.storageKobo) + BigInt(base.charges.lastMileStandaloneKobo);
    const deliveryMarginKobo = input.deliveryMargin.fixedKobo +
      Number((subtotal * BigInt(input.deliveryMargin.bps) + 9_999n) / 10_000n);
    return {
      ...base,
      charges: { ...base.charges, secondMileKobo, deliveryMarginKobo },
      secondMile: { ...base.secondMile, amountKobo: secondMileKobo },
      totalKobo: Number(subtotal) + deliveryMarginKobo,
    };
  }

  private async planCandidate(input: {
    cart: Cart;
    deliveryGroupId: string;
    routePlan: Extract<LogisticsCartRoutePlan, { status: "planned" }>;
    runnerPickupStoreIds: string[];
    stores: Map<string, CheckoutPlanningContext["stores"][number]>;
    points: Map<string, CheckoutPoint>;
    routes: Map<string, CheckoutRoute>;
    consolidation: CheckoutPoint;
    destination: CheckoutDestination;
    includeStandaloneLastMile: boolean;
    firstMileTransportKobo: number;
    firstMileHandlingKobo: number;
    referenceWeightKg: number;
    secondContracts: Array<Extract<RunnerContract, { leg: "second-mile" }>>;
    now: number;
  }): Promise<Pick<CheckoutQuoteSnapshot, "firstMileRoute" | "secondMileRoute" | "cartPath" | "standaloneLastMileRoute">> {
    const sortation = input.points.get(input.routePlan.firstMileSortationPointId)!;
    let firstMileRoute: LogisticsRoute | null = null;
    if (input.runnerPickupStoreIds.length > 0) {
      const pickupStops = input.runnerPickupStoreIds.map((storeId) => {
        const store = input.stores.get(storeId);
        if (!store || store.marketId !== input.cart.market || !Number.isFinite(store.location.latitude) || !Number.isFinite(store.location.longitude)) {
          throw new CheckoutError(409, "pickup-location-unresolved", `Store ${storeId} has no resolved Pickup Location in the Cart Market`);
        }
        return { id: storeId, location: store.location, kind: "pickup" as const };
      });
      const [origin, ...remaining] = pickupStops;
      const route = await this.plan({
        origin: origin!,
        stops: [...remaining, { id: sortation.id, location: sortation.location }],
        now: input.now,
      });
      firstMileRoute = routeSnapshot({
        id: `route:first:${input.cart.id}`,
        leg: "first-mile",
        route,
        origin: origin!,
        stops: [...remaining, { id: sortation.id, location: sortation.location, kind: "sortation" as const, pointId: sortation.id }],
        destinationPointId: sortation.id,
      });
    }
    const secondMileLegs: CheckoutCartPathSnapshot["secondMileLegs"] = [];
    for (const leg of input.routePlan.transportLegs) {
      const routeRow = input.routes.get(`${leg.edgeId}:${leg.edgeVersion}`);
      const origin = input.points.get(leg.originPointId);
      const destination = input.points.get(leg.destinationPointId);
      if (!routeRow || !origin || !destination) throw new ProposedRouteUnavailableError("The selected Directed Route version is unavailable");
      const route = await this.plan({
        origin: { id: origin.id, location: origin.location },
        stops: [{ id: destination.id, location: destination.location }],
        now: input.now,
      });
      const transportEstimateKobo = estimateSecondMile({
        bags: [{ category: {
          id: "routing-weight",
          name: "routing-weight",
          version: 1,
          lengthCm: 1,
          widthCm: 1,
          heightCm: 1,
          maxWeightKg: input.referenceWeightKg,
          referenceWeightKg: input.referenceWeightKg,
          svgRef: "routing-weight",
          active: true,
        }, quantity: 1 }],
        routeKm: route.distanceMeters / 1_000,
        contracts: input.secondContracts,
      }).amountKobo;
      secondMileLegs.push({
        ...leg,
        osrmDistanceMeters: route.distanceMeters,
        osrmDurationMs: route.durationMs,
        transportEstimateKobo,
        costKobo: transportEstimateKobo + leg.handlingKobo + leg.dwellPenaltyKobo + leg.riskPenaltyKobo,
        route: routeSnapshot({
          id: routeRow.id,
          version: routeRow.version,
          leg: "second-mile",
          route,
          origin: { id: origin.id, location: origin.location, kind: origin.kind, pointId: origin.id },
          stops: [{ id: destination.id, location: destination.location, kind: destination.kind, pointId: destination.id }],
          destinationPointId: destination.id,
        }),
      });
    }
    const cartPath: CheckoutCartPathSnapshot = {
      cartId: input.cart.id,
      originMarketId: input.cart.market,
      firstMileSortationPointId: sortation.id,
      finalConsolidationPointId: input.consolidation.id,
      pointIds: input.routePlan.pointIds,
      edgeIds: input.routePlan.edgeIds,
      maxHops: 4,
      totalEstimatedCostKobo: input.firstMileTransportKobo + input.firstMileHandlingKobo +
        secondMileLegs.reduce((sum, leg) => sum + leg.costKobo, 0),
      totalEstimatedDurationMs: (firstMileRoute?.durationMs ?? 0) + secondMileLegs.reduce((sum, leg) => sum + leg.osrmDurationMs, 0),
      firstMile: {
        edgeId: input.routePlan.edgeIds[0]!,
        edgeVersion: 1,
        transportEstimateKobo: input.firstMileTransportKobo,
        handlingKobo: input.firstMileHandlingKobo,
        route: firstMileRoute,
      },
      secondMileLegs,
      rateSnapshot: {
        id: secondMileLegs[0]?.rateSnapshotId ?? `second-mile-rate:${input.secondContracts.map((contract) => contract.id).sort().join(",")}`,
        version: secondMileLegs[0]?.rateSnapshotVersion ?? 1,
        runnerContractIds: input.secondContracts.map((contract) => contract.id),
      },
      reasons: [],
    };
    let standaloneLastMileRoute: LogisticsRoute | null = null;
    if (input.includeStandaloneLastMile && input.destination.mode === "home") {
      const delivery = { id: `delivery:${input.deliveryGroupId}`, location: input.destination.location };
      const last = await this.plan({
        origin: { id: input.consolidation.id, location: input.consolidation.location },
        stops: [delivery],
        now: input.now,
      });
      standaloneLastMileRoute = routeSnapshot({
        id: `route:last-standalone:${input.deliveryGroupId}`,
        leg: "last-mile",
        route: last,
        origin: { id: input.consolidation.id, location: input.consolidation.location, kind: "consolidation", pointId: input.consolidation.id },
        stops: [{
          ...delivery,
          kind: "delivery",
          deliveryGroupId: input.deliveryGroupId,
          ...(input.destination.instructions ? { instructions: input.destination.instructions } : {}),
        }],
      });
    }
    return { firstMileRoute, secondMileRoute: secondMileLegs.at(-1)!.route, cartPath, standaloneLastMileRoute };
  }

  private assertSamePaymentRefs(expected: string[], actual: string[]): void {
    if (expected.length !== actual.length || new Set(expected).size !== expected.length ||
        actual.some((reference) => !expected.includes(reference))) {
      throw new CheckoutError(409, "checkout-retry-mismatch", "A checkout retry must use the original payment references");
    }
  }
}
