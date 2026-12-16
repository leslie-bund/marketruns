CREATE TABLE "demurrage_assessments" (
	"id" text PRIMARY KEY NOT NULL,
	"delivery_group_id" text NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"amount_kobo" bigint NOT NULL,
	"status" text DEFAULT 'outstanding' NOT NULL,
	"calculation_snapshot" jsonb NOT NULL,
	"assessed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "demurrage_assessments_period_valid" CHECK ("demurrage_assessments"."period_end" = "demurrage_assessments"."period_start" + interval '24 hours'),
	CONSTRAINT "demurrage_assessments_amount_positive" CHECK ("demurrage_assessments"."amount_kobo" > 0),
	CONSTRAINT "demurrage_assessments_status_valid" CHECK ("demurrage_assessments"."status" IN ('outstanding', 'paid', 'waived')),
	CONSTRAINT "demurrage_assessments_assessment_valid" CHECK ("demurrage_assessments"."assessed_at" >= "demurrage_assessments"."period_start")
);
--> statement-breakpoint
CREATE TABLE "seller_penalties" (
	"id" text PRIMARY KEY NOT NULL,
	"seller_id" text NOT NULL,
	"market_id" text NOT NULL,
	"discrepancy_id" text,
	"amount_kobo" bigint NOT NULL,
	"reason" text NOT NULL,
	"evidence_refs" text[] NOT NULL,
	"reviewed_by" text NOT NULL,
	"reviewed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "seller_penalties_amount_positive" CHECK ("seller_penalties"."amount_kobo" > 0),
	CONSTRAINT "seller_penalties_reason_valid" CHECK (btrim("seller_penalties"."reason") = "seller_penalties"."reason" AND char_length("seller_penalties"."reason") BETWEEN 1 AND 2000),
	CONSTRAINT "seller_penalties_evidence_required" CHECK (array_length("seller_penalties"."evidence_refs", 1) >= 1),
	CONSTRAINT "seller_penalties_review_valid" CHECK ("seller_penalties"."reviewed_at" <= "seller_penalties"."created_at")
);
--> statement-breakpoint
ALTER TABLE "demurrage_assessments" ADD CONSTRAINT "demurrage_assessments_delivery_group_id_delivery_groups_id_fk" FOREIGN KEY ("delivery_group_id") REFERENCES "public"."delivery_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_penalties" ADD CONSTRAINT "seller_penalties_discrepancy_id_packaging_discrepancies_id_fk" FOREIGN KEY ("discrepancy_id") REFERENCES "public"."packaging_discrepancies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "demurrage_assessments_group_period_unique" ON "demurrage_assessments" USING btree ("delivery_group_id","period_start");--> statement-breakpoint
CREATE INDEX "demurrage_assessments_group_status_idx" ON "demurrage_assessments" USING btree ("delivery_group_id","status");--> statement-breakpoint
CREATE INDEX "seller_penalties_seller_reviewed_idx" ON "seller_penalties" USING btree ("seller_id","reviewed_at");--> statement-breakpoint
CREATE INDEX "seller_penalties_market_reviewed_idx" ON "seller_penalties" USING btree ("market_id","reviewed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "seller_penalties_discrepancy_unique" ON "seller_penalties" USING btree ("discrepancy_id") WHERE "seller_penalties"."discrepancy_id" IS NOT NULL;