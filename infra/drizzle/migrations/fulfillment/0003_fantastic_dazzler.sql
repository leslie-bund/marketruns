CREATE TABLE "fulfillment_final_handoffs" (
	"cart_id" text PRIMARY KEY NOT NULL,
	"delivery_group_id" text NOT NULL,
	"market_id" text NOT NULL,
	"buyer_id" text NOT NULL,
	"custody_event_id" text NOT NULL,
	"trip_id" text,
	"action" text NOT NULL,
	"evidence_snapshot" jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"dispute_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fulfillment_final_handoffs_action_valid" CHECK ("fulfillment_final_handoffs"."action" IN ('delivery', 'collection')),
	CONSTRAINT "fulfillment_final_handoffs_dispute_clock_valid" CHECK ("fulfillment_final_handoffs"."dispute_at" = "fulfillment_final_handoffs"."occurred_at" + interval '30 minutes')
);
--> statement-breakpoint
CREATE TABLE "fulfillment_order_disputes" (
	"id" text PRIMARY KEY NOT NULL,
	"cart_id" text NOT NULL,
	"opened_by" text NOT NULL,
	"reason" text NOT NULL,
	"evidence_refs" text[] NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"resolution" jsonb,
	"resolved_by" text,
	"resolved_at" timestamp with time zone,
	"resolution_evidence_refs" text[],
	CONSTRAINT "fulfillment_order_disputes_status_valid" CHECK ("fulfillment_order_disputes"."status" IN ('open', 'resolved')),
	CONSTRAINT "fulfillment_order_disputes_evidence_required" CHECK (array_length("fulfillment_order_disputes"."evidence_refs", 1) >= 1),
	CONSTRAINT "fulfillment_order_disputes_reason_valid" CHECK (btrim("fulfillment_order_disputes"."reason") = "fulfillment_order_disputes"."reason" AND char_length("fulfillment_order_disputes"."reason") BETWEEN 1 AND 2000),
	CONSTRAINT "fulfillment_order_disputes_resolution_shape" CHECK ((
    "fulfillment_order_disputes"."status" = 'open' AND "fulfillment_order_disputes"."resolution" IS NULL AND "fulfillment_order_disputes"."resolved_by" IS NULL AND "fulfillment_order_disputes"."resolved_at" IS NULL AND "fulfillment_order_disputes"."resolution_evidence_refs" IS NULL
  ) OR (
    "fulfillment_order_disputes"."status" = 'resolved' AND "fulfillment_order_disputes"."resolution" IS NOT NULL AND "fulfillment_order_disputes"."resolved_by" IS NOT NULL AND "fulfillment_order_disputes"."resolved_at" IS NOT NULL AND
    array_length("fulfillment_order_disputes"."resolution_evidence_refs", 1) >= 1 AND "fulfillment_order_disputes"."resolved_at" >= "fulfillment_order_disputes"."opened_at"
  ))
);
--> statement-breakpoint
CREATE TABLE "fulfillment_order_ledger_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"settlement_id" text NOT NULL,
	"account" text NOT NULL,
	"party_id" text,
	"debit_kobo" bigint DEFAULT 0 NOT NULL,
	"credit_kobo" bigint DEFAULT 0 NOT NULL,
	"memo" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fulfillment_order_ledger_account_valid" CHECK ("fulfillment_order_ledger_entries"."account" IN ('buyer_capture', 'seller_payable', 'platform_revenue', 'buyer_refund')),
	CONSTRAINT "fulfillment_order_ledger_single_sided" CHECK (("fulfillment_order_ledger_entries"."debit_kobo" > 0) <> ("fulfillment_order_ledger_entries"."credit_kobo" > 0)),
	CONSTRAINT "fulfillment_order_ledger_amounts_nonnegative" CHECK ("fulfillment_order_ledger_entries"."debit_kobo" >= 0 AND "fulfillment_order_ledger_entries"."credit_kobo" >= 0)
);
--> statement-breakpoint
CREATE TABLE "fulfillment_order_settlements" (
	"id" text PRIMARY KEY NOT NULL,
	"cart_id" text NOT NULL,
	"delivery_group_id" text NOT NULL,
	"market_id" text NOT NULL,
	"buyer_id" text NOT NULL,
	"custody_event_id" text NOT NULL,
	"trip_id" text,
	"dispute_id" text,
	"buyer_hold_kobo" bigint NOT NULL,
	"goods_kobo" bigint NOT NULL,
	"delivery_kobo" bigint NOT NULL,
	"inputs" jsonb NOT NULL,
	"outcome" jsonb NOT NULL,
	"provider_legs" jsonb NOT NULL,
	"refund_request" jsonb,
	"evidence_snapshot" jsonb NOT NULL,
	"dispute_resolution_snapshot" jsonb,
	"policy_snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fulfillment_order_settlements_amounts_valid" CHECK ("fulfillment_order_settlements"."buyer_hold_kobo" >= 0 AND "fulfillment_order_settlements"."goods_kobo" >= 0 AND "fulfillment_order_settlements"."delivery_kobo" >= 0 AND "fulfillment_order_settlements"."buyer_hold_kobo" >= "fulfillment_order_settlements"."goods_kobo" + "fulfillment_order_settlements"."delivery_kobo")
);
--> statement-breakpoint
ALTER TABLE "fulfillment_final_handoffs" ADD CONSTRAINT "fulfillment_final_handoffs_cart_id_fulfillment_carts_cart_id_fk" FOREIGN KEY ("cart_id") REFERENCES "public"."fulfillment_carts"("cart_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_final_handoffs" ADD CONSTRAINT "fulfillment_final_handoffs_delivery_group_id_delivery_groups_id_fk" FOREIGN KEY ("delivery_group_id") REFERENCES "public"."delivery_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_final_handoffs" ADD CONSTRAINT "fulfillment_final_handoffs_custody_event_id_custody_events_id_fk" FOREIGN KEY ("custody_event_id") REFERENCES "public"."custody_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_final_handoffs" ADD CONSTRAINT "fulfillment_final_handoffs_trip_id_fulfillment_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."fulfillment_trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_order_disputes" ADD CONSTRAINT "fulfillment_order_disputes_cart_id_fulfillment_carts_cart_id_fk" FOREIGN KEY ("cart_id") REFERENCES "public"."fulfillment_carts"("cart_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_order_ledger_entries" ADD CONSTRAINT "fulfillment_order_ledger_entries_settlement_id_fulfillment_order_settlements_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."fulfillment_order_settlements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_order_settlements" ADD CONSTRAINT "fulfillment_order_settlements_cart_id_fulfillment_carts_cart_id_fk" FOREIGN KEY ("cart_id") REFERENCES "public"."fulfillment_carts"("cart_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_order_settlements" ADD CONSTRAINT "fulfillment_order_settlements_delivery_group_id_delivery_groups_id_fk" FOREIGN KEY ("delivery_group_id") REFERENCES "public"."delivery_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_order_settlements" ADD CONSTRAINT "fulfillment_order_settlements_custody_event_id_custody_events_id_fk" FOREIGN KEY ("custody_event_id") REFERENCES "public"."custody_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_order_settlements" ADD CONSTRAINT "fulfillment_order_settlements_trip_id_fulfillment_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."fulfillment_trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_order_settlements" ADD CONSTRAINT "fulfillment_order_settlements_dispute_id_fulfillment_order_disputes_id_fk" FOREIGN KEY ("dispute_id") REFERENCES "public"."fulfillment_order_disputes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fulfillment_final_handoffs_due_idx" ON "fulfillment_final_handoffs" USING btree ("dispute_at","cart_id");--> statement-breakpoint
CREATE INDEX "fulfillment_final_handoffs_group_idx" ON "fulfillment_final_handoffs" USING btree ("delivery_group_id","occurred_at");--> statement-breakpoint
CREATE INDEX "fulfillment_final_handoffs_event_idx" ON "fulfillment_final_handoffs" USING btree ("custody_event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfillment_order_disputes_one_open_cart_unique" ON "fulfillment_order_disputes" USING btree ("cart_id") WHERE "fulfillment_order_disputes"."status" = 'open';--> statement-breakpoint
CREATE INDEX "fulfillment_order_disputes_cart_status_idx" ON "fulfillment_order_disputes" USING btree ("cart_id","status","opened_at");--> statement-breakpoint
CREATE INDEX "fulfillment_order_ledger_settlement_idx" ON "fulfillment_order_ledger_entries" USING btree ("settlement_id");--> statement-breakpoint
CREATE INDEX "fulfillment_order_ledger_account_party_idx" ON "fulfillment_order_ledger_entries" USING btree ("account","party_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfillment_order_settlements_cart_unique" ON "fulfillment_order_settlements" USING btree ("cart_id");--> statement-breakpoint
CREATE INDEX "fulfillment_order_settlements_group_idx" ON "fulfillment_order_settlements" USING btree ("delivery_group_id","created_at");--> statement-breakpoint
CREATE INDEX "fulfillment_order_settlements_market_idx" ON "fulfillment_order_settlements" USING btree ("market_id","created_at");