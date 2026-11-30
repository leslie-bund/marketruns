CREATE TABLE "runner_referral_codes" (
	"code" text PRIMARY KEY NOT NULL,
	"runner_id" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	CONSTRAINT "runner_referral_code_valid" CHECK ("runner_referral_codes"."code" ~ '^MR-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{20}$')
);
--> statement-breakpoint
ALTER TABLE "runner_referral_codes" ADD CONSTRAINT "runner_referral_codes_runner_id_participant_profiles_participant_id_fk" FOREIGN KEY ("runner_id") REFERENCES "public"."participant_profiles"("participant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "runner_referral_code_runner_unique" ON "runner_referral_codes" USING btree ("runner_id");