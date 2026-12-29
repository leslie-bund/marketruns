import type { BuyerFulfillmentStatus, RouteAwareRunnerOffer, SellerListingFulfillment, SellerTrip } from "@market-runs/proto";
import { SellerListingFulfillmentSchema, SellerTripListSchema } from "@market-runs/proto";
import { EDGE_URL } from "./config";
import { ApiError, assertAuthenticatedWrite } from "./client";
import { participantHeaders } from "./participant";
import { clearSession, sessionHeaders } from "./auth";
import {
  parseBuyerFulfillmentStatusResponse,
  parseProductPackagingResponse,
  parseRunnerCustodyCaptureResponse,
  parseRunnerCustodyChallengeResponse,
  parseRunnerCustodyEventResponse,
  parseRunnerCustodyVerificationResponse,
  parseRunnerOfferMutationResponse,
  parseRunnerTripSellerContactsResponse,
  parseRunnerTripsResponse,
  type ProductPackagingResponse,
  type RunnerCustodyAction,
  type RunnerCustodyChallenge,
  type RunnerCustodyEvent,
  type RunnerCustodyProof,
  type RunnerCustodySubjects,
  type RunnerProposedTrip,
  type RunnerTripSellerContacts,
} from "./logistics-wire";

export type {
  ProductPackagingResponse,
  RunnerCustodyAction,
  RunnerCustodyChallenge,
  RunnerCustodyEvent,
  RunnerCustodyProof,
  RunnerCustodySubjects,
  RunnerProposedTrip,
  RunnerTripSellerContacts,
} from "./logistics-wire";

async function logisticsRequest<T>(
  path: string,
  parse: (body: unknown) => T,
  init?: RequestInit,
): Promise<T> {
  assertAuthenticatedWrite(init?.method);
  const authorization = sessionHeaders();
  const response = await fetch(`${EDGE_URL}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...authorization, ...participantHeaders(), ...(init?.headers ?? {}) },
  });
  const body: unknown = await response.json().catch(() => ({}));
  const details = typeof body === "object" && body !== null && !Array.isArray(body)
    ? body as Record<string, unknown>
    : {};
  if (!response.ok) {
    if (response.status === 401 && authorization.authorization) void clearSession();
    throw new ApiError(response.status, String(details.error ?? "unknown"), String(details.message ?? response.statusText), details);
  }
  try {
    return parse(body);
  } catch (error) {
    throw new ApiError(
      502,
      "invalid-fulfillment-response",
      error instanceof Error ? error.message : String(error),
      details,
    );
  }
}

export async function listSellerTrips(): Promise<SellerTrip[]> {
  const result = await logisticsRequest("/fulfillment/seller/trips", (body) => SellerTripListSchema.parse(body));
  return result.trips;
}

export function issueSellerPickupChallenge(trip: SellerTrip): Promise<RunnerCustodyChallenge> {
  return issueRunnerCustodyChallenge(trip.tripId, "pickup", { productIds: trip.productIds });
}

export async function listRunnerTrips(leg?: "first-mile" | "second-mile" | "last-mile"): Promise<RunnerProposedTrip[]> {
  const query = leg ? `?${new URLSearchParams({ leg })}` : "";
  const trips = await logisticsRequest(`/fulfillment/runner/trips${query}`, parseRunnerTripsResponse);
  if (leg && trips.some((trip) => trip.offer.route.leg !== leg)) {
    throw new ApiError(502, "invalid-fulfillment-response", `The ${leg} Trips read returned a different Delivery Leg.`);
  }
  return trips;
}

export function getRunnerTripSellerContacts(tripId: string): Promise<RunnerTripSellerContacts> {
  return logisticsRequest(
    `/fulfillment/runner/trips/${encodeURIComponent(tripId)}/seller-contacts`,
    (body) => {
      const contacts = parseRunnerTripSellerContactsResponse(body);
      if (contacts.tripId !== tripId) {
        throw new Error("The seller-contacts read returned a different Trip.");
      }
      return contacts;
    },
  );
}

async function mutateRunnerTrip(
  tripId: string,
  action: "accept" | "decline",
): Promise<RouteAwareRunnerOffer> {
  const expectedStatus = action === "accept" ? "accepted" : "rejected";
  return logisticsRequest(
    `/fulfillment/runner/trips/${encodeURIComponent(tripId)}/${action}`,
    (body) => parseRunnerOfferMutationResponse(body, tripId, expectedStatus),
    { method: "POST", body: "{}" },
  );
}

export function acceptRunnerTrip(tripId: string): Promise<RouteAwareRunnerOffer> {
  return mutateRunnerTrip(tripId, "accept");
}

export function declineRunnerTrip(tripId: string): Promise<RouteAwareRunnerOffer> {
  return mutateRunnerTrip(tripId, "decline");
}

export function issueRunnerCustodyChallenge(
  tripId: string,
  action: RunnerCustodyAction,
  subjects: RunnerCustodySubjects,
): Promise<RunnerCustodyChallenge> {
  return logisticsRequest(
    "/fulfillment/custody/challenges",
    (body) => {
      const challenge = parseRunnerCustodyChallengeResponse(body);
      if (challenge.tripId !== tripId || challenge.action !== action) {
        throw new Error("Custody challenge returned a different Trip or action.");
      }
      return challenge;
    },
    { method: "POST", body: JSON.stringify({ action, subjects, tripId }) },
  );
}

export function verifyRunnerCustody(proof: RunnerCustodyProof): Promise<{ challengeId: string; valid: true }> {
  return logisticsRequest(
    "/fulfillment/custody/verify",
    (body) => {
      const verification = parseRunnerCustodyVerificationResponse(body);
      if (verification.challengeId !== proof.challengeId) throw new Error("Custody verification returned a different challenge.");
      return verification;
    },
    { method: "POST", body: JSON.stringify({ proof }) },
  );
}

export function confirmRunnerCustody(
  proof: RunnerCustodyProof,
  photo: { ref: string; capturedAt: number },
  connectivity: "online" | "offline",
  idempotencyKey: string,
): Promise<RunnerCustodyEvent> {
  return logisticsRequest(
    `/fulfillment/custody/${connectivity === "online" ? "confirm" : "pending"}`,
    (body) => {
      const event = parseRunnerCustodyEventResponse(body);
      if (connectivity === "offline" && event.state !== "pending") throw new Error("Offline custody must remain pending.");
      return event;
    },
    {
      method: "POST",
      headers: { "idempotency-key": idempotencyKey },
      body: JSON.stringify({ proof, photos: [photo], connectivity }),
    },
  );
}

export async function uploadRunnerCustodyPhoto(
  tripId: string,
  localUri: string,
): Promise<{ ref: string; capturedAt: number }> {
  assertAuthenticatedWrite("POST");
  const blob = await (await fetch(localUri)).blob();
  const authorization = sessionHeaders();
  const response = await fetch(`${EDGE_URL}/fulfillment/runner/trips/${encodeURIComponent(tripId)}/custody-captures`, {
    method: "POST",
    headers: {
      "content-type": blob.type || "image/jpeg",
      ...authorization,
      ...participantHeaders(),
    },
    body: blob,
  });
  const body: unknown = await response.json().catch(() => ({}));
  const details = typeof body === "object" && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : {};
  if (!response.ok) {
    if (response.status === 401 && authorization.authorization) void clearSession();
    throw new ApiError(response.status, String(details.error ?? "unknown"), String(details.message ?? response.statusText), details);
  }
  return parseRunnerCustodyCaptureResponse(body);
}

export async function getBuyerFulfillmentStatus(deliveryGroupId: string): Promise<BuyerFulfillmentStatus> {
  const status = await logisticsRequest(
    `/fulfillment/delivery-groups/${encodeURIComponent(deliveryGroupId)}/buyer-status`,
    parseBuyerFulfillmentStatusResponse,
  );
  if (status.deliveryGroupId !== deliveryGroupId) {
    throw new ApiError(502, "invalid-fulfillment-response", "The buyer-status read returned a different Delivery Group.");
  }
  return status;
}

export function getProductPackaging(productId: string): Promise<ProductPackagingResponse> {
  return logisticsRequest(
    `/fulfillment/products/${encodeURIComponent(productId)}/packaging`,
    parseProductPackagingResponse,
  );
}

export function saveProductPackaging(
  productId: string,
  input: {
    bagCategoryId: string;
    bagCount: number;
    submissionMethod: SellerListingFulfillment;
  },
): Promise<ProductPackagingResponse> {
  if (!input.bagCategoryId.trim() || !Number.isSafeInteger(input.bagCount) || input.bagCount <= 0) {
    throw new Error("Choose a Bag Category and enter a positive whole number of Bags.");
  }
  const submissionMethod = SellerListingFulfillmentSchema.safeParse(input.submissionMethod);
  if (!submissionMethod.success) throw new Error("Choose Runner pickup or Seller self-submit.");
  return logisticsRequest(
    `/fulfillment/products/${encodeURIComponent(productId)}/packaging`,
    parseProductPackagingResponse,
    {
      method: "PUT",
      body: JSON.stringify({
        bagCategoryId: input.bagCategoryId,
        bagCount: input.bagCount,
        submissionMethod: submissionMethod.data,
      }),
    },
  );
}
