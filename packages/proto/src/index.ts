import { z } from "zod";
import { IntentExpiredSchema, IntentPostedSchema, IntentRecordedSchema } from "./intent.js";
import {
  NegotiationPriceAdjustedSchema,
  ProductOfferedSchema,
  ProductWithdrawnSchema,
} from "./negotiation.js";
import {
  CartUpdatedSchema,
  ProductAcceptedSchema,
} from "./cart.js";
import { StoreRecordedSchema, StoreRegisteredSchema } from "./store.js";
import {
  MarketJoinedSchema,
  MarketMemberRecordedSchema,
  ParticipantOnboardedSchema,
  ParticipantRecordedSchema,
} from "./participant.js";
import { CartRetiredSchema, ProductRetiredSchema } from "./archive.js";
import {
  KycVerificationResultSchema,
  PaymentDispatchRequestedSchema,
  PaymentFundsCapturedSchema,
  PaymentFundsReleasedSchema,
  PaymentHoldPlacedSchema,
  PaymentRefundRequestedSchema,
} from "./payments.js";

export * from "./primitives.js";
export * from "./intent.js";
export * from "./discovery.js";
export * from "./negotiation.js";
export * from "./cart.js";
export * from "./store.js";
export * from "./participant.js";
export * from "./consumer-policy.js";
export * from "./archive.js";
export * from "./payments.js";
export * from "./admin.js";
export * from "./history.js";
export * from "./auth.js";
export * from "./registry.js";
export * from "./notifications.js";
export * from "./capabilities.js";
export * from "./store-governance.js";
export * from "./fulfillment.js";
export * from "./logistics-operations.js";

/**
 * Everything a client (buyer / seller / runner app) may send to the edge,
 * over HTTP or the WebSocket gateways. Discriminated on `type`.
 */
export const ClientCommandSchema = z.discriminatedUnion("type", [
  IntentPostedSchema,
  NegotiationPriceAdjustedSchema,
  ProductAcceptedSchema,
  StoreRegisteredSchema,
  ParticipantOnboardedSchema,
  MarketJoinedSchema,
]);
export type ClientCommand = z.infer<typeof ClientCommandSchema>;

/**
 * Everything the edge may push to clients, or place on queues: live lifecycle
 * events, retirement snapshots (archive queue payloads), and the
 * vendor-neutral payment/KYC notifications (ADR-0009).
 */
export const ServerEventSchema = z.discriminatedUnion("type", [
  IntentRecordedSchema,
  IntentExpiredSchema,
  ProductOfferedSchema,
  ProductWithdrawnSchema,
  NegotiationPriceAdjustedSchema,
  CartUpdatedSchema,
  ProductRetiredSchema,
  CartRetiredSchema,
  PaymentHoldPlacedSchema,
  PaymentFundsCapturedSchema,
  PaymentFundsReleasedSchema,
  PaymentDispatchRequestedSchema,
  PaymentRefundRequestedSchema,
  KycVerificationResultSchema,
  StoreRecordedSchema,
  ParticipantRecordedSchema,
  MarketMemberRecordedSchema,
]);
export type ServerEvent = z.infer<typeof ServerEventSchema>;
