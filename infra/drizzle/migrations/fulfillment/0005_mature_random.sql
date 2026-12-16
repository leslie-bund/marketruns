CREATE TABLE "fulfillment_cart_paths" (
	"cart_id" text PRIMARY KEY NOT NULL,
	"delivery_group_id" text NOT NULL,
	"origin_market_id" text NOT NULL,
	"first_sortation_point_id" text NOT NULL,
	"final_consolidation_point_id" text NOT NULL,
	"point_ids" text[] NOT NULL,
	"edge_ids" text[] NOT NULL,
	"path_snapshot" jsonb NOT NULL,
	"total_estimated_cost_kobo" bigint NOT NULL,
	"total_estimated_duration_ms" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fulfillment_cart_paths_measurements_nonnegative" CHECK ("fulfillment_cart_paths"."total_estimated_cost_kobo" >= 0 AND "fulfillment_cart_paths"."total_estimated_duration_ms" >= 0)
);
--> statement-breakpoint
DROP INDEX "fulfillment_trips_second_mile_load_unique";--> statement-breakpoint
ALTER TABLE "fulfillment_cart_paths" ADD CONSTRAINT "fulfillment_cart_paths_cart_id_fulfillment_carts_cart_id_fk" FOREIGN KEY ("cart_id") REFERENCES "public"."fulfillment_carts"("cart_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_cart_paths" ADD CONSTRAINT "fulfillment_cart_paths_delivery_group_id_delivery_groups_id_fk" FOREIGN KEY ("delivery_group_id") REFERENCES "public"."delivery_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_cart_paths" ADD CONSTRAINT "fulfillment_cart_paths_first_sortation_point_id_logistics_network_points_id_fk" FOREIGN KEY ("first_sortation_point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_cart_paths" ADD CONSTRAINT "fulfillment_cart_paths_final_consolidation_point_id_logistics_network_points_id_fk" FOREIGN KEY ("final_consolidation_point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fulfillment_cart_paths_group_idx" ON "fulfillment_cart_paths" USING btree ("delivery_group_id","created_at");--> statement-breakpoint
CREATE INDEX "fulfillment_cart_paths_first_sortation_idx" ON "fulfillment_cart_paths" USING btree ("first_sortation_point_id","created_at");--> statement-breakpoint
CREATE INDEX "fulfillment_cart_paths_final_consolidation_idx" ON "fulfillment_cart_paths" USING btree ("final_consolidation_point_id","created_at");--> statement-breakpoint
CREATE INDEX "fulfillment_trips_second_mile_load_idx" ON "fulfillment_trips" USING btree ("second_mile_load_id") WHERE "fulfillment_trips"."second_mile_load_id" IS NOT NULL;