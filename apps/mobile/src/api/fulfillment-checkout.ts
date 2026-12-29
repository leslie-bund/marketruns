import { EDGE_URL } from "./config";
import { ApiError, assertAuthenticatedWrite } from "./client";
import { participantHeaders } from "./participant";
import { clearSession, sessionHeaders } from "./auth";
import {
  BuyerCheckoutConfirmationResponseSchema,
  BuyerCheckoutQuoteResponseSchema,
  BuyerDeliveryOptionsResponseSchema,
  type BuyerCheckoutConfirmation,
  type BuyerCheckoutQuote,
  type BuyerDeliveryOptions,
} from "@market-runs/proto";
export type {
  BuyerCheckoutConfirmation,
  BuyerCheckoutQuote,
  BuyerDeliveryEstimate,
  BuyerDeliveryOption,
  BuyerDeliveryOptions,
} from "@market-runs/proto";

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
      location: { latitude: number; longitude: number };
      sortationPointId?: string;
    }
  | ({ mode: "home"; sortationPointId?: string } & FulfillmentHomeInput);

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

export function parseBuyerDeliveryOptionsResponse(value: unknown): BuyerDeliveryOptions {
  return BuyerDeliveryOptionsResponseSchema.parse(value);
}

export function parseBuyerCheckoutQuoteResponse(value: unknown): BuyerCheckoutQuote {
  return BuyerCheckoutQuoteResponseSchema.parse(value);
}

export function parseBuyerCheckoutConfirmationResponse(value: unknown): BuyerCheckoutConfirmation {
  return BuyerCheckoutConfirmationResponseSchema.parse(value);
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
  const convergence = destination.sortationPointId === undefined ? {} : { sortationPointId: destination.sortationPointId };
  if (destination.mode === "home") return { mode: "home", ...homeBody(destination), ...convergence };
  return {
    mode: "collection",
    collectionPointId: destination.collectionPointId,
    location: destination.location,
    ...convergence,
    ...(destination.instructions === undefined ? {} : { instructions: destination.instructions }),
  };
}

export async function getFulfillmentDeliveryOptions(input: {
  cartId: string;
  location: { latitude: number; longitude: number };
  deliveryGroupId?: string;
  home?: FulfillmentHomeInput;
}): Promise<BuyerDeliveryOptions> {
  const result = await fulfillmentRequest(
    "/fulfillment/delivery-options",
    {
      cartId: input.cartId,
      location: input.location,
      ...(input.deliveryGroupId ? { deliveryGroupId: input.deliveryGroupId } : {}),
      ...(input.home ? { home: homeBody(input.home) } : {}),
    },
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
  deliveryGroupId?: string;
}): Promise<BuyerCheckoutQuote> {
  const result = await fulfillmentRequest(
    "/fulfillment/quote",
    {
      cartId: input.cartId,
      destination: destinationBody(input.destination),
      ...(input.deliveryGroupId ? { deliveryGroupId: input.deliveryGroupId } : {}),
    },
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
