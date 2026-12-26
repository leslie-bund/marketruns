CREATE TABLE "linked_capture_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"token_digest" text NOT NULL,
	"organization_id" text NOT NULL,
	"point_id" text NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_by_participant_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"capture_ref" text,
	"captured_by_participant_id" text,
	"captured_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "linked_capture_sessions_subject_valid" CHECK ("linked_capture_sessions"."subject_kind" IN ('cart', 'load', 'custody-challenge')),
	CONSTRAINT "linked_capture_sessions_status_valid" CHECK ("linked_capture_sessions"."status" IN ('pending', 'captured')),
	CONSTRAINT "linked_capture_sessions_capture_valid" CHECK ((
    "linked_capture_sessions"."status" = 'pending' AND "linked_capture_sessions"."capture_ref" IS NULL AND "linked_capture_sessions"."captured_by_participant_id" IS NULL AND "linked_capture_sessions"."captured_at" IS NULL
  ) OR (
    "linked_capture_sessions"."status" = 'captured' AND "linked_capture_sessions"."capture_ref" IS NOT NULL AND "linked_capture_sessions"."captured_by_participant_id" IS NOT NULL AND "linked_capture_sessions"."captured_at" IS NOT NULL
  ))
);
--> statement-breakpoint
ALTER TABLE "runner_contracts" DROP CONSTRAINT "runner_contracts_bag_capacity_positive";--> statement-breakpoint
ALTER TABLE "linked_capture_sessions" ADD CONSTRAINT "linked_capture_sessions_point_id_logistics_network_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "linked_capture_sessions_capture_ref_unique" ON "linked_capture_sessions" USING btree ("capture_ref");--> statement-breakpoint
CREATE INDEX "linked_capture_sessions_subject_idx" ON "linked_capture_sessions" USING btree ("subject_kind","subject_id");--> statement-breakpoint
CREATE INDEX "linked_capture_sessions_point_status_idx" ON "linked_capture_sessions" USING btree ("point_id","status");--> statement-breakpoint
CREATE INDEX "linked_capture_sessions_expiry_idx" ON "linked_capture_sessions" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "runner_contracts" DROP COLUMN "bag_capacity";