import type {
  BuyerFulfillmentEvent,
  BuyerFulfillmentStatus,
  CustodyCodeKind,
  FulfillmentMode,
  LogisticsCoordinate,
  LogisticsRoute,
  ProposedRunnerTrip,
  RunnerTripLoad,
  SellerPackagingFormValue,
  SellerPackagingSubmission,
} from "./types";

export type SellerPackagingErrors = Partial<Record<keyof SellerPackagingFormValue, string>>;

export type BuyerFulfillmentStage = {
  status: Exclude<BuyerFulfillmentStatus, "delayed">;
  label: string;
  state: "completed" | "current" | "upcoming";
  occurredAt?: number;
};

export type BuyerFulfillmentTimelineModel = {
  stages: readonly BuyerFulfillmentStage[];
  delayed: boolean;
  summary: string;
};

export function formatRouteDistance(distanceMeters: number): string {
  if (distanceMeters < 1000) return `${Math.round(distanceMeters)} m`;
  return `${(distanceMeters / 1000).toFixed(1)} km`;
}

export function formatRouteDuration(durationSeconds: number): string {
  return `${Math.ceil(durationSeconds / 60)} min`;
}

export function routeCoordinates(route: LogisticsRoute): LogisticsCoordinate[] {
  return [
    route.origin.coordinate,
    ...route.geometry,
    ...route.stops.map((stop) => stop.coordinate),
    route.destination.coordinate,
  ];
}

export function routeRegion(points: readonly LogisticsCoordinate[]) {
  if (points.length === 0) return null;
  const latitudes = points.map((point) => point.latitude);
  const longitudes = points.map((point) => point.longitude);
  const minLatitude = Math.min(...latitudes);
  const maxLatitude = Math.max(...latitudes);
  const minLongitude = Math.min(...longitudes);
  const maxLongitude = Math.max(...longitudes);
  return {
    latitude: (minLatitude + maxLatitude) / 2,
    longitude: (minLongitude + maxLongitude) / 2,
    latitudeDelta: Math.max(0.004, (maxLatitude - minLatitude) * 1.6),
    longitudeDelta: Math.max(0.004, (maxLongitude - minLongitude) * 1.6),
  };
}

export function formatLogisticsRouteSummary(route: LogisticsRoute): string {
  const stops = route.stops.length === 0
    ? "No intermediate stops."
    : `Ordered stops: ${route.stops.map((stop, index) => `${index + 1}, ${stop.label}`).join("; ")}.`;
  return `${route.origin.label} to ${route.destination.label}. ${stops} ${formatRouteDistance(route.distanceMeters)}, ${formatRouteDuration(route.durationSeconds)}.`;
}

function formatCapacityNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function formatRunnerTripLoad(load: RunnerTripLoad): string {
  const bags = `${load.bagCount} ${load.bagCount === 1 ? "bag" : "bags"}`;
  return `${bags} · ${formatCapacityNumber(load.usedCapacity)} / ${formatCapacityNumber(load.capacity)} ${load.capacityUnit}`;
}

export function formatProposedTripStops(trip: ProposedRunnerTrip): string {
  if (trip.kind === "first-mile") return `${trip.consignmentCount} ${trip.consignmentCount === 1 ? "consignment" : "consignments"}`;
  return trip.kind === "second-mile"
    ? `${trip.cartStopCount} cart ${trip.cartStopCount === 1 ? "stop" : "stops"}`
    : `${trip.deliveryGroupStopCount} delivery-group ${trip.deliveryGroupStopCount === 1 ? "stop" : "stops"}`;
}

export function validateSellerPackaging(value: SellerPackagingFormValue): SellerPackagingErrors {
  const errors: SellerPackagingErrors = {};
  if (!value.bagCategory.trim()) errors.bagCategory = "Choose a bag category.";
  if (!/^[1-9]\d*$/.test(value.bagCount) || !Number.isSafeInteger(Number(value.bagCount))) {
    errors.bagCount = "Enter a whole number of bags greater than zero.";
  }
  if (value.submissionMethod !== "runner-pickup" && value.submissionMethod !== "seller-self-submit") {
    errors.submissionMethod = "Choose how the bags will reach the runner.";
  }
  return errors;
}

export function normalizeSellerPackaging(value: SellerPackagingFormValue): SellerPackagingSubmission | null {
  if (Object.keys(validateSellerPackaging(value)).length > 0) return null;
  return {
    bagCategory: value.bagCategory,
    bagCount: Number(value.bagCount),
    submissionMethod: value.submissionMethod,
  };
}

export function normalizeCustodyShortCode(value: string, kind: CustodyCodeKind = "numeric", codeLength = 6): string {
  const normalized = kind === "numeric"
    ? value.replace(/\D/g, "")
    : value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return normalized.slice(0, codeLength);
}

export function isCustodyShortCodeComplete(value: string, kind: CustodyCodeKind = "numeric", codeLength = 6): boolean {
  const normalized = normalizeCustodyShortCode(value, kind, codeLength);
  if (normalized.length !== codeLength || normalized !== value) return false;
  return kind === "numeric" ? /^\d+$/.test(normalized) : /^[A-Z0-9]+$/.test(normalized);
}

export function buyerFulfillmentLabel(status: BuyerFulfillmentStatus): string {
  if (status === "ready-for-collection") return "Ready for collection";
  if (status === "out-for-delivery") return "Out for delivery";
  if (status === "being-prepared") return "Being prepared";
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function buildBuyerFulfillmentTimeline(
  events: readonly BuyerFulfillmentEvent[],
  mode: FulfillmentMode,
): BuyerFulfillmentTimelineModel {
  const movementStatus = mode === "collection" ? "ready-for-collection" : "out-for-delivery";
  const stageStatuses: Exclude<BuyerFulfillmentStatus, "delayed">[] = [
    "confirmed",
    "being-prepared",
    movementStatus,
    "completed",
  ];
  const latestEvents = new Map<BuyerFulfillmentStatus, BuyerFulfillmentEvent>();
  for (const event of events) latestEvents.set(event.status, event);

  const latestEvent = events.at(-1);
  const latestProgressEvent = [...events].reverse().find((event) => event.status !== "delayed");
  const latestProgressStatus = latestProgressEvent && latestProgressEvent.status !== "delayed"
    ? latestProgressEvent.status
    : null;
  const currentIndex = latestProgressStatus ? stageStatuses.indexOf(latestProgressStatus) : -1;
  const stages = stageStatuses.map((status, index): BuyerFulfillmentStage => {
    const event = latestEvents.get(status);
    const base = {
      status,
      label: buyerFulfillmentLabel(status),
      state: currentIndex === stageStatuses.length - 1 || index < currentIndex
        ? "completed" as const
        : index === currentIndex
          ? "current" as const
          : "upcoming" as const,
    };
    return event?.occurredAt === undefined ? base : { ...base, occurredAt: event.occurredAt };
  });
  const delayed = latestEvent?.status === "delayed";
  const currentLabel = latestProgressStatus
    ? buyerFulfillmentLabel(latestProgressStatus)
    : "Awaiting confirmation";
  const summary = delayed
    ? `Delayed. Latest progress: ${currentLabel}.`
    : `Latest status: ${currentLabel}.`;

  return { stages, delayed, summary };
}
