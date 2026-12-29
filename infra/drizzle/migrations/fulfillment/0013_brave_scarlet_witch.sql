CREATE TABLE "execution_plans" (
	"id" text NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"reason" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "execution_plans_version_positive" CHECK ("execution_plans"."version" > 0),
	CONSTRAINT "execution_plans_status_valid" CHECK ("execution_plans"."status" IN ('draft', 'approved', 'offered', 'assigned', 'in-progress', 'completed', 'cancelled')),
	CONSTRAINT "execution_plans_reason_valid" CHECK (btrim("execution_plans"."reason") = "execution_plans"."reason" AND char_length("execution_plans"."reason") BETWEEN 1 AND 2000)
);
--> statement-breakpoint
CREATE TABLE "logistics_route_restrictions" (
	"id" text PRIMARY KEY NOT NULL,
	"origin_point_id" text NOT NULL,
	"destination_point_id" text NOT NULL,
	"reason" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"effective_to" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "logistics_route_restrictions_endpoints_differ" CHECK ("logistics_route_restrictions"."origin_point_id" <> "logistics_route_restrictions"."destination_point_id"),
	CONSTRAINT "logistics_route_restrictions_reason_valid" CHECK (btrim("logistics_route_restrictions"."reason") = "logistics_route_restrictions"."reason" AND char_length("logistics_route_restrictions"."reason") BETWEEN 1 AND 2000),
	CONSTRAINT "logistics_route_restrictions_effective_range_valid" CHECK ("logistics_route_restrictions"."effective_to" IS NULL OR "logistics_route_restrictions"."effective_to" > "logistics_route_restrictions"."effective_from")
);
--> statement-breakpoint
CREATE TABLE "market_pallet_policies" (
	"market_id" text PRIMARY KEY NOT NULL,
	"max_weight_kg" double precision NOT NULL,
	"max_volume_cm3" double precision NOT NULL,
	"max_cart_count" integer,
	"max_bag_count" integer,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_pallet_policies_weight_valid" CHECK ("market_pallet_policies"."max_weight_kg" > 0),
	CONSTRAINT "market_pallet_policies_volume_valid" CHECK ("market_pallet_policies"."max_volume_cm3" > 0),
	CONSTRAINT "market_pallet_policies_counts_valid" CHECK (("market_pallet_policies"."max_cart_count" IS NULL OR "market_pallet_policies"."max_cart_count" > 0) AND ("market_pallet_policies"."max_bag_count" IS NULL OR "market_pallet_policies"."max_bag_count" > 0))
);
--> statement-breakpoint
ALTER TABLE "fulfillment_leg_settlements" DROP CONSTRAINT "fulfillment_leg_settlements_leg_valid";--> statement-breakpoint
ALTER TABLE "runner_contracts" DROP CONSTRAINT "runner_contracts_second_mile_shape";--> statement-breakpoint
ALTER TABLE "fulfillment_trip_stops" ADD COLUMN "manifest" jsonb;--> statement-breakpoint
ALTER TABLE "fulfillment_trips" ADD COLUMN "execution_plan_id" text;--> statement-breakpoint
ALTER TABLE "fulfillment_trips" ADD COLUMN "execution_plan_version" integer;--> statement-breakpoint
ALTER TABLE "fulfillment_trips" ADD COLUMN "offer_trigger" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "fulfillment_trips" ADD COLUMN "fixed_runner_payable_kobo" bigint;--> statement-breakpoint
ALTER TABLE "fulfillment_trips" ADD COLUMN "payable_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "runner_contracts" ADD COLUMN "volume_capacity_cm3" double precision;--> statement-breakpoint
ALTER TABLE "second_mile_loads" ADD COLUMN "market_id" text;--> statement-breakpoint
ALTER TABLE "second_mile_loads" ADD COLUMN "volume_capacity_cm3" double precision;--> statement-breakpoint
ALTER TABLE "second_mile_loads" ADD COLUMN "ready_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "second_mile_loads" ADD COLUMN "offer_trigger" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "logistics_route_restrictions" ADD CONSTRAINT "logistics_route_restrictions_origin_point_id_logistics_network_points_id_fk" FOREIGN KEY ("origin_point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "logistics_route_restrictions" ADD CONSTRAINT "logistics_route_restrictions_destination_point_id_logistics_network_points_id_fk" FOREIGN KEY ("destination_point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "execution_plans_status_created_idx" ON "execution_plans" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "logistics_route_restrictions_one_active_pair_unique" ON "logistics_route_restrictions" USING btree ("origin_point_id","destination_point_id") WHERE "logistics_route_restrictions"."active" = true;--> statement-breakpoint
CREATE INDEX "logistics_route_restrictions_active_idx" ON "logistics_route_restrictions" USING btree ("active","effective_from","effective_to");--> statement-breakpoint
ALTER TABLE "fulfillment_leg_settlements" ADD CONSTRAINT "fulfillment_leg_settlements_leg_valid" CHECK ("fulfillment_leg_settlements"."leg" IN ('first-mile', 'second-mile', 'last-mile'));--> statement-breakpoint
ALTER TABLE "fulfillment_trips" ADD CONSTRAINT "fulfillment_trips_execution_version_positive" CHECK ("fulfillment_trips"."execution_plan_version" IS NULL OR "fulfillment_trips"."execution_plan_version" > 0);--> statement-breakpoint
ALTER TABLE "fulfillment_trips" ADD CONSTRAINT "fulfillment_trips_offer_trigger_valid" CHECK ("fulfillment_trips"."offer_trigger" IN ('manual', 'pallet-ready', 'market-close'));--> statement-breakpoint
ALTER TABLE "fulfillment_trips" ADD CONSTRAINT "fulfillment_trips_fixed_payable_valid" CHECK ("fulfillment_trips"."fixed_runner_payable_kobo" IS NULL OR "fulfillment_trips"."fixed_runner_payable_kobo" > 0);--> statement-breakpoint
ALTER TABLE "runner_contracts" ADD CONSTRAINT "runner_contracts_volume_capacity_positive" CHECK ("runner_contracts"."volume_capacity_cm3" IS NULL OR "runner_contracts"."volume_capacity_cm3" > 0);--> statement-breakpoint
ALTER TABLE "runner_contracts" ADD CONSTRAINT "runner_contracts_second_mile_shape" CHECK ("runner_contracts"."leg" <> 'second-mile' OR ("runner_contracts"."fixed_consignment_fee_kobo" IS NULL AND "runner_contracts"."rate_amount_kobo" >= 0 AND "runner_contracts"."rate_weight_amount" > 0 AND "runner_contracts"."rate_weight_unit_kg" > 0 AND "runner_contracts"."rate_distance_km" > 0 AND "runner_contracts"."weight_capacity_kg" > 0 AND "runner_contracts"."volume_capacity_cm3" > 0 AND "runner_contracts"."floor_rate" IS NULL));--> statement-breakpoint
ALTER TABLE "second_mile_loads" ADD CONSTRAINT "second_mile_loads_volume_capacity_positive" CHECK ("second_mile_loads"."volume_capacity_cm3" IS NULL OR "second_mile_loads"."volume_capacity_cm3" > 0);--> statement-breakpoint
ALTER TABLE "second_mile_loads" ADD CONSTRAINT "second_mile_loads_offer_trigger_valid" CHECK ("second_mile_loads"."offer_trigger" IN ('manual', 'pallet-ready', 'market-close'));