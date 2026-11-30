import { z } from "zod";
import { KoboSchema, TimestampSchema } from "./primitives.js";
import { RunnerKindSchema, RunnerOperationalStatusSchema } from "./capabilities.js";
import { RunRecipientSnapshotSchema } from "./delivery-payable.js";

export const TRIP_AUCTION_OFFER_TTL_MS = 2 * 60 * 1000;
export const TRIP_AUCTION_EXPIRY_MS = 10 * 60 * 1000;

export function tripAuctionOfferExpiry(createdAt: number, runAuctionExpiresAt: number): number {
  return Math.min(createdAt + TRIP_AUCTION_OFFER_TTL_MS, runAuctionExpiresAt);
}

export const TripAuctionOfferStatusSchema = z.enum(["open", "selected", "expired"]);
export type TripAuctionOfferStatus = z.infer<typeof TripAuctionOfferStatusSchema>;

/** One binding open offer per Runner per Run. There is no withdrawal or replacement command. */
export const TripAuctionOfferSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  runnerId: z.string().min(1),
  runnerKind: RunnerKindSchema,
  deliveryPriceKobo: KoboSchema,
  operationalStatus: RunnerOperationalStatusSchema,
  status: TripAuctionOfferStatusSchema,
  createdAt: TimestampSchema,
  expiresAt: TimestampSchema,
  selectedAt: TimestampSchema.nullable().optional(),
}).superRefine((offer, context) => {
  if (offer.expiresAt <= offer.createdAt || offer.expiresAt > offer.createdAt + TRIP_AUCTION_OFFER_TTL_MS) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "offer expiry must be within two minutes of creation" });
  }
  if (offer.operationalStatus.runnerId !== offer.runnerId) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "operational status must belong to the offering Runner" });
  }
  if ((offer.status === "selected") !== (offer.selectedAt != null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "selected offers require exactly one selection timestamp" });
  }
});
export type TripAuctionOffer = z.infer<typeof TripAuctionOfferSchema>;

export const AuctionFundingRequirementSchema = z.object({
  selectedPriceKobo: KoboSchema,
  heldDeliveryKobo: KoboSchema,
  requiredTopUpKobo: KoboSchema,
  overHoldKobo: KoboSchema,
}).superRefine((funding, context) => {
  if (funding.requiredTopUpKobo !== Math.max(0, funding.selectedPriceKobo - funding.heldDeliveryKobo) ||
      funding.overHoldKobo !== Math.max(0, funding.heldDeliveryKobo - funding.selectedPriceKobo)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "auction top-up and over-hold must match selected price and actual hold" });
  }
});
export type AuctionFundingRequirement = z.infer<typeof AuctionFundingRequirementSchema>;

/** Lower-price over-hold is left for canonical Settlement; higher price cannot assign before top-up. */
export function auctionFundingRequirement(selectedPriceKobo: number, heldDeliveryKobo: number): AuctionFundingRequirement {
  return AuctionFundingRequirementSchema.parse({
    selectedPriceKobo,
    heldDeliveryKobo,
    requiredTopUpKobo: Math.max(0, selectedPriceKobo - heldDeliveryKobo),
    overHoldKobo: Math.max(0, heldDeliveryKobo - selectedPriceKobo),
  });
}

/** Server-side assignment record. Public selection responses must omit recipient bank details. */
export const TripAuctionSelectionSchema = z.object({
  runId: z.string().min(1),
  offerId: z.string().min(1),
  buyerId: z.string().min(1),
  runnerId: z.string().min(1),
  runnerKind: RunnerKindSchema,
  deliveryPriceKobo: KoboSchema,
  funding: AuctionFundingRequirementSchema,
  recipient: RunRecipientSnapshotSchema,
  selectedAt: TimestampSchema,
}).refine((selection) => selection.funding.selectedPriceKobo === selection.deliveryPriceKobo, {
  message: "funding must use the selected offer price",
});
export type TripAuctionSelection = z.infer<typeof TripAuctionSelectionSchema>;

/** Server-side assignment record. The RunDO serializes first valid acceptance at the routed Floor Rate. */
export const MusterAssignmentSchema = z.object({
  runId: z.string().min(1),
  marketId: z.string().min(1),
  runnerId: z.string().min(1),
  runnerKind: RunnerKindSchema,
  poolId: z.string().min(1).nullable().optional(),
  routedFloorRateKobo: KoboSchema,
  runnerDeliveryBasisKobo: KoboSchema,
  recipient: RunRecipientSnapshotSchema,
  acceptedAt: TimestampSchema,
}).refine((value) => value.runnerDeliveryBasisKobo === value.routedFloorRateKobo, {
  message: "Muster assignment requires the routed Floor Rate",
});
export type MusterAssignment = z.infer<typeof MusterAssignmentSchema>;
