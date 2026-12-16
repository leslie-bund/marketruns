import { check, index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const retainedLogisticsObjects = pgTable("retained_logistics_objects", {
  id: text("id").primaryKey(),
  objectKey: text("object_key").notNull(),
  kind: text("kind").notNull(),
  subjectId: text("subject_id").notNull(),
  deleteAfter: timestamp("delete_after", { withTimezone: true }),
  status: text("status").notNull().default("retained"),
  holdReason: text("hold_reason"),
  heldBy: text("held_by"),
  heldAt: timestamp("held_at", { withTimezone: true }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("retained_logistics_objects_key_unique").on(table.objectKey),
  index("retained_logistics_objects_due_idx").on(table.status, table.deleteAfter),
  index("retained_logistics_objects_subject_idx").on(table.kind, table.subjectId),
  check("retained_logistics_objects_kind_valid", sql`${table.kind} IN ('seller-listing', 'custody', 'property')`),
  check("retained_logistics_objects_status_valid", sql`${table.status} IN ('retained', 'held', 'deleting', 'deleted')`),
  check("retained_logistics_objects_hold_valid", sql`${table.status} <> 'held' OR (${table.heldAt} IS NOT NULL AND ${table.heldBy} IS NOT NULL AND ${table.holdReason} IS NOT NULL)`),
  check("retained_logistics_objects_deleted_valid", sql`(${table.status} = 'deleted') = (${table.deletedAt} IS NOT NULL)`),
]);
