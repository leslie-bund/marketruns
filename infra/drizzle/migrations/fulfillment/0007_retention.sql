CREATE TABLE "retained_logistics_objects" (
	"id" text PRIMARY KEY NOT NULL,
	"object_key" text NOT NULL,
	"kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"delete_after" timestamp with time zone,
	"status" text DEFAULT 'retained' NOT NULL,
	"hold_reason" text,
	"held_by" text,
	"held_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "retained_logistics_objects_kind_valid" CHECK ("retained_logistics_objects"."kind" IN ('seller-listing', 'custody', 'property')),
	CONSTRAINT "retained_logistics_objects_status_valid" CHECK ("retained_logistics_objects"."status" IN ('retained', 'held', 'deleting', 'deleted')),
	CONSTRAINT "retained_logistics_objects_hold_valid" CHECK ("retained_logistics_objects"."status" <> 'held' OR ("retained_logistics_objects"."held_at" IS NOT NULL AND "retained_logistics_objects"."held_by" IS NOT NULL AND "retained_logistics_objects"."hold_reason" IS NOT NULL)),
	CONSTRAINT "retained_logistics_objects_deleted_valid" CHECK (("retained_logistics_objects"."status" = 'deleted') = ("retained_logistics_objects"."deleted_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "retained_logistics_objects_key_unique" ON "retained_logistics_objects" USING btree ("object_key");--> statement-breakpoint
CREATE INDEX "retained_logistics_objects_due_idx" ON "retained_logistics_objects" USING btree ("status","delete_after");--> statement-breakpoint
CREATE INDEX "retained_logistics_objects_subject_idx" ON "retained_logistics_objects" USING btree ("kind","subject_id");