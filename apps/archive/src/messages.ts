import { CartRetiredSchema, IntentExpiredSchema, ProductRetiredSchema } from "@market-runs/proto";
import { z } from "zod";

const ArchiveMessageSchema = z.union([ProductRetiredSchema, IntentExpiredSchema, CartRetiredSchema]);
export type ArchiveMessage = z.infer<typeof ArchiveMessageSchema>;

export function parseArchiveMessage(body: unknown) {
  if (typeof body === "string") {
    try {
      return ArchiveMessageSchema.safeParse(JSON.parse(body));
    } catch {
      return ArchiveMessageSchema.safeParse(body);
    }
  }
  return ArchiveMessageSchema.safeParse(body);
}
