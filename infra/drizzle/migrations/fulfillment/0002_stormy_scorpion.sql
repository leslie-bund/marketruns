CREATE TABLE "fulfillment_ledger_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"settlement_id" text NOT NULL,
	"account" text NOT NULL,
	"party_id" text,
	"debit_kobo" bigint DEFAULT 0 NOT NULL,
	"credit_kobo" bigint DEFAULT 0 NOT NULL,
	"memo" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fulfillment_ledger_entries_account_valid" CHECK ("fulfillment_ledger_entries"."account" IN ('runner_payable', 'platform_delivery_expense', 'platform_delivery_funding')),
	CONSTRAINT "fulfillment_ledger_entries_single_sided" CHECK (("fulfillment_ledger_entries"."debit_kobo" > 0) <> ("fulfillment_ledger_entries"."credit_kobo" > 0)),
	CONSTRAINT "fulfillment_ledger_entries_amounts_nonnegative" CHECK ("fulfillment_ledger_entries"."debit_kobo" >= 0 AND "fulfillment_ledger_entries"."credit_kobo" >= 0)
);
--> statement-breakpoint
CREATE TABLE "fulfillment_leg_settlements" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"trip_id" text NOT NULL,
	"market_id" text NOT NULL,
	"leg" text NOT NULL,
	"runner_id" text NOT NULL,
	"runner_channel" text NOT NULL,
	"recipient_kind" text NOT NULL,
	"recipient_id" text NOT NULL,
	"recipient_snapshot" jsonb NOT NULL,
	"accepted_runner_payable_kobo" bigint NOT NULL,
	"inputs" jsonb NOT NULL,
	"outcome" jsonb NOT NULL,
	"provider_leg" jsonb NOT NULL,
	"evidence_snapshot" jsonb NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"last_execution_status" text DEFAULT 'earned' NOT NULL,
	"last_execution_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fulfillment_leg_settlements_leg_valid" CHECK ("fulfillment_leg_settlements"."leg" IN ('first-mile', 'last-mile')),
	CONSTRAINT "fulfillment_leg_settlements_channel_valid" CHECK ("fulfillment_leg_settlements"."runner_channel" IN ('internal', 'gig')),
	CONSTRAINT "fulfillment_leg_settlements_recipient_valid" CHECK (("fulfillment_leg_settlements"."runner_channel" = 'internal' AND "fulfillment_leg_settlements"."recipient_kind" = 'pool') OR ("fulfillment_leg_settlements"."runner_channel" = 'gig' AND "fulfillment_leg_settlements"."recipient_kind" = 'participant' AND "fulfillment_leg_settlements"."recipient_id" = "fulfillment_leg_settlements"."runner_id")),
	CONSTRAINT "fulfillment_leg_settlements_payable_positive" CHECK ("fulfillment_leg_settlements"."accepted_runner_payable_kobo" > 0),
	CONSTRAINT "fulfillment_leg_settlements_execution_valid" CHECK ("fulfillment_leg_settlements"."last_execution_status" IN ('earned', 'pending', 'sent', 'queued', 'completed', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "fulfillment_payout_cycle_legs" (
	"cycle_id" text NOT NULL,
	"settlement_id" text NOT NULL,
	"amount_kobo" bigint NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"provider_ref" text,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fulfillment_payout_cycle_legs_cycle_id_settlement_id_pk" PRIMARY KEY("cycle_id","settlement_id"),
	CONSTRAINT "fulfillment_payout_cycle_legs_amount_positive" CHECK ("fulfillment_payout_cycle_legs"."amount_kobo" > 0),
	CONSTRAINT "fulfillment_payout_cycle_legs_status_valid" CHECK ("fulfillment_payout_cycle_legs"."status" IN ('pending', 'sent', 'queued', 'completed', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "fulfillment_payout_cycles" (
	"id" text PRIMARY KEY NOT NULL,
	"market_id" text NOT NULL,
	"channel" text NOT NULL,
	"recipient_kind" text NOT NULL,
	"recipient_id" text NOT NULL,
	"schedule_id" text NOT NULL,
	"schedule_version" integer NOT NULL,
	"schedule_snapshot" jsonb NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"cutoff_at" timestamp with time zone NOT NULL,
	"process_at" timestamp with time zone NOT NULL,
	"total_kobo" bigint NOT NULL,
	"status" text DEFAULT 'committed' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fulfillment_payout_cycles_channel_valid" CHECK ("fulfillment_payout_cycles"."channel" IN ('internal', 'gig')),
	CONSTRAINT "fulfillment_payout_cycles_recipient_valid" CHECK ("fulfillment_payout_cycles"."recipient_kind" IN ('pool', 'participant')),
	CONSTRAINT "fulfillment_payout_cycles_period_valid" CHECK ("fulfillment_payout_cycles"."period_start" < "fulfillment_payout_cycles"."cutoff_at" AND "fulfillment_payout_cycles"."cutoff_at" <= "fulfillment_payout_cycles"."process_at"),
	CONSTRAINT "fulfillment_payout_cycles_total_positive" CHECK ("fulfillment_payout_cycles"."total_kobo" > 0),
	CONSTRAINT "fulfillment_payout_cycles_status_valid" CHECK ("fulfillment_payout_cycles"."status" IN ('committed', 'enqueued', 'processing', 'completed', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "fulfillment_payout_schedules" (
	"id" text NOT NULL,
	"version" integer NOT NULL,
	"market_id" text NOT NULL,
	"channel" text NOT NULL,
	"time_zone" text DEFAULT 'Africa/Lagos' NOT NULL,
	"cutoff_weekday" integer DEFAULT 0 NOT NULL,
	"cutoff_hour" integer DEFAULT 23 NOT NULL,
	"cutoff_minute" integer DEFAULT 59 NOT NULL,
	"processing_weekday" integer DEFAULT 1 NOT NULL,
	"processing_hour" integer DEFAULT 0 NOT NULL,
	"processing_minute" integer DEFAULT 0 NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fulfillment_payout_schedules_id_version_pk" PRIMARY KEY("id","version"),
	CONSTRAINT "fulfillment_payout_schedules_channel_valid" CHECK ("fulfillment_payout_schedules"."channel" IN ('internal', 'gig')),
	CONSTRAINT "fulfillment_payout_schedules_version_positive" CHECK ("fulfillment_payout_schedules"."version" > 0),
	CONSTRAINT "fulfillment_payout_schedules_weekdays_valid" CHECK ("fulfillment_payout_schedules"."cutoff_weekday" BETWEEN 0 AND 6 AND "fulfillment_payout_schedules"."processing_weekday" BETWEEN 0 AND 6),
	CONSTRAINT "fulfillment_payout_schedules_times_valid" CHECK ("fulfillment_payout_schedules"."cutoff_hour" BETWEEN 0 AND 23 AND "fulfillment_payout_schedules"."processing_hour" BETWEEN 0 AND 23 AND "fulfillment_payout_schedules"."cutoff_minute" BETWEEN 0 AND 59 AND "fulfillment_payout_schedules"."processing_minute" BETWEEN 0 AND 59),
	CONSTRAINT "fulfillment_payout_schedules_processing_after_cutoff" CHECK ("fulfillment_payout_schedules"."processing_weekday" <> "fulfillment_payout_schedules"."cutoff_weekday" OR ("fulfillment_payout_schedules"."processing_hour" * 60 + "fulfillment_payout_schedules"."processing_minute") > ("fulfillment_payout_schedules"."cutoff_hour" * 60 + "fulfillment_payout_schedules"."cutoff_minute"))
);
--> statement-breakpoint
ALTER TABLE "fulfillment_ledger_entries" ADD CONSTRAINT "fulfillment_ledger_entries_settlement_id_fulfillment_leg_settlements_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."fulfillment_leg_settlements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_leg_settlements" ADD CONSTRAINT "fulfillment_leg_settlements_assignment_id_dispatch_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."dispatch_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_leg_settlements" ADD CONSTRAINT "fulfillment_leg_settlements_trip_id_fulfillment_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."fulfillment_trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_payout_cycle_legs" ADD CONSTRAINT "fulfillment_payout_cycle_legs_cycle_id_fulfillment_payout_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."fulfillment_payout_cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_payout_cycle_legs" ADD CONSTRAINT "fulfillment_payout_cycle_legs_settlement_id_fulfillment_leg_settlements_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."fulfillment_leg_settlements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fulfillment_ledger_entries_settlement_idx" ON "fulfillment_ledger_entries" USING btree ("settlement_id");--> statement-breakpoint
CREATE INDEX "fulfillment_ledger_entries_account_party_idx" ON "fulfillment_ledger_entries" USING btree ("account","party_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfillment_leg_settlements_assignment_unique" ON "fulfillment_leg_settlements" USING btree ("assignment_id");--> statement-breakpoint
CREATE INDEX "fulfillment_leg_settlements_eligibility_idx" ON "fulfillment_leg_settlements" USING btree ("last_execution_status","completed_at");--> statement-breakpoint
CREATE INDEX "fulfillment_leg_settlements_recipient_idx" ON "fulfillment_leg_settlements" USING btree ("market_id","runner_channel","recipient_kind","recipient_id","completed_at");--> statement-breakpoint
CREATE INDEX "fulfillment_payout_cycle_legs_settlement_status_idx" ON "fulfillment_payout_cycle_legs" USING btree ("settlement_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfillment_payout_cycles_recipient_cutoff_unique" ON "fulfillment_payout_cycles" USING btree ("market_id","channel","recipient_kind","recipient_id","cutoff_at");--> statement-breakpoint
CREATE INDEX "fulfillment_payout_cycles_status_process_idx" ON "fulfillment_payout_cycles" USING btree ("status","process_at");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfillment_payout_schedules_market_channel_version_unique" ON "fulfillment_payout_schedules" USING btree ("market_id","channel","version");--> statement-breakpoint
CREATE INDEX "fulfillment_payout_schedules_effective_idx" ON "fulfillment_payout_schedules" USING btree ("market_id","channel","effective_from");