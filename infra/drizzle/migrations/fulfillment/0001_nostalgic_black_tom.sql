CREATE TABLE "premises_verification_inspections" (
	"id" text PRIMARY KEY NOT NULL,
	"point_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"kind" text NOT NULL,
	"source" text DEFAULT 'operator' NOT NULL,
	"evidence_refs" text[] NOT NULL,
	"inspector_user_id" text NOT NULL,
	"inspector_participant_id" text,
	"inspected_at" timestamp with time zone NOT NULL,
	"submitted_by_user_id" text NOT NULL,
	"submitted_by_participant_id" text NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"next_due_at" timestamp with time zone NOT NULL,
	"note" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"confirmed_by" text,
	"confirmed_at" timestamp with time zone,
	"review_reason" text,
	"review_evidence_ref" text,
	CONSTRAINT "premises_inspections_kind_valid" CHECK ("premises_verification_inspections"."kind" IN ('initial', 'monthly')),
	CONSTRAINT "premises_inspections_source_valid" CHECK ("premises_verification_inspections"."source" IN ('operator', 'ops')),
	CONSTRAINT "premises_inspections_status_valid" CHECK ("premises_verification_inspections"."status" IN ('pending', 'confirmed', 'rejected')),
	CONSTRAINT "premises_inspections_evidence_required" CHECK (array_length("premises_verification_inspections"."evidence_refs", 1) >= 1),
	CONSTRAINT "premises_inspections_actor_not_forged" CHECK ("premises_verification_inspections"."inspector_user_id" = "premises_verification_inspections"."submitted_by_user_id"),
	CONSTRAINT "premises_inspections_time_valid" CHECK ("premises_verification_inspections"."inspected_at" <= "premises_verification_inspections"."submitted_at" AND "premises_verification_inspections"."next_due_at" = "premises_verification_inspections"."inspected_at" + interval '1 month'),
	CONSTRAINT "premises_inspections_note_valid" CHECK (btrim("premises_verification_inspections"."note") = "premises_verification_inspections"."note" AND char_length("premises_verification_inspections"."note") BETWEEN 1 AND 2000),
	CONSTRAINT "premises_inspections_review_shape" CHECK ((
    "premises_verification_inspections"."status" = 'pending' AND "premises_verification_inspections"."confirmed_by" IS NULL AND "premises_verification_inspections"."confirmed_at" IS NULL AND
    "premises_verification_inspections"."review_reason" IS NULL AND "premises_verification_inspections"."review_evidence_ref" IS NULL
  ) OR (
    "premises_verification_inspections"."status" IN ('confirmed', 'rejected') AND "premises_verification_inspections"."confirmed_by" IS NOT NULL AND "premises_verification_inspections"."confirmed_at" IS NOT NULL AND
    "premises_verification_inspections"."confirmed_at" >= "premises_verification_inspections"."submitted_at" AND "premises_verification_inspections"."review_reason" IS NOT NULL AND
    btrim("premises_verification_inspections"."review_reason") = "premises_verification_inspections"."review_reason" AND char_length("premises_verification_inspections"."review_reason") BETWEEN 1 AND 2000 AND
    "premises_verification_inspections"."review_evidence_ref" IS NOT NULL AND btrim("premises_verification_inspections"."review_evidence_ref") = "premises_verification_inspections"."review_evidence_ref" AND
    char_length("premises_verification_inspections"."review_evidence_ref") BETWEEN 1 AND 2048
  )),
	CONSTRAINT "premises_inspections_no_self_confirmation" CHECK ("premises_verification_inspections"."confirmed_by" IS NULL OR (
    "premises_verification_inspections"."source" = 'ops' AND "premises_verification_inspections"."confirmed_by" = "premises_verification_inspections"."inspector_user_id" AND "premises_verification_inspections"."submitted_by_user_id" = "premises_verification_inspections"."inspector_user_id"
  ) OR (
    "premises_verification_inspections"."confirmed_by" IS NOT NULL AND "premises_verification_inspections"."confirmed_by" <> "premises_verification_inspections"."submitted_by_user_id" AND "premises_verification_inspections"."confirmed_by" <> "premises_verification_inspections"."submitted_by_participant_id" AND
    "premises_verification_inspections"."confirmed_by" <> "premises_verification_inspections"."inspector_user_id" AND
    ("premises_verification_inspections"."inspector_participant_id" IS NULL OR "premises_verification_inspections"."confirmed_by" <> "premises_verification_inspections"."inspector_participant_id")
  ))
);
--> statement-breakpoint
CREATE TABLE "verification_documents" (
	"id" text PRIMARY KEY NOT NULL,
	"point_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"kind" text NOT NULL,
	"evidence_ref" text NOT NULL,
	"submitted_by_user_id" text NOT NULL,
	"submitted_by_participant_id" text NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"valid_until" timestamp with time zone,
	"status" text DEFAULT 'pending' NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"review_reason" text,
	"review_evidence_ref" text,
	CONSTRAINT "verification_documents_kind_valid" CHECK ("verification_documents"."kind" IN ('deed', 'lease', 'land-use', 'utility-bill')),
	CONSTRAINT "verification_documents_status_valid" CHECK ("verification_documents"."status" IN ('pending', 'verified', 'rejected', 'expired')),
	CONSTRAINT "verification_documents_private_evidence" CHECK ("verification_documents"."evidence_ref" LIKE 'r2://archive/evidence/property/%' AND char_length("verification_documents"."evidence_ref") <= 2048),
	CONSTRAINT "verification_documents_lease_validity" CHECK ((
    "verification_documents"."kind" = 'lease' AND "verification_documents"."valid_until" IS NOT NULL AND "verification_documents"."valid_until" > "verification_documents"."submitted_at"
  ) OR (
    "verification_documents"."kind" <> 'lease' AND "verification_documents"."valid_until" IS NULL
  )),
	CONSTRAINT "verification_documents_review_shape" CHECK ((
    "verification_documents"."status" = 'pending' AND "verification_documents"."reviewed_by" IS NULL AND "verification_documents"."reviewed_at" IS NULL AND
    "verification_documents"."review_reason" IS NULL AND "verification_documents"."review_evidence_ref" IS NULL
  ) OR (
    "verification_documents"."status" = 'expired' AND (
      ("verification_documents"."reviewed_by" IS NULL AND "verification_documents"."reviewed_at" IS NULL AND "verification_documents"."review_reason" IS NULL AND "verification_documents"."review_evidence_ref" IS NULL) OR
      ("verification_documents"."reviewed_by" IS NOT NULL AND "verification_documents"."reviewed_at" IS NOT NULL AND "verification_documents"."review_reason" IS NOT NULL AND "verification_documents"."review_evidence_ref" IS NOT NULL)
    )
  ) OR (
    "verification_documents"."status" IN ('verified', 'rejected') AND "verification_documents"."reviewed_by" IS NOT NULL AND "verification_documents"."reviewed_at" IS NOT NULL AND
    "verification_documents"."reviewed_at" >= "verification_documents"."submitted_at" AND "verification_documents"."review_reason" IS NOT NULL AND
    btrim("verification_documents"."review_reason") = "verification_documents"."review_reason" AND char_length("verification_documents"."review_reason") BETWEEN 1 AND 2000 AND
    "verification_documents"."review_evidence_ref" IS NOT NULL AND btrim("verification_documents"."review_evidence_ref") = "verification_documents"."review_evidence_ref" AND
    char_length("verification_documents"."review_evidence_ref") BETWEEN 1 AND 2048
  )),
	CONSTRAINT "verification_documents_no_self_review" CHECK ("verification_documents"."reviewed_by" IS NULL OR (
    "verification_documents"."reviewed_by" <> "verification_documents"."submitted_by_user_id" AND "verification_documents"."reviewed_by" <> "verification_documents"."submitted_by_participant_id"
  ))
);
--> statement-breakpoint
ALTER TABLE "premises_verification_inspections" ADD CONSTRAINT "premises_verification_inspections_point_id_logistics_network_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "verification_documents" ADD CONSTRAINT "verification_documents_point_id_logistics_network_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "premises_inspections_one_pending_kind_unique" ON "premises_verification_inspections" USING btree ("point_id","kind") WHERE "premises_verification_inspections"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "premises_inspections_one_confirmed_initial_unique" ON "premises_verification_inspections" USING btree ("point_id") WHERE "premises_verification_inspections"."kind" = 'initial' AND "premises_verification_inspections"."status" = 'confirmed';--> statement-breakpoint
CREATE UNIQUE INDEX "premises_inspections_actor_time_unique" ON "premises_verification_inspections" USING btree ("point_id","kind","inspector_user_id","inspected_at");--> statement-breakpoint
CREATE INDEX "premises_inspections_review_queue_idx" ON "premises_verification_inspections" USING btree ("status","submitted_at");--> statement-breakpoint
CREATE INDEX "premises_inspections_point_date_idx" ON "premises_verification_inspections" USING btree ("point_id","organization_id","inspected_at");--> statement-breakpoint
CREATE UNIQUE INDEX "verification_documents_evidence_unique" ON "verification_documents" USING btree ("evidence_ref");--> statement-breakpoint
CREATE INDEX "verification_documents_review_queue_idx" ON "verification_documents" USING btree ("status","submitted_at");--> statement-breakpoint
CREATE INDEX "verification_documents_point_kind_idx" ON "verification_documents" USING btree ("point_id","organization_id","kind","status");