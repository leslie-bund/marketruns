CREATE TABLE "execution_plan_approvals" (
	"plan_id" text NOT NULL,
	"version" integer NOT NULL,
	"point_id" text NOT NULL,
	"approved_by" text NOT NULL,
	"approved_at" timestamp with time zone NOT NULL,
	CONSTRAINT "execution_plan_approvals_plan_id_version_point_id_pk" PRIMARY KEY("plan_id","version","point_id"),
	CONSTRAINT "execution_plan_approvals_version_positive" CHECK ("execution_plan_approvals"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "fulfillment_trip_pallets" (
	"trip_id" text NOT NULL,
	"load_id" text NOT NULL,
	"sequence" integer NOT NULL,
	CONSTRAINT "fulfillment_trip_pallets_trip_id_load_id_pk" PRIMARY KEY("trip_id","load_id"),
	CONSTRAINT "fulfillment_trip_pallets_sequence_positive" CHECK ("fulfillment_trip_pallets"."sequence" > 0)
);
--> statement-breakpoint
CREATE TABLE "runner_contract_history" (
	"id" text NOT NULL,
	"version" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runner_contract_history_id_version_pk" PRIMARY KEY("id","version"),
	CONSTRAINT "runner_contract_history_version_positive" CHECK ("runner_contract_history"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "dispatch_offers" DROP CONSTRAINT "dispatch_offers_status_valid";--> statement-breakpoint
ALTER TABLE "fulfillment_trips" ADD COLUMN "preferred_runner_id" text;--> statement-breakpoint
ALTER TABLE "logistics_network_points" ADD COLUMN "automation_paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "runner_contracts" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "second_mile_loads" ADD COLUMN "pallet_max_weight_kg" double precision;--> statement-breakpoint
ALTER TABLE "second_mile_loads" ADD COLUMN "pallet_max_volume_cm3" double precision;--> statement-breakpoint
ALTER TABLE "second_mile_loads" ADD COLUMN "pallet_max_cart_count" integer;--> statement-breakpoint
ALTER TABLE "second_mile_loads" ADD COLUMN "pallet_max_bag_count" integer;--> statement-breakpoint
ALTER TABLE "execution_plans" ADD COLUMN "origin_point_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "execution_plans" ADD COLUMN "trip_id" text;--> statement-breakpoint
ALTER TABLE "execution_plan_approvals" ADD CONSTRAINT "execution_plan_approvals_point_id_logistics_network_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_trip_pallets" ADD CONSTRAINT "fulfillment_trip_pallets_trip_id_fulfillment_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."fulfillment_trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_trip_pallets" ADD CONSTRAINT "fulfillment_trip_pallets_load_id_second_mile_loads_id_fk" FOREIGN KEY ("load_id") REFERENCES "public"."second_mile_loads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "execution_plan_approvals_point_idx" ON "execution_plan_approvals" USING btree ("point_id","approved_at");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfillment_trip_pallets_sequence_unique" ON "fulfillment_trip_pallets" USING btree ("trip_id","sequence");--> statement-breakpoint
CREATE INDEX "fulfillment_trip_pallets_load_idx" ON "fulfillment_trip_pallets" USING btree ("load_id");--> statement-breakpoint
CREATE INDEX "runner_contract_history_runner_created_idx" ON "runner_contract_history" USING btree ("id","created_at");--> statement-breakpoint
ALTER TABLE "execution_plans" ADD CONSTRAINT "execution_plans_origin_point_id_logistics_network_points_id_fk" FOREIGN KEY ("origin_point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch_offers" ADD CONSTRAINT "dispatch_offers_status_valid" CHECK ("dispatch_offers"."status" IN ('open', 'accepted', 'expired', 'rejected', 'withdrawn'));