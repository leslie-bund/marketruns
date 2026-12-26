CREATE TABLE "runner_presence" (
	"market_id" text NOT NULL,
	"runner_id" text NOT NULL,
	"heartbeat_at" timestamp with time zone NOT NULL,
	"location" jsonb NOT NULL,
	"battery_level" integer NOT NULL,
	"battery_observed_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "runner_presence_market_id_runner_id_pk" PRIMARY KEY("market_id","runner_id"),
	CONSTRAINT "runner_presence_battery_valid" CHECK ("runner_presence"."battery_level" BETWEEN 0 AND 100)
);
--> statement-breakpoint
CREATE INDEX "runner_presence_expiry_idx" ON "runner_presence" USING btree ("expires_at");