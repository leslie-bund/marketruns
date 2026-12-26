export type LogisticsCoordinate = {
  latitude: number;
  longitude: number;
};

export type LogisticsRouteEndpoint = {
  label: string;
  coordinate: LogisticsCoordinate;
};

export type LogisticsRouteStop = {
  id: string;
  label: string;
  coordinate: LogisticsCoordinate;
  detail?: string;
  completed?: boolean;
};

export type LogisticsRoute = {
  id: string;
  origin: LogisticsRouteEndpoint;
  destination: LogisticsRouteEndpoint;
  stops: readonly LogisticsRouteStop[];
  geometry: readonly LogisticsCoordinate[];
  distanceMeters: number;
  durationSeconds: number;
};

export type RunnerTripLoad = {
  bagCount: number;
  usedCapacity: number;
  capacity: number;
  capacityUnit: "bags" | "consignments" | "kg";
};

type ProposedRunnerTripBase = {
  id: string;
  route: LogisticsRoute;
  load: RunnerTripLoad;
  estimatedEarningsKobo: number;
  earningsLabel?: string;
};

export type ProposedRunnerTrip = ProposedRunnerTripBase & (
  | { kind: "first-mile"; consignmentCount: number }
  | { kind: "second-mile"; cartStopCount: number }
  | { kind: "last-mile"; deliveryGroupStopCount: number }
);

export type BuyerFulfillmentStatus =
  | "confirmed"
  | "being-prepared"
  | "ready-for-collection"
  | "out-for-delivery"
  | "delayed"
  | "completed";

export type BuyerFulfillmentEvent = {
  status: BuyerFulfillmentStatus;
  occurredAt?: number;
};

export type FulfillmentMode = "collection" | "delivery";

export type SellerSubmissionMethod = "runner-pickup" | "seller-self-submit";

export type SellerPackagingFormValue = {
  bagCategory: string;
  bagCount: string;
  submissionMethod: SellerSubmissionMethod;
};

export type SellerPackagingSubmission = {
  bagCategory: string;
  bagCount: number;
  submissionMethod: SellerSubmissionMethod;
};

export type BagCategoryOption = {
  value: string;
  label: string;
};

export type HistoricalPackagingRecommendation = {
  bagCategory: string;
  bagCount: number;
  label?: string;
};

export type CustodyCodeKind = "numeric" | "alphanumeric";
