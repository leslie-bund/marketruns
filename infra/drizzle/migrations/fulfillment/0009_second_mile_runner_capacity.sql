ALTER TABLE "runner_contracts" ADD COLUMN IF NOT EXISTS "bag_capacity" integer;--> statement-breakpoint
ALTER TABLE "runner_contracts" ADD CONSTRAINT "runner_contracts_bag_capacity_positive" CHECK ("bag_capacity" IS NULL OR "bag_capacity" > 0);
