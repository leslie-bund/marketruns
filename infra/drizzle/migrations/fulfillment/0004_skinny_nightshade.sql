CREATE TABLE "logistics_market_points" (
	"point_id" text NOT NULL,
	"market_id" text NOT NULL,
	CONSTRAINT "logistics_market_points_point_id_market_id_pk" PRIMARY KEY("point_id","market_id")
);
--> statement-breakpoint
CREATE TABLE "fulfillment_route_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"trip_id" text NOT NULL,
	"revision" integer NOT NULL,
	"added_delivery_group_id" text,
	"added_package_id" text,
	"old_route_id" text NOT NULL,
	"old_route_version" integer NOT NULL,
	"new_route_id" text NOT NULL,
	"new_route_version" integer NOT NULL,
	"old_geometry" jsonb NOT NULL,
	"new_geometry" jsonb NOT NULL,
	"old_stops" jsonb NOT NULL,
	"new_stops" jsonb NOT NULL,
	"old_distance_meters" double precision NOT NULL,
	"new_distance_meters" double precision NOT NULL,
	"old_duration_ms" bigint NOT NULL,
	"new_duration_ms" bigint NOT NULL,
	"old_runner_payable_kobo" bigint NOT NULL,
	"new_runner_payable_kobo" bigint NOT NULL,
	"old_economics_snapshot" jsonb NOT NULL,
	"new_economics_snapshot" jsonb NOT NULL,
	"old_capacity_snapshot" jsonb NOT NULL,
	"new_capacity_snapshot" jsonb NOT NULL,
	"old_load_snapshot" jsonb NOT NULL,
	"new_load_snapshot" jsonb NOT NULL,
	"actor_id" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fulfillment_route_revisions_added_subject" CHECK (("fulfillment_route_revisions"."added_delivery_group_id" IS NOT NULL) <> ("fulfillment_route_revisions"."added_package_id" IS NOT NULL)),
	CONSTRAINT "fulfillment_route_revisions_sequence_valid" CHECK ("fulfillment_route_revisions"."revision" >= 2 AND "fulfillment_route_revisions"."old_route_version" > 0 AND "fulfillment_route_revisions"."new_route_version" = "fulfillment_route_revisions"."old_route_version" + 1),
	CONSTRAINT "fulfillment_route_revisions_measurements_nonnegative" CHECK ("fulfillment_route_revisions"."old_distance_meters" >= 0 AND "fulfillment_route_revisions"."new_distance_meters" >= 0 AND "fulfillment_route_revisions"."old_duration_ms" >= 0 AND "fulfillment_route_revisions"."new_duration_ms" >= 0),
	CONSTRAINT "fulfillment_route_revisions_payables_nonnegative" CHECK ("fulfillment_route_revisions"."old_runner_payable_kobo" >= 0 AND "fulfillment_route_revisions"."new_runner_payable_kobo" >= 0)
);
--> statement-breakpoint
ALTER TABLE "logistics_market_points" ADD CONSTRAINT "logistics_market_points_point_id_logistics_network_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "logistics_market_points" ADD CONSTRAINT "logistics_market_points_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_route_revisions" ADD CONSTRAINT "fulfillment_route_revisions_trip_id_fulfillment_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."fulfillment_trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "logistics_market_points_market_point_idx" ON "logistics_market_points" USING btree ("market_id","point_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfillment_route_revisions_trip_revision_unique" ON "fulfillment_route_revisions" USING btree ("trip_id","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfillment_route_revisions_one_added_group_unique" ON "fulfillment_route_revisions" USING btree ("trip_id","added_delivery_group_id") WHERE "fulfillment_route_revisions"."added_delivery_group_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "fulfillment_route_revisions_trip_created_idx" ON "fulfillment_route_revisions" USING btree ("trip_id","created_at");