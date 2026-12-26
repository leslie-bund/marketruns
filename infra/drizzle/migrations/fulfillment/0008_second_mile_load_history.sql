DROP INDEX IF EXISTS "second_mile_load_carts_one_load_per_cart_unique";--> statement-breakpoint
CREATE INDEX "second_mile_load_carts_cart_idx" ON "second_mile_load_carts" USING btree ("cart_id");
