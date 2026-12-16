import { EDGE_URL } from "./config";
import { ApiError, assertAuthenticatedWrite } from "./client";
import { participantHeaders } from "./participant";
import { clearSession, sessionHeaders } from "./auth";

export interface FulfillmentHomeInput {
  address: string;
  plusCode?: string;
  instructions?: string;
  location: {
    latitude: number;
    longitude: number;
  };
}

export type FulfillmentDestination =
  | {
      mode: "collection";
      collectionPointId: string;
      instructions?: string;
    }
  | ({ mode: "home" } & FulfillmentHomeInput);

export interface BuyerDeliveryEstimate {
  goodsKobo: number;
  deliveryKobo: number;
  totalKobo: number;
  estimateExpiresAt: number;
}

export type BuyerDeliveryOption = BuyerDeliveryEstimate & (
  | {
      kind: "collection";
      collectionPoint: {
        id: string;
        name: string;
        location: { latitude: number; longitude: number };
        collectionHours: Record<string, unknown>;
        instructions?: string;
      };
    }
  | { kind: "home" }
);

export interface BuyerDeliveryOptions {
  cartId: string;
  quoteRequired: true;
  options: BuyerDeliveryOption[];
  unavailableCount: number;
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

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], label: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`${label} contains a non-public or unknown field.`);
  }
}

function id(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 200) {
    throw new Error(`${label} must be a non-empty id.`);
  }
  return value;
}

function text(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
    throw new Error(`${label} must be non-empty text within its length limit.`);
  }
  return value;
}

function optionalText(value: unknown, label: string, maxLength: number): string | undefined {
  return value === undefined ? undefined : text(value, label, maxLength);
}

function integer(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer.`);
  }
  return value;
}

function location(value: unknown, label: string): { latitude: number; longitude: number } {
  const point = record(value, label);
  exactKeys(point, ["latitude", "longitude"], label);
  if (typeof point.latitude !== "number" || !Number.isFinite(point.latitude) || point.latitude < -90 || point.latitude > 90 ||
      typeof point.longitude !== "number" || !Number.isFinite(point.longitude) || point.longitude < -180 || point.longitude > 180) {
    throw new Error(`${label} must contain valid coordinates.`);
  }
  return { latitude: point.latitude, longitude: point.longitude };
}

function amounts(value: Record<string, unknown>, label: string): { goodsKobo: number; deliveryKobo: number; totalKobo: number } {
  const goodsKobo = integer(value.goodsKobo, `${label}.goodsKobo`);
  const deliveryKobo = integer(value.deliveryKobo, `${label}.deliveryKobo`);
  const totalKobo = integer(value.totalKobo, `${label}.totalKobo`);
  if (!Number.isSafeInteger(goodsKobo + deliveryKobo) || totalKobo !== goodsKobo + deliveryKobo) {
    throw new Error(`${label} has inconsistent public totals.`);
  }
  return { goodsKobo, deliveryKobo, totalKobo };
}

function estimates(value: Record<string, unknown>, label: string): BuyerDeliveryEstimate {
  return {
    ...amounts(value, label),
    estimateExpiresAt: integer(value.estimateExpiresAt, `${label}.estimateExpiresAt`),
  };
}

function deliveryOption(value: unknown, index: number): BuyerDeliveryOption {
  const label = `Delivery options response.options[${index}]`;
  const option = record(value, label);
  if (option.kind === "home") {
    exactKeys(option, ["kind", "goodsKobo", "deliveryKobo", "totalKobo", "estimateExpiresAt"], label);
    return { kind: "home", ...estimates(option, label) };
  }
  if (option.kind !== "collection") throw new Error(`${label}.kind is invalid.`);
  exactKeys(option, ["kind", "collectionPoint", "goodsKobo", "deliveryKobo", "totalKobo", "estimateExpiresAt"], label);
  const pointLabel = `${label}.collectionPoint`;
  const point = record(option.collectionPoint, pointLabel);
  exactKeys(point, ["id", "name", "location", "collectionHours", "instructions"], pointLabel);
  const hours = record(point.collectionHours, `${pointLabel}.collectionHours`);
  const instructions = optionalText(point.instructions, `${pointLabel}.instructions`, 2000);
  return {
    kind: "collection",
    ...estimates(option, label),
    collectionPoint: {
      id: id(point.id, `${pointLabel}.id`),
      name: text(point.name, `${pointLabel}.name`, 200),
      location: location(point.location, `${pointLabel}.location`),
      collectionHours: hours,
      ...(instructions === undefined ? {} : { instructions }),
    },
  };
}

export function parseBuyerDeliveryOptionsResponse(value: unknown): BuyerDeliveryOptions {
  const body = record(value, "Delivery options response");
  exactKeys(body, ["cartId", "quoteRequired", "options", "unavailableCount"], "Delivery options response");
  if (body.quoteRequired !== true) throw new Error("Delivery options response.quoteRequired must be true.");
  if (!Array.isArray(body.options)) throw new Error("Delivery options response.options must be an array.");
  return {
    cartId: id(body.cartId, "Delivery options response.cartId"),
    quoteRequired: true,
    options: body.options.map(deliveryOption),
    unavailableCount: integer(body.unavailableCount, "Delivery options response.unavailableCount"),
  };
}

export function parseBuyerCheckoutQuoteResponse(value: unknown): BuyerCheckoutQuote {
  const body = record(value, "Checkout quote response");
  exactKeys(body, ["quoteId", "cartId", "deliveryGroupId", "goodsKobo", "deliveryKobo", "totalKobo", "expiresAt"], "Checkout quote response");
  return {
    quoteId: id(body.quoteId, "Checkout quote response.quoteId"),
    cartId: id(body.cartId, "Checkout quote response.cartId"),
    deliveryGroupId: id(body.deliveryGroupId, "Checkout quote response.deliveryGroupId"),
    ...amounts(body, "Checkout quote response"),
    expiresAt: integer(body.expiresAt, "Checkout quote response.expiresAt"),
  };
}

export function parseBuyerCheckoutConfirmationResponse(value: unknown): BuyerCheckoutConfirmation {
  const body = record(value, "Checkout confirmation response");
  exactKeys(body, ["deliveryGroupId", "status", "goodsKobo", "deliveryKobo", "totalKobo"], "Checkout confirmation response");
  if (body.status !== "confirmed") throw new Error("Checkout confirmation response.status must be confirmed.");
  return {
    deliveryGroupId: id(body.deliveryGroupId, "Checkout confirmation response.deliveryGroupId"),
    status: "confirmed",
    ...amounts(body, "Checkout confirmation response"),
  };
}

async function fulfillmentRequest<T>(
  path: string,
  body: unknown,
  parse: (value: unknown) => T,
): Promise<T> {
  assertAuthenticatedWrite("POST");
  const authorization = sessionHeaders();
  const response = await fetch(`${EDGE_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authorization, ...participantHeaders() },
    body: JSON.stringify(body),
  });
  const responseBody: unknown = await response.json().catch(() => ({}));
  const details = typeof responseBody === "object" && responseBody !== null && !Array.isArray(responseBody)
    ? responseBody as Record<string, unknown>
    : {};
  if (!response.ok) {
    if (response.status === 401 && authorization.authorization) void clearSession();
    throw new ApiError(response.status, String(details.error ?? "unknown"), String(details.message ?? response.statusText), details);
  }
  try {
    return parse(responseBody);
  } catch (error) {
    throw new ApiError(
      502,
      "invalid-fulfillment-response",
      error instanceof Error ? error.message : String(error),
      details,
    );
  }
}

function homeBody(home: FulfillmentHomeInput): Record<string, unknown> {
  return {
    address: home.address,
    ...(home.plusCode === undefined ? {} : { plusCode: home.plusCode }),
    ...(home.instructions === undefined ? {} : { instructions: home.instructions }),
    location: { latitude: home.location.latitude, longitude: home.location.longitude },
  };
}

function destinationBody(destination: FulfillmentDestination): Record<string, unknown> {
  if (destination.mode === "home") return { mode: "home", ...homeBody(destination) };
  return {
    mode: "collection",
    collectionPointId: destination.collectionPointId,
    ...(destination.instructions === undefined ? {} : { instructions: destination.instructions }),
  };
}

export async function getFulfillmentDeliveryOptions(input: {
  cartId: string;
  home?: FulfillmentHomeInput;
}): Promise<BuyerDeliveryOptions> {
  const result = await fulfillmentRequest(
    "/fulfillment/delivery-options",
    { cartId: input.cartId, ...(input.home ? { home: homeBody(input.home) } : {}) },
    parseBuyerDeliveryOptionsResponse,
  );
  if (result.cartId !== input.cartId) {
    throw new ApiError(502, "invalid-fulfillment-response", "The delivery-options response returned a different Cart.");
  }
  return result;
}

export async function createFulfillmentQuote(input: {
  cartId: string;
  destination: FulfillmentDestination;
}): Promise<BuyerCheckoutQuote> {
  const result = await fulfillmentRequest(
    "/fulfillment/quote",
    { cartId: input.cartId, destination: destinationBody(input.destination) },
    parseBuyerCheckoutQuoteResponse,
  );
  if (result.cartId !== input.cartId) {
    throw new ApiError(502, "invalid-fulfillment-response", "The quote response returned a different Cart.");
  }
  return result;
}

export function checkoutFulfillment(input: {
  cartId: string;
  quoteId: string;
  paymentRefs: string[];
}): Promise<BuyerCheckoutConfirmation> {
  return fulfillmentRequest(
    "/fulfillment/checkout",
    { cartId: input.cartId, quoteId: input.quoteId, paymentRefs: [...input.paymentRefs] },
    parseBuyerCheckoutConfirmationResponse,
  );
}
