CREATE TABLE "biometric_diagnostic_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"participant_id" text NOT NULL,
	"requested_by" text NOT NULL,
	"status" text NOT NULL,
	"operation" text,
	"outcome" text,
	"request_id" text,
	"enrollment_capture_object_key" text NOT NULL,
	"liveness_score" double precision,
	"liveness_threshold" double precision,
	"liveness_reason" text,
	"face_similarity" double precision,
	"face_threshold" double precision,
	"similarity_bucket" text,
	"model_version" text,
	"error" text,
	"images_expire_at" timestamp with time zone,
	"images_deleted_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"metadata_expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "biometric_diagnostic_status_valid" CHECK ("biometric_diagnostic_sessions"."status" IN ('awaiting', 'processing', 'complete', 'failed', 'expired')),
	CONSTRAINT "biometric_diagnostic_operation_valid" CHECK ("biometric_diagnostic_sessions"."operation" IS NULL OR "biometric_diagnostic_sessions"."operation" IN ('sign-in', 'recovery')),
	CONSTRAINT "biometric_diagnostic_outcome_valid" CHECK ("biometric_diagnostic_sessions"."outcome" IS NULL OR "biometric_diagnostic_sessions"."outcome" IN ('face-passed', 'face-mismatch', 'liveness-failed', 'diagnostic-error')),
	CONSTRAINT "biometric_diagnostic_liveness_score_valid" CHECK ("biometric_diagnostic_sessions"."liveness_score" IS NULL OR ("biometric_diagnostic_sessions"."liveness_score" >= 0 AND "biometric_diagnostic_sessions"."liveness_score" <= 1)),
	CONSTRAINT "biometric_diagnostic_face_score_valid" CHECK ("biometric_diagnostic_sessions"."face_similarity" IS NULL OR ("biometric_diagnostic_sessions"."face_similarity" >= -1 AND "biometric_diagnostic_sessions"."face_similarity" <= 1)),
	CONSTRAINT "biometric_diagnostic_similarity_bucket_valid" CHECK ("biometric_diagnostic_sessions"."similarity_bucket" IS NULL OR "biometric_diagnostic_sessions"."similarity_bucket" IN ('low', 'medium', 'high'))
);
--> statement-breakpoint
CREATE INDEX "biometric_diagnostic_participant_created_idx" ON "biometric_diagnostic_sessions" USING btree ("participant_id","created_at");--> statement-breakpoint
CREATE INDEX "biometric_diagnostic_status_expires_idx" ON "biometric_diagnostic_sessions" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "biometric_diagnostic_metadata_expires_idx" ON "biometric_diagnostic_sessions" USING btree ("metadata_expires_at");