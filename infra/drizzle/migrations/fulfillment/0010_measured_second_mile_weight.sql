ALTER TABLE "runner_contracts" ADD COLUMN IF NOT EXISTS "weight_capacity_kg" double precision;--> statement-breakpoint
ALTER TABLE "second_mile_loads" ADD COLUMN IF NOT EXISTS "weight_capacity_kg" double precision;--> statement-breakpoint
ALTER TABLE "second_mile_loads" DROP CONSTRAINT "second_mile_loads_capacity_valid";--> statement-breakpoint
ALTER TABLE "second_mile_loads" DROP COLUMN "bag_capacity";--> statement-breakpoint
ALTER TABLE "second_mile_loads" ADD CONSTRAINT "second_mile_loads_declared_bag_count_nonnegative" CHECK ("declared_bag_count" >= 0);--> statement-breakpoint
ALTER TABLE "runner_contracts" ADD CONSTRAINT "runner_contracts_weight_capacity_positive" CHECK ("weight_capacity_kg" IS NULL OR "weight_capacity_kg" > 0);--> statement-breakpoint
ALTER TABLE "second_mile_loads" ADD CONSTRAINT "second_mile_loads_weight_capacity_positive" CHECK ("weight_capacity_kg" IS NULL OR "weight_capacity_kg" > 0);--> statement-breakpoint
CREATE TABLE "sortation_cart_measurements" (
  "cart_id" text NOT NULL,
  "point_id" text NOT NULL,
  "actual_weight_kg" double precision NOT NULL,
  "actual_volume_cm3" double precision NOT NULL,
  "evidence_snapshot" jsonb NOT NULL,
  "measured_by" text NOT NULL,
  "measured_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "sortation_cart_measurements_cart_id_point_id_pk" PRIMARY KEY("cart_id","point_id"),
  CONSTRAINT "sortation_cart_measurements_actual_positive" CHECK ("actual_weight_kg" > 0 AND "actual_volume_cm3" > 0)
);--> statement-breakpoint
ALTER TABLE "sortation_cart_measurements" ADD CONSTRAINT "sortation_cart_measurements_cart_id_fulfillment_carts_cart_id_fk" FOREIGN KEY ("cart_id") REFERENCES "public"."fulfillment_carts"("cart_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sortation_cart_measurements" ADD CONSTRAINT "sortation_cart_measurements_point_id_logistics_network_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sortation_cart_measurements_point_idx" ON "sortation_cart_measurements" USING btree ("point_id");
