import { z } from "zod";
import {
  ExecutionAutomationInputSchema,
  ExecutionPlanCreateInputSchema,
  ExecutionPlanListSchema,
  ExecutionPlanVersionInputSchema,
  HomeConsolidationReplanInputSchema,
} from "@market-runs/proto/logistics-operations";
export {
  ExecutionAutomationInputSchema,
  ExecutionPlanCreateInputSchema,
  ExecutionPlanListSchema,
  ExecutionPlanVersionInputSchema,
  HomeConsolidationReplanInputSchema,
} from "@market-runs/proto/logistics-operations";
export type { ExecutionPlanList } from "@market-runs/proto/logistics-operations";

const IdSchema = z.string().trim().min(1).max(200);
const TimestampSchema = z.number().int().nonnegative();
const NonnegativeSchema = z.number().finite().nonnegative();

export const GeoPointSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
});
export type GeoPoint = z.infer<typeof GeoPointSchema>;

export const OperatorCaptureSchema = z.object({
  ref: z.string().min(1).max(2048),
  capturedAt: z.number().int().nonnegative(),
}).strict();
export type OperatorCapture = z.infer<typeof OperatorCaptureSchema>;

export const LinkedCaptureSubjectKindSchema = z.enum(["cart", "load", "custody-challenge"]);
export const LinkedCaptureInputSchema = z.object({
  subjectKind: LinkedCaptureSubjectKindSchema,
  subjectId: IdSchema,
}).strict();
export const LinkedCaptureSchema = z.object({
  captureId: IdSchema,
  subjectKind: LinkedCaptureSubjectKindSchema,
  subjectId: IdSchema,
  status: z.enum(["pending", "captured"]),
  captureUrl: z.string().min(1).nullable(),
  captureRef: z.string().min(1).nullable(),
  capturedAt: TimestampSchema.nullable(),
  expiresAt: TimestampSchema,
}).strict();
export type LinkedCapture = z.infer<typeof LinkedCaptureSchema>;

export const OperatorDashboardSchema = z.object({
  pointId: IdSchema,
  incomingCarts: NonnegativeSchema,
  storedCarts: NonnegativeSchema,
  awaitingCollection: NonnegativeSchema,
  activeRuns: NonnegativeSchema,
  exceptions: z.array(z.object({
    id: IdSchema,
    kind: z.string().min(1),
    status: z.string().min(1),
    message: z.string().min(1),
    createdAt: TimestampSchema,
  })),
});
export type OperatorDashboard = z.infer<typeof OperatorDashboardSchema>;

export const IncomingCartsSchema = z.object({
  items: z.array(z.object({
    cartId: IdSchema,
    marketId: IdSchema,
    buyerId: IdSchema,
    paymentStatus: z.string().min(1),
    preparationStatus: z.string().min(1),
    bagCount: z.number().int().positive(),
    declaredBagVolumeCm3: NonnegativeSchema,
    deliveryGroupId: IdSchema,
    mode: z.string().min(1),
  })),
});
export type IncomingCarts = z.infer<typeof IncomingCartsSchema>;

export const InventorySchema = z.object({
  pointId: IdSchema,
  incomingCarts: NonnegativeSchema,
  capacity: z.object({ occupied: NonnegativeSchema, total: NonnegativeSchema, unit: z.string().min(1) }),
  locations: z.array(z.object({ id: IdSchema, name: z.string().min(1), occupied: NonnegativeSchema })),
  items: z.array(z.object({
    cartId: IdSchema,
    storageLocation: z.string().min(1).optional(),
    packageCount: NonnegativeSchema,
    measuredWeightKg: NonnegativeSchema.optional(),
    receivedAt: TimestampSchema,
    movedAt: TimestampSchema.nullable(),
    status: z.string().min(1),
  })),
});
export type Inventory = z.infer<typeof InventorySchema>;

export const InventoryMovementInputSchema = z.object({
  cartId: IdSchema,
  fromLocation: z.string().trim().min(1).max(160),
  toLocation: z.string().trim().min(1).max(160),
  note: z.string().trim().max(1000).optional(),
}).strict();
export const InventoryMovementSchema = z.object({
  id: IdSchema,
  cartId: IdSchema,
  pointId: IdSchema,
  fromLocation: z.string().min(1),
  toLocation: z.string().min(1),
  createdAt: TimestampSchema,
});
export type InventoryMovement = z.infer<typeof InventoryMovementSchema>;

const RouteGeometrySchema = z.object({
  type: z.literal("LineString"),
  coordinates: z.array(z.tuple([
    z.number().finite().min(-180).max(180),
    z.number().finite().min(-90).max(90),
  ])).min(2),
});
const TripEndpointSchema = z.object({ name: z.string().min(1), location: GeoPointSchema });
export const OperatorTripSchema = z.object({
  id: IdSchema,
  kind: z.enum(["first-mile", "second-mile", "last-mile"]),
  origin: TripEndpointSchema,
  destination: TripEndpointSchema,
  geometry: RouteGeometrySchema.nullable(),
  distanceMeters: NonnegativeSchema,
  durationMs: NonnegativeSchema,
  capacity: z.object({ used: NonnegativeSchema, limit: NonnegativeSchema, unit: z.string().min(1) }).nullable(),
  runnerChannelPreference: z.enum(["internal", "gig", "any"]).nullable(),
  status: z.string().min(1),
  assignmentId: IdSchema.optional(),
  runnerId: IdSchema.optional(),
  runnerChannel: z.enum(["internal", "gig"]).optional(),
  runnerPayableKobo: NonnegativeSchema.nullable(),
  stops: z.array(z.object({
    id: IdSchema,
    sequence: z.number().int().positive(),
    kind: z.string().min(1),
    pointId: IdSchema.optional(),
    deliveryGroupId: IdSchema.optional(),
    location: GeoPointSchema,
    instructions: z.string().min(1).optional(),
    manifest: z.object({
      loadPalletIds: z.array(IdSchema),
      unloadPalletIds: z.array(IdSchema),
      throughPalletIds: z.array(IdSchema),
    }).optional(),
  })),
});
export type OperatorTrip = z.infer<typeof OperatorTripSchema>;
export const RunsSchema = z.object({ runs: z.array(OperatorTripSchema) });
export type Runs = z.infer<typeof RunsSchema>;

export const RoutesSchema = z.object({
  routes: z.array(z.object({
    id: IdSchema,
    marketId: z.string().min(1),
    active: z.boolean(),
    status: z.string().min(1),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
    legs: z.array(OperatorTripSchema),
    carts: z.array(z.object({ id: IdSchema, deliveryGroupId: IdSchema, palletId: IdSchema.optional() })),
    pallets: z.array(z.object({
      id: IdSchema,
      loadId: IdSchema,
      cartIds: z.array(IdSchema),
      status: z.string().min(1),
      declaredBagCount: z.number().int().positive(),
      actualWeightKg: z.number().finite().positive().nullable(),
      actualVolumeCm3: z.number().finite().positive().nullable(),
      weightCapacityKg: z.number().finite().positive().nullable(),
      volumeCapacityCm3: z.number().finite().positive().nullable().optional(),
      readyAt: TimestampSchema.nullable().optional(),
      offerTrigger: z.enum(["manual", "pallet-ready", "market-close"]).optional(),
      sealedAt: TimestampSchema.nullable(),
    })),
    deliveryGroups: z.array(z.object({
      id: IdSchema,
      name: z.string().min(1),
      destination: z.string(),
      cartIds: z.array(IdSchema),
      lockedAt: TimestampSchema.nullable(),
    })),
    now: TimestampSchema,
  })),
});
export type Routes = z.infer<typeof RoutesSchema>;

export const RunnerAssociationsSchema = z.object({
  associations: z.array(z.object({
    id: IdSchema,
    name: z.string().min(1),
    status: z.string().min(1),
    runnerCount: z.number().int().nonnegative(),
  })),
});
export type RunnerAssociations = z.infer<typeof RunnerAssociationsSchema>;

export const DispatchOfferInputSchema = z.object({
  tripId: IdSchema,
  runnerId: IdSchema,
}).strict();
export const DispatchOfferSchema = z.object({
  id: IdSchema,
  offerId: IdSchema,
  tripId: IdSchema,
  runnerId: IdSchema,
  status: z.string().min(1),
  offeredAt: TimestampSchema,
  expiresAt: TimestampSchema,
  assignmentId: IdSchema.optional(),
});
export type DispatchOffer = z.infer<typeof DispatchOfferSchema>;

const PackagingObservedSchema = z.object({
  bagCount: z.number().int().positive(),
  verifiedWeightKg: z.number().finite().positive().optional(),
  lengthCm: z.number().finite().positive().optional(),
  widthCm: z.number().finite().positive().optional(),
  heightCm: z.number().finite().positive().optional(),
}).strict();
const PackagingSnapshotSchema = z.object({
  bagCategoryId: IdSchema.optional(),
  bagCategoryVersion: z.number().int().positive().optional(),
  bagCount: z.number().int().positive().optional(),
  lengthCm: z.number().finite().positive().optional(),
  widthCm: z.number().finite().positive().optional(),
  heightCm: z.number().finite().positive().optional(),
  maxWeightKg: z.number().finite().positive().optional(),
  referenceWeightKg: z.number().finite().positive().optional(),
  svgRef: z.string().min(1).optional(),
});
export const PackagingDiscrepancyInputSchema = z.object({
  id: IdSchema.optional(),
  productId: IdSchema,
  cartId: IdSchema,
  observed: PackagingObservedSchema,
  evidenceRefs: z.array(z.string().trim().min(1).max(2048)).min(1).max(20),
}).strict();
export const PackagingDiscrepancySchema = z.object({
  id: IdSchema,
  subjectKind: z.string().min(1),
  subjectId: IdSchema,
  productId: IdSchema,
  cartId: IdSchema,
  expected: PackagingSnapshotSchema,
  declared: PackagingSnapshotSchema,
  observed: PackagingObservedSchema,
  sortationActual: PackagingObservedSchema,
  evidenceRefs: z.array(z.string().min(1)),
  status: z.string().min(1),
  recordedBy: IdSchema,
  recordedAt: TimestampSchema,
  resolvedBy: IdSchema.optional(),
  resolvedAt: TimestampSchema.nullable(),
  financialExposureKobo: z.null(),
  exposureBasis: z.string().min(1),
});
export const DiscrepanciesSchema = z.object({ discrepancies: z.array(PackagingDiscrepancySchema) });
export type PackagingDiscrepancy = z.infer<typeof PackagingDiscrepancySchema>;
export type Discrepancies = z.infer<typeof DiscrepanciesSchema>;

export const SecondMileCartSchema = z.object({
  cartId: IdSchema,
  deliveryGroupId: IdSchema,
  marketId: IdSchema,
  declaredBagCount: z.number().int().positive(),
  sortationReceivedAt: TimestampSchema,
  actualWeightKg: z.number().finite().positive().nullable(),
  actualVolumeCm3: z.number().finite().positive().nullable(),
  measuredBy: IdSchema.nullable(),
  measuredAt: TimestampSchema.nullable(),
  evidenceRefs: z.array(z.string().min(1)),
});
export const SecondMileCartsSchema = z.object({ carts: z.array(SecondMileCartSchema) });
export type SecondMileCarts = z.infer<typeof SecondMileCartsSchema>;

export const SortationCartMeasurementInputSchema = z.object({
  cartId: IdSchema,
  actualWeightKg: z.number().finite().positive(),
  actualVolumeCm3: z.number().finite().positive(),
  evidence: z.array(OperatorCaptureSchema).min(1).max(20),
}).strict();
export const SortationCartMeasurementSchema = z.object({
  cartId: IdSchema,
  pointId: IdSchema,
  actualWeightKg: z.number().finite().positive(),
  actualVolumeCm3: z.number().finite().positive(),
  measuredBy: IdSchema,
  measuredAt: TimestampSchema,
  evidenceRefs: z.array(z.string().min(1)),
  plannedLoadIds: z.array(IdSchema),
  idempotent: z.boolean(),
});
export type SortationCartMeasurement = z.infer<typeof SortationCartMeasurementSchema>;

export const SecondMileSealInputSchema = z.object({
  loadId: IdSchema,
  evidence: z.array(OperatorCaptureSchema).min(1).max(20),
  discrepancies: z.array(z.object({
    id: IdSchema,
    productId: IdSchema,
    cartId: IdSchema,
    observed: PackagingObservedSchema,
    evidenceRefs: z.array(z.string().trim().min(1).max(2048)).min(1).max(20),
  }).strict()).max(100).default([]),
}).strict();
export const SecondMileSealSchema = z.object({
  loadId: IdSchema,
  palletId: IdSchema,
  pointId: IdSchema,
  status: z.string().min(1),
  declaredBagCount: z.number().int().positive(),
  actualWeightKg: z.number().finite().positive(),
  actualVolumeCm3: z.number().finite().positive(),
  measuredBy: IdSchema,
  sealedAt: TimestampSchema,
  evidenceRefs: z.array(z.string().min(1)),
  discrepancyIds: z.array(IdSchema),
  idempotent: z.boolean(),
});
export type SecondMileSeal = z.infer<typeof SecondMileSealSchema>;

export const DeliveryGroupLockInputSchema = z.object({ deliveryGroupId: IdSchema }).strict();
export const DeliveryGroupLockSchema = z.object({
  id: IdSchema,
  deliveryGroupId: IdSchema,
  status: z.string().min(1),
  lockedAt: TimestampSchema,
  carts: z.array(z.object({
    cartId: IdSchema,
    marketId: IdSchema,
    paymentStatus: z.string().min(1),
    preparationStatus: z.string().min(1),
  })),
});
export type DeliveryGroupLock = z.infer<typeof DeliveryGroupLockSchema>;

export const OperatorPermissionsSchema = z.object({
  participantId: IdSchema,
  organizationId: IdSchema,
  pointId: IdSchema,
  role: z.enum(["owner", "manager", "receiver", "dispatcher", "viewer"]),
});
export type OperatorPermissions = z.infer<typeof OperatorPermissionsSchema>;

export const CustodyActionSchema = z.enum(["pickup", "sortation-receipt", "load", "consolidation-receipt", "delivery", "collection"]);
export const CustodySubjectsSchema = z.object({
  productIds: z.array(IdSchema).max(1000).optional(),
  cartIds: z.array(IdSchema).max(1000).optional(),
  palletIds: z.array(IdSchema).max(1000).optional(),
}).strict().superRefine((subjects, context) => {
  const ids = [...(subjects.productIds ?? []), ...(subjects.cartIds ?? []), ...(subjects.palletIds ?? [])];
  if (ids.length === 0) context.addIssue({ code: z.ZodIssueCode.custom, message: "At least one custody subject is required" });
  if (new Set(ids).size !== ids.length) context.addIssue({ code: z.ZodIssueCode.custom, message: "Custody subjects must be unique" });
});
export const CustodyChallengeInputSchema = z.object({
  action: CustodyActionSchema,
  subjects: CustodySubjectsSchema,
  tripId: IdSchema.optional(),
}).strict();
export const CustodyProofSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("qr"), payload: z.string().trim().min(1).max(4096) }).strict(),
  z.object({ kind: z.literal("short-code"), challengeId: IdSchema, code: z.string().trim().length(8) }).strict(),
]);
export const CustodyVerifyInputSchema = z.object({ proof: CustodyProofSchema }).strict();
export const CustodyConfirmInputSchema = z.object({
  proof: CustodyProofSchema,
  photos: z.array(z.object({ ref: z.string().trim().min(1).max(2048), capturedAt: TimestampSchema }).strict()).min(1).max(10),
  connectivity: z.enum(["online", "offline"]).default("online"),
}).strict();
export type CustodyProof = z.infer<typeof CustodyProofSchema>;

const CustodyChallengeSchema = z.object({
  id: IdSchema,
  challengeId: IdSchema,
  action: CustodyActionSchema,
  subjects: CustodySubjectsSchema,
  tripId: IdSchema.optional(),
  pointId: IdSchema.nullish(),
  issuedAt: TimestampSchema,
  expiresAt: TimestampSchema,
});
export const IssuedCustodyChallengeSchema = CustodyChallengeSchema.extend({
  code: z.string().length(8),
  qrPayload: z.string().min(1).max(4096),
});
export const CustodyVerificationSchema = CustodyChallengeSchema.extend({
  consumedAt: TimestampSchema.nullable(),
  valid: z.literal(true),
});
export type IssuedCustodyChallenge = z.infer<typeof IssuedCustodyChallengeSchema>;
export type CustodyVerification = z.infer<typeof CustodyVerificationSchema>;
export const CustodyEventSchema = z.object({
  id: IdSchema,
  eventId: IdSchema,
  tripId: IdSchema.optional(),
  actorId: IdSchema,
  action: CustodyActionSchema,
  connectivity: z.enum(["online", "offline"]),
  state: z.enum(["confirmed", "pending"]),
  status: z.enum(["confirmed", "pending"]),
  photoRefs: z.array(z.string().min(1)),
  occurredAt: TimestampSchema,
  recordedAt: TimestampSchema,
  idempotent: z.boolean(),
});
export type CustodyEvent = z.infer<typeof CustodyEventSchema>;

export function tripRoute(trip: OperatorTrip): GeoPoint[] {
  return (trip.geometry?.coordinates ?? []).map(([longitude, latitude]) => ({ latitude, longitude }));
}
