import { z } from "zod";
import { DeliverySchema, GeoLocationSchema, KoboSchema, LocationFixSchema, TimestampSchema } from "./primitives.js";
import { RunnerKindSchema } from "./capabilities.js";
import { RunDeliveryPricingSchema } from "./delivery-payable.js";
import { MusterPointSnapshotSchema } from "./muster.js";

/**
 * One Runner's trip collecting every item in one Cart and delivering them.
 * One Run per Cart (GLOSSARY.md). The shape stays auction-ready for v2
 * (ADR-0013) without shipping auction logic.
 */
export const RunStatusSchema = z.enum([
  "unassigned",
  "assigned",
  "collecting",
  "delivering",
  "delivered",
  "closed",
  "aborted",
  "expired",
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const RunKindSchema = z.enum(["buyer-location", "muster-point"]);
export type RunKind = z.infer<typeof RunKindSchema>;

export const StopStatusSchema = z.enum(["next", "upcoming", "completed"]);
export type StopStatus = z.infer<typeof StopStatusSchema>;

/** A lat/lng pair on the wire (no timestamp — static geography). */
export const GeoPointValueSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});
export type GeoPointValue = z.infer<typeof GeoPointValueSchema>;

export const RunStopSchema = z.object({
  sellerName: z.string().min(1),
  /** Canonical stop identity; sellerName/exchangePoint are the legacy fallback. */
  storeId: z.string().min(1).optional(),
  sellerParticipantId: z.string().min(1).optional(),
  exchangePoint: z.string().min(1),
  shopItems: z.array(z.string().min(1)),
  status: StopStatusSchema,
  /** Routed leg from the previous waypoint to this stop (OSRM at checkout; absent when routing was unreachable). */
  legDistanceMeters: z.number().nonnegative().optional(),
  legDurationSeconds: z.number().nonnegative().optional(),
  /** Resolved at checkout from the market's geo table — powers the trip map. */
  location: GeoPointValueSchema.optional(),
});
export type RunStop = z.infer<typeof RunStopSchema>;

/** Routed trip summary cached on the Run at checkout. */
export const RunRouteSchema = z.object({
  distanceMeters: z.number().nonnegative(),
  durationSeconds: z.number().nonnegative(),
  /** Downsampled path for map display (runner start → stops → delivery). */
  geometry: z.array(GeoPointValueSchema).optional(),
  /** Delivery destination coordinate. */
  destination: GeoPointValueSchema.optional(),
});
export type RunRoute = z.infer<typeof RunRouteSchema>;

export const HandoffTypeSchema = z.enum(["pickup", "delivery"]);
export type HandoffType = z.infer<typeof HandoffTypeSchema>;

export const DeliveryReceiverSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("buyer") }),
  z.object({ kind: z.literal("designated"), name: z.string().trim().min(1).max(100) }),
]);
export type DeliveryReceiver = z.infer<typeof DeliveryReceiverSchema>;

export const RunHandoffSchema = z.object({
  id: z.string().min(1),
  type: HandoffTypeSchema,
  /** Canonical pickup Store identity; absent on delivery and legacy pickup records. */
  storeId: z.string().min(1).optional(),
  exchangePoint: z.string().min(1),
  counterparty: z.string().min(1),
  status: z.enum(["pending", "confirmed"]),
  requestedAt: TimestampSchema,
  /**
   * The evidence layer on the wire (ADR-0007): the signed R2 reference the
   * runner captured at this exchange point, plus the handshake timestamps.
   * All additive/optional — older clients ignore them; absent until the
   * runner's capture lands (photo) or the handoff confirms.
   */
  photoCaptureRef: z.string().min(1).optional(),
  photoCapturedAt: TimestampSchema.optional(),
  scannedAt: TimestampSchema.optional(),
  confirmedAt: TimestampSchema.optional(),
  /** Server attribution: buyer participant id, or "receiver" for account-less delegated receipt. */
  confirmedBy: z.string().min(1).optional(),
  autoConfirmed: z.boolean().optional(),
  awaitingPhoto: z.boolean().optional(),
  codeExpiresAt: TimestampSchema.optional(),
});
export type RunHandoff = z.infer<typeof RunHandoffSchema>;

export const RunSchema = z.object({
  id: z.string().min(1),
  market: z.string().min(1),
  status: RunStatusSchema,
  kind: RunKindSchema.optional(),
  floorRateKobo: KoboSchema,
  /** Absent means the legacy buyer-funded floor/deliveryPrice basis. */
  deliveryPricing: RunDeliveryPricingSchema.optional(),
  delivery: DeliverySchema,
  receiver: DeliveryReceiverSchema.optional(),
  delegatedByParticipantId: z.string().min(1).optional(),
  stops: z.array(RunStopSchema),
  handoffs: z.array(RunHandoffSchema),
  buyerId: z.string().min(1).optional(),
  runnerId: z.string().min(1).optional(),
  runnerKind: RunnerKindSchema.optional(),
  runnerPoolId: z.string().min(1).optional(),
  musterPoint: MusterPointSnapshotSchema.optional(),
  auctionExpiresAt: TimestampSchema.optional(),
  sellerParticipantIds: z.array(z.string().min(1)).optional(),
  location: GeoLocationSchema.optional(),
  route: RunRouteSchema.optional(),
  disputed: z.boolean().optional(),
  disputeRaisedByParticipantId: z.string().min(1).nullable().optional(),
  finalDeliveryAt: TimestampSchema.nullable().optional(),
});
export type Run = z.infer<typeof RunSchema>;

export const ActiveRunSchema = z.object({
  runId: z.string().min(1),
  market: z.string().min(1),
  status: RunStatusSchema,
  buyerId: z.string().min(1),
  startedAt: TimestampSchema,
  stopCount: z.number().int().nonnegative(),
});
export type ActiveRun = z.infer<typeof ActiveRunSchema>;

export const ActiveRunsResponseSchema = z.object({
  runs: z.array(ActiveRunSchema),
  warning: z.string().optional(),
});
export type ActiveRunsResponse = z.infer<typeof ActiveRunsResponseSchema>;

export const RunUpdatedSchema = z.object({ type: z.literal("run.updated"), run: RunSchema });
export type RunUpdated = z.infer<typeof RunUpdatedSchema>;

/** Runner → edge: throttled fire-and-forget location stream, latest fix only. */
export const RunnerLocationUpdatedSchema = LocationFixSchema.extend({
  type: z.literal("run.location-updated"),
  runId: z.string().min(1),
  /** Header-auth demo fixtures may omit these; production session writes reject their absence. */
  observedAt: TimestampSchema.optional(),
  accuracyMeters: z.number().nonnegative().optional(),
});
export type RunnerLocationUpdated = z.infer<typeof RunnerLocationUpdatedSchema>;

export const HandoffInitiatedSchema = z.object({
  type: z.literal("handoff.initiated"),
  handoffId: z.string().min(1),
  handoffType: HandoffTypeSchema,
  runId: z.string().min(1),
  exchangePointId: z.string().min(1),
  /** Canonical Store identity for pickup; exchangePointId remains the legacy location fallback. */
  storeId: z.string().min(1).optional(),
  counterparty: z.string().min(1),
  requestedAt: TimestampSchema,
  deadline: TimestampSchema,
  buyerId: z.string().min(1).optional(),
  runnerId: z.string().min(1).optional(),
  sellerParticipantIds: z.array(z.string().min(1)).optional(),
});
export type HandoffInitiated = z.infer<typeof HandoffInitiatedSchema>;

/** The payload came from a server-issued QR; a bare handoff id is never sufficient. */
export const HandoffChallengeScannedSchema = z.object({
  type: z.literal("handoff.challenge-scanned"),
  handoffId: z.string().min(1),
  runId: z.string().min(1),
  challenge: z.string().min(6).max(1000),
});
export type HandoffChallengeScanned = z.infer<typeof HandoffChallengeScannedSchema>;

/** capturedAt is accepted for compatibility but ignored; the server stamps evidence. */
export const HandoffPhotoCapturedSchema = z.object({
  type: z.literal("handoff.photo-captured"),
  handoffId: z.string().min(1),
  photoCaptureRef: z.string().min(1),
  capturedAt: TimestampSchema.optional(),
});
export type HandoffPhotoCaptured = z.infer<typeof HandoffPhotoCapturedSchema>;

export const HandoffConfirmedSchema = z.object({
  type: z.literal("handoff.confirmed"),
  handoffId: z.string().min(1),
  runId: z.string().min(1),
  /** Canonical Store identity for pickup confirmations; absent on legacy/delivery events. */
  storeId: z.string().min(1).optional(),
  confirmedAt: TimestampSchema,
  confirmedBy: z.string().min(1).optional(),
  autoConfirmed: z.boolean(),
  buyerId: z.string().min(1).optional(),
  runnerId: z.string().min(1).optional(),
  sellerParticipantIds: z.array(z.string().min(1)).optional(),
});
export type HandoffConfirmed = z.infer<typeof HandoffConfirmedSchema>;

export const DeliveryCodeSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
  expiresAt: TimestampSchema,
});
export type DeliveryCode = z.infer<typeof DeliveryCodeSchema>;
