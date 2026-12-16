CREATE TABLE "operator_invitation" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"inviter_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "operator_invitation_role_valid" CHECK ("operator_invitation"."role" IN ('owner', 'manager', 'receiver', 'dispatcher', 'viewer')),
	CONSTRAINT "operator_invitation_status_valid" CHECK ("operator_invitation"."status" IN ('pending', 'accepted', 'rejected', 'canceled'))
);
--> statement-breakpoint
CREATE TABLE "operator_member" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "operator_member_role_valid" CHECK ("operator_member"."role" IN ('owner', 'manager', 'receiver', 'dispatcher', 'viewer'))
);
--> statement-breakpoint
CREATE TABLE "operator_organization" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"logo" text,
	"metadata" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "operator_organization_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "participant_auth_account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "participant_auth_participant_link" (
	"user_id" text PRIMARY KEY NOT NULL,
	"participant_id" text NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "participant_auth_participant_link_participant_id_unique" UNIQUE("participant_id")
);
--> statement-breakpoint
CREATE TABLE "participant_auth_session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"active_organization_id" text,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "participant_auth_session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "participant_auth_user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "participant_auth_user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "participant_auth_verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "operator_invitation" ADD CONSTRAINT "operator_invitation_organization_id_operator_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."operator_organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_invitation" ADD CONSTRAINT "operator_invitation_inviter_id_participant_auth_user_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."participant_auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_member" ADD CONSTRAINT "operator_member_organization_id_operator_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."operator_organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_member" ADD CONSTRAINT "operator_member_user_id_participant_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."participant_auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "participant_auth_account" ADD CONSTRAINT "participant_auth_account_user_id_participant_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."participant_auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "participant_auth_participant_link" ADD CONSTRAINT "participant_auth_participant_link_user_id_participant_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."participant_auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "participant_auth_session" ADD CONSTRAINT "participant_auth_session_user_id_participant_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."participant_auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "operator_invitation_organization_idx" ON "operator_invitation" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "operator_invitation_email_idx" ON "operator_invitation" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "operator_member_organization_user_unique" ON "operator_member" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX "operator_member_user_idx" ON "operator_member" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "participant_auth_account_user_idx" ON "participant_auth_account" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "participant_auth_account_provider_unique" ON "participant_auth_account" USING btree ("provider_id","account_id");--> statement-breakpoint
CREATE INDEX "participant_auth_participant_link_participant_idx" ON "participant_auth_participant_link" USING btree ("participant_id");--> statement-breakpoint
CREATE INDEX "participant_auth_session_user_idx" ON "participant_auth_session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "participant_auth_session_expires_idx" ON "participant_auth_session" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "participant_auth_verification_identifier_idx" ON "participant_auth_verification" USING btree ("identifier");