CREATE TABLE "participant_auth_native_grant" (
	"request_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "participant_auth_native_grant_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "participant_auth_native_grant_code_hash_valid" CHECK ("participant_auth_native_grant"."code_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "participant_auth_native_grant_expiry_valid" CHECK ("participant_auth_native_grant"."expires_at" > "participant_auth_native_grant"."created_at")
);
--> statement-breakpoint
CREATE TABLE "participant_auth_native_request" (
	"id" text PRIMARY KEY NOT NULL,
	"code_challenge" text NOT NULL,
	"method" text DEFAULT 'unspecified' NOT NULL,
	"callback_mode" text DEFAULT 'app' NOT NULL,
	"redirect_uri" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "participant_auth_native_request_challenge_valid" CHECK ("participant_auth_native_request"."code_challenge" ~ '^[A-Za-z0-9_-]{43}$'),
	CONSTRAINT "participant_auth_native_request_method_valid" CHECK ("participant_auth_native_request"."method" IN ('magic-link', 'google', 'apple', 'unspecified')),
	CONSTRAINT "participant_auth_native_request_callback_mode_valid" CHECK ("participant_auth_native_request"."callback_mode" = 'app'),
	CONSTRAINT "participant_auth_native_request_expiry_valid" CHECK ("participant_auth_native_request"."expires_at" > "participant_auth_native_request"."created_at")
);
--> statement-breakpoint
ALTER TABLE "participant_auth_native_grant" ADD CONSTRAINT "participant_auth_native_grant_request_id_participant_auth_native_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."participant_auth_native_request"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "participant_auth_native_grant" ADD CONSTRAINT "participant_auth_native_grant_user_id_participant_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."participant_auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "participant_auth_native_grant_user_idx" ON "participant_auth_native_grant" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "participant_auth_native_grant_expires_idx" ON "participant_auth_native_grant" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "participant_auth_native_grant_consumed_idx" ON "participant_auth_native_grant" USING btree ("consumed_at");--> statement-breakpoint
CREATE INDEX "participant_auth_native_request_expires_idx" ON "participant_auth_native_request" USING btree ("expires_at");