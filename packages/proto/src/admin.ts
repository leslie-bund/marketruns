import { z } from "zod";
import { TimestampSchema } from "./primitives.js";

export const BpsSchema = z.number().int().min(0).max(10_000);
export type Bps = z.infer<typeof BpsSchema>;

export const RetainedMediaStatusSchema = z.enum(["retained", "held", "deleting", "deleted"]);
export type RetainedMediaStatus = z.infer<typeof RetainedMediaStatusSchema>;

export const RetainedMediaViewSchema = z.object({
  id: z.string().min(1),
  subjectType: z.enum(["product", "intent"]),
  subjectId: z.string().min(1),
  captureRef: z.string().min(1),
  objectKey: z.string().min(1),
  mediaKind: z.enum(["image", "video"]),
  ownerId: z.string().min(1).nullable(),
  cartId: z.string().min(1).nullable(),
  status: RetainedMediaStatusSchema,
  retiredAt: TimestampSchema,
  deleteAfter: TimestampSchema,
  holdReason: z.string().nullable(),
  heldBy: z.string().min(1).nullable(),
  heldAt: TimestampSchema.nullable(),
  lastError: z.string().nullable(),
  deletedAt: TimestampSchema.nullable(),
});
export type RetainedMediaView = z.infer<typeof RetainedMediaViewSchema>;

export const RetainedMediaHoldRequestSchema = z.object({
  reason: z.string().trim().min(1).max(500),
  heldBy: z.string().trim().min(1).max(120),
});

export function AdminListSchema<Item extends z.ZodTypeAny>(itemSchema: Item) {
  return z.object({
    items: z.array(itemSchema),
    total: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
    offset: z.number().int().nonnegative(),
  });
}

export const ArchiveQueueStatusSchema = z.enum(["received", "persisted", "retrying", "rejected"]);
export type ArchiveQueueStatus = z.infer<typeof ArchiveQueueStatusSchema>;

export const ArchiveQueueMessageSchema = z.object({
  id: z.string().min(1),
  eventType: z.string().min(1),
  status: ArchiveQueueStatusSchema,
  attempts: z.number().int().positive(),
  requestId: z.string().min(1).nullable(),
  error: z.string().nullable(),
  firstReceivedAt: TimestampSchema,
  updatedAt: TimestampSchema,
  completedAt: TimestampSchema.nullable(),
});
export type ArchiveQueueMessage = z.infer<typeof ArchiveQueueMessageSchema>;

export const ArchiveQueueResponseSchema = z.object({
  items: z.array(ArchiveQueueMessageSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  summary: z.object({
    received: z.number().int().nonnegative(),
    persisted: z.number().int().nonnegative(),
    retrying: z.number().int().nonnegative(),
    rejected: z.number().int().nonnegative(),
    oldestUnresolvedAt: TimestampSchema.nullable(),
  }),
});
export type ArchiveQueueResponse = z.infer<typeof ArchiveQueueResponseSchema>;
