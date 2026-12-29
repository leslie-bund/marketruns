import type { BuyerFulfillmentStatus as BuyerFulfillmentStatusWire } from "@market-runs/proto";
import type { ProductPackagingResponse, RunnerProposedTrip } from "../../api/logistics-wire";
import type {
  BuyerFulfillmentEvent,
  ProposedRunnerTrip,
  SellerPackagingFormValue,
} from "./types";

const stopLabels = {
  pickup: "Pickup",
  sortation: "Sortation",
  consolidation: "Consolidation",
  delivery: "Delivery",
  collection: "Collection",
} as const;

export function runnerTripToCard(input: RunnerProposedTrip): ProposedRunnerTrip {
  const route = input.offer.route;
  const coordinates = route.geometry.coordinates.map(([longitude, latitude]) => ({ latitude, longitude }));
  const first = coordinates[0];
  const last = coordinates[coordinates.length - 1];
  if (!first || !last) throw new Error("A runner route requires geometry endpoints.");
  const base = {
    id: input.offer.tripId,
    route: {
      id: route.id,
      origin: { label: input.originLabel, coordinate: first },
      destination: { label: input.destinationLabel, coordinate: last },
      stops: [...route.stops]
        .sort((left, right) => left.sequence - right.sequence)
        .map((stop) => ({
          id: stop.id,
          label: stopLabels[stop.kind],
          coordinate: stop.location,
          ...(() => {
            const manifest = stop.manifest ? `Load: ${stop.manifest.loadPalletIds.join(", ") || "none"}; unload: ${stop.manifest.unloadPalletIds.join(", ") || "none"}; through: ${stop.manifest.throughPalletIds.join(", ") || "none"}.` : undefined;
            const detail = [stop.instructions, manifest].filter(Boolean).join(" ");
            return detail ? { detail } : {};
          })(),
        })),
      geometry: coordinates,
      distanceMeters: route.distanceMeters,
      durationSeconds: route.durationMs / 1000,
    },
    load: input.load,
    estimatedEarningsKobo: input.estimatedEarningsKobo,
    ...(input.earningsLabel === undefined ? {} : { earningsLabel: input.earningsLabel }),
  };
  if (route.leg === "first-mile") {
    if (input.consignmentCount === undefined) throw new Error("First-Mile offers require a consignment count.");
    return { ...base, kind: "first-mile", consignmentCount: input.consignmentCount };
  }
  if (route.leg === "second-mile") {
    if (input.cartStopCount === undefined) throw new Error("Second-Mile offers require a Cart stop count.");
    return { ...base, kind: "second-mile", cartStopCount: input.cartStopCount };
  }
  if (input.deliveryGroupStopCount === undefined) throw new Error("Last-Mile offers require a Delivery Group stop count.");
  return { ...base, kind: "last-mile", deliveryGroupStopCount: input.deliveryGroupStopCount };
}

export function buyerStatusToTimelineEvents(status: BuyerFulfillmentStatusWire): BuyerFulfillmentEvent[] {
  if (status.status === "delayed") {
    return [
      { status: "confirmed" },
      { status: "delayed", occurredAt: status.updatedAt },
    ];
  }
  return [{ status: status.status, occurredAt: status.updatedAt }];
}

export function packagingResponseToFormValue(response: ProductPackagingResponse): SellerPackagingFormValue {
  return {
    bagCategory: response.packaging?.snapshot.bagCategoryId ?? "",
    bagCount: response.packaging ? String(response.packaging.snapshot.bagCount) : "",
    submissionMethod: response.packaging?.submissionMethod ?? "runner-pickup",
  };
}
