ALTER TABLE "markets" ADD COLUMN "muster_policy_updated_by" text;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "muster_policy_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "muster_assignments" ADD COLUMN "market_id" text;--> statement-breakpoint
ALTER TABLE "muster_assignments" ADD CONSTRAINT "muster_assignments_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;