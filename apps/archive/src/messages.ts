import {
  CartRetiredSchema,
  IntentExpiredSchema,
  KoboSchema,
  PlatformDeliveryPayableRecordedSchema,
  PlatformDeliveryPayableSchema,
  ProductRetiredSchema,
  RunExpiredSchema,
  RunRetiredSchema,
  RunStartedSchema,
  SettlementReleasedSchema,
} from "@market-runs/proto";
import { z } from "zod";

const SettlementReleasedArchiveSchema = SettlementReleasedSchema.extend({
  excessHoldRefundKobo: KoboSchema.optional(),
  platformDeliveryPayableKobo: KoboSchema.optional(),
  platformDeliveryRetainedKobo: KoboSchema.optional(),
  platformDeliveryPayable: PlatformDeliveryPayableSchema.optional(),
  inputs: SettlementReleasedSchema.shape.inputs.and(z.object({ buyerHoldKobo: KoboSchema.optional() })),
});

const ArchiveMessageSchema = ProductRetiredSchema
  .or(IntentExpiredSchema)
  .or(CartRetiredSchema)
  .or(RunStartedSchema)
  .or(RunRetiredSchema)
  .or(RunExpiredSchema)
  .or(SettlementReleasedArchiveSchema)
  .or(PlatformDeliveryPayableRecordedSchema);

export type ArchiveMessage = z.infer<typeof ArchiveMessageSchema>;

/**
 * Queue bodies arrive as JSON strings (the DOs serialize with
 * serializeEvent); accept both the string and the already-parsed object so
 * the consumer never dead-letters its own wire format.
 */
export function parseArchiveMessage(body: unknown) {
  if (typeof body === "string") {
    let raw: unknown;
    try {
      raw = JSON.parse(body);
    } catch {
      return ArchiveMessageSchema.safeParse(body);
    }
    return ArchiveMessageSchema.safeParse(raw);
  }
  return ArchiveMessageSchema.safeParse(body);
}
