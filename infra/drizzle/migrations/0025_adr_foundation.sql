DO $$
DECLARE ownership_conflict text;
BEGIN
	WITH duplicate_stores AS (
		SELECT "market_id", "seller_id" FROM "stores" GROUP BY "market_id", "seller_id" HAVING count(*) > 1
	)
	SELECT format(
		'0025 preflight: archived Product %s references duplicate Store %s owned by %s but records Seller %s; manual owner review required',
		product."id", store."id", store."seller_id", CASE
			WHEN product."seller_participant_id" IS NOT NULL AND product."seller_participant_id" <> store."seller_id" THEN product."seller_participant_id"
			ELSE product."final_state"->>'sellerParticipantId'
		END
	) INTO ownership_conflict
	FROM "archived_products" product
	JOIN "stores" store ON store."id" = product."store_id"
	JOIN duplicate_stores duplicate ON duplicate."market_id" = store."market_id" AND duplicate."seller_id" = store."seller_id"
	WHERE (product."seller_participant_id" IS NOT NULL AND product."seller_participant_id" <> store."seller_id")
		OR (product."final_state"->>'sellerParticipantId' IS NOT NULL AND product."final_state"->>'sellerParticipantId' <> store."seller_id")
	ORDER BY product."id"
	LIMIT 1;
	IF ownership_conflict IS NOT NULL THEN
		RAISE EXCEPTION '%', ownership_conflict;
	END IF;
END $$;
--> statement-breakpoint
CREATE TABLE "buyer_collections" (
	"run_id" text PRIMARY KEY NOT NULL,
	"point_id" text NOT NULL,
	"challenge_id" text NOT NULL,
	"photo_capture_ref" text NOT NULL,
	"collected_by_participant_id" text,
	"designated_receiver_name" text,
	"confirmed_by_operator_id" text NOT NULL,
	"collected_at" timestamp with time zone NOT NULL,
	CONSTRAINT "buyer_collections_challenge_id_unique" UNIQUE("challenge_id"),
	CONSTRAINT "buyer_collections_photo_capture_ref_unique" UNIQUE("photo_capture_ref"),
	CONSTRAINT "buyer_collections_receiver_valid" CHECK ("buyer_collections"."collected_by_participant_id" IS NOT NULL OR "buyer_collections"."designated_receiver_name" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "calibrated_scales" (
	"id" text PRIMARY KEY NOT NULL,
	"point_id" text NOT NULL,
	"asset_tag" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"calibration_due_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "calibrated_scales_asset_tag_unique" UNIQUE("asset_tag")
);
--> statement-breakpoint
CREATE TABLE "governance_audit" (
	"id" text PRIMARY KEY NOT NULL,
	"actor_id" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"action" text NOT NULL,
	"evidence_refs" text[] DEFAULT '{}'::text[] NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "internal_runner_applications" (
	"id" text PRIMARY KEY NOT NULL,
	"participant_id" text NOT NULL,
	"rider_association_id" text NOT NULL,
	"market_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"evidence_refs" text[] DEFAULT '{}'::text[] NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	CONSTRAINT "internal_runner_application_status_valid" CHECK ("internal_runner_applications"."status" IN ('pending', 'approved', 'rejected')),
	CONSTRAINT "internal_runner_application_review_valid" CHECK ("internal_runner_applications"."status" = 'pending' OR ("internal_runner_applications"."reviewed_by" IS NOT NULL AND "internal_runner_applications"."reviewed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "mobility_verifications" (
	"participant_id" text PRIMARY KEY NOT NULL,
	"transport_mode" text NOT NULL,
	"status" text NOT NULL,
	"evidence_refs" text[] DEFAULT '{}'::text[] NOT NULL,
	"submitted_at" timestamp with time zone,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"revalidation_due_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "mobility_verification_mode_valid" CHECK ("mobility_verifications"."transport_mode" IN ('walking', 'bicycle', 'motorcycle', 'car')),
	CONSTRAINT "mobility_verification_status_valid" CHECK ("mobility_verifications"."status" IN ('not-required', 'pending', 'approved', 'rejected', 'expired', 'revoked')),
	CONSTRAINT "mobility_verification_approval_valid" CHECK ("mobility_verifications"."status" <> 'approved' OR (array_length("mobility_verifications"."evidence_refs", 1) > 0 AND "mobility_verifications"."reviewed_by" IS NOT NULL AND "mobility_verifications"."reviewed_at" IS NOT NULL AND "mobility_verifications"."revalidation_due_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "muster_assignments" (
	"run_id" text PRIMARY KEY NOT NULL,
	"runner_id" text NOT NULL,
	"runner_kind" text NOT NULL,
	"pool_id" text,
	"routed_floor_rate_kobo" bigint NOT NULL,
	"runner_delivery_basis_kobo" bigint NOT NULL,
	"recipient_snapshot" jsonb NOT NULL,
	"accepted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "muster_assignment_floor_rate_valid" CHECK ("muster_assignments"."runner_delivery_basis_kobo" = "muster_assignments"."routed_floor_rate_kobo" AND "muster_assignments"."routed_floor_rate_kobo" >= 0),
	CONSTRAINT "muster_assignment_runner_kind_valid" CHECK ("muster_assignments"."runner_kind" IN ('internal', 'gig'))
);
--> statement-breakpoint
CREATE TABLE "muster_evidence" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"kind" text NOT NULL,
	"capture_ref" text NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	"receipt_at" timestamp with time zone NOT NULL,
	"delete_after" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'retained' NOT NULL,
	"hold_reason" text,
	"held_by" text,
	"held_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "muster_evidence_capture_ref_unique" UNIQUE("capture_ref"),
	CONSTRAINT "muster_evidence_kind_valid" CHECK ("muster_evidence"."kind" IN ('receipt', 'collection', 'scale-display')),
	CONSTRAINT "muster_evidence_retention_valid" CHECK ("muster_evidence"."delete_after" = "muster_evidence"."receipt_at" + interval '2160 hours' AND "muster_evidence"."captured_at" >= "muster_evidence"."receipt_at"),
	CONSTRAINT "muster_evidence_status_valid" CHECK ("muster_evidence"."status" IN ('retained', 'held', 'deleting', 'deleted')),
	CONSTRAINT "muster_evidence_hold_valid" CHECK ("muster_evidence"."status" <> 'held' OR ("muster_evidence"."hold_reason" IS NOT NULL AND "muster_evidence"."held_by" IS NOT NULL AND "muster_evidence"."held_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "muster_point_measurements" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"point_id" text NOT NULL,
	"packages" jsonb NOT NULL,
	"total_actual_weight_kg" double precision NOT NULL,
	"scale_id" text NOT NULL,
	"scale_display_capture_refs" text[] NOT NULL,
	"measured_by_operator_id" text NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	"notes" text,
	CONSTRAINT "muster_measurement_total_positive" CHECK ("muster_point_measurements"."total_actual_weight_kg" > 0),
	CONSTRAINT "muster_measurement_evidence_present" CHECK (array_length("muster_point_measurements"."scale_display_capture_refs", 1) > 0)
);
--> statement-breakpoint
CREATE TABLE "muster_point_receipts" (
	"run_id" text PRIMARY KEY NOT NULL,
	"cart_id" text NOT NULL,
	"point_id" text NOT NULL,
	"challenge_id" text NOT NULL,
	"photo_capture_ref" text NOT NULL,
	"received_by_operator_id" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	CONSTRAINT "muster_point_receipts_challenge_id_unique" UNIQUE("challenge_id"),
	CONSTRAINT "muster_point_receipts_photo_capture_ref_unique" UNIQUE("photo_capture_ref")
);
--> statement-breakpoint
CREATE TABLE "muster_point_staff_scopes" (
	"id" text PRIMARY KEY NOT NULL,
	"point_id" text NOT NULL,
	"operator_id" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"scoped_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "muster_points" (
	"id" text PRIMARY KEY NOT NULL,
	"market_id" text NOT NULL,
	"name" text NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"partner_name" text NOT NULL,
	"partner_contact_name" text NOT NULL,
	"partner_contact_phone" text NOT NULL,
	"partner_contact_email" text,
	"collection_instructions" text NOT NULL,
	"charge_policy_override" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "muster_points_charge_policy_valid" CHECK ("muster_points"."charge_policy_override" IS NULL OR "muster_points"."charge_policy_override" IN ('buyer', 'platform'))
);
--> statement-breakpoint
CREATE TABLE "participant_capabilities" (
	"id" text PRIMARY KEY NOT NULL,
	"participant_id" text NOT NULL,
	"capability" text NOT NULL,
	"admission" text DEFAULT 'not-requested' NOT NULL,
	"runner_kind" text,
	"suspended_at" timestamp with time zone,
	"suspended_by" text,
	"suspension_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "participant_capability_kind_valid" CHECK ("participant_capabilities"."capability" IN ('buyer', 'seller', 'runner')),
	CONSTRAINT "participant_capability_admission_valid" CHECK ("participant_capabilities"."admission" IN ('not-requested', 'pending', 'admitted', 'rejected')),
	CONSTRAINT "participant_capability_runner_kind_valid" CHECK (("participant_capabilities"."capability" = 'runner' AND "participant_capabilities"."runner_kind" IN ('internal', 'gig')) OR ("participant_capabilities"."capability" <> 'runner' AND "participant_capabilities"."runner_kind" IS NULL)),
	CONSTRAINT "participant_capability_suspension_valid" CHECK (("participant_capabilities"."suspended_at" IS NULL) = ("participant_capabilities"."suspended_by" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "participant_capability_history" (
	"id" text PRIMARY KEY NOT NULL,
	"participant_id" text NOT NULL,
	"capability" text NOT NULL,
	"action" text NOT NULL,
	"actor_id" text NOT NULL,
	"reason" text,
	"occurred_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_delivery_payable_resolutions" (
	"payable_id" text PRIMARY KEY NOT NULL,
	"external_reference" text NOT NULL,
	"evidence_ref" text NOT NULL,
	"note" text NOT NULL,
	"resolved_by" text NOT NULL,
	"resolved_at" timestamp with time zone NOT NULL,
	CONSTRAINT "platform_delivery_resolution_evidence_valid" CHECK (btrim("platform_delivery_payable_resolutions"."evidence_ref") = "platform_delivery_payable_resolutions"."evidence_ref" AND char_length("platform_delivery_payable_resolutions"."evidence_ref") BETWEEN 1 AND 2048),
	CONSTRAINT "platform_delivery_resolution_reference_valid" CHECK (btrim("platform_delivery_payable_resolutions"."external_reference") = "platform_delivery_payable_resolutions"."external_reference" AND char_length("platform_delivery_payable_resolutions"."external_reference") BETWEEN 1 AND 255)
);
--> statement-breakpoint
CREATE TABLE "platform_delivery_payables" (
	"id" text PRIMARY KEY NOT NULL,
	"settlement_record_id" text NOT NULL,
	"run_id" text NOT NULL,
	"runner_id" text NOT NULL,
	"runner_kind" text NOT NULL,
	"pool_id" text,
	"recipient_snapshot" jsonb NOT NULL,
	"amount_kobo" bigint NOT NULL,
	"status" text DEFAULT 'unpaid' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "platform_delivery_payable_amount_positive" CHECK ("platform_delivery_payables"."amount_kobo" > 0),
	CONSTRAINT "platform_delivery_payable_status_valid" CHECK ("platform_delivery_payables"."status" IN ('unpaid', 'resolved')),
	CONSTRAINT "platform_delivery_payable_runner_kind_valid" CHECK ("platform_delivery_payables"."runner_kind" IN ('internal', 'gig'))
);
--> statement-breakpoint
CREATE TABLE "pool_settlement_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"pool_id" text NOT NULL,
	"bank_code" text NOT NULL,
	"account_number" text NOT NULL,
	"account_name" text NOT NULL,
	"resolved_at" timestamp with time zone NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "reserved_goods" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"evidence_requirements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "reserved_goods_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "reserved_goods_clearances" (
	"id" text PRIMARY KEY NOT NULL,
	"seller_participant_id" text NOT NULL,
	"reserved_goods_id" text NOT NULL,
	"status" text NOT NULL,
	"evidence_refs" text[] DEFAULT '{}'::text[] NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"revalidation_due_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "reserved_goods_clearance_status_valid" CHECK ("reserved_goods_clearances"."status" IN ('pending', 'approved', 'rejected', 'expired', 'revoked')),
	CONSTRAINT "reserved_goods_clearance_approval_valid" CHECK ("reserved_goods_clearances"."status" <> 'approved' OR ("reserved_goods_clearances"."reviewed_by" IS NOT NULL AND "reserved_goods_clearances"."reviewed_at" IS NOT NULL AND "reserved_goods_clearances"."revalidation_due_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "reserved_goods_mappings" (
	"id" text PRIMARY KEY NOT NULL,
	"reserved_goods_id" text NOT NULL,
	"normalized_name" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "revalidation_alerts" (
	"id" text PRIMARY KEY NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"threshold" text NOT NULL,
	"recipient_id" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	CONSTRAINT "revalidation_alert_subject_valid" CHECK ("revalidation_alerts"."subject_type" IN ('mobility-verification', 'reserved-goods-clearance', 'scale-calibration')),
	CONSTRAINT "revalidation_alert_threshold_valid" CHECK ("revalidation_alerts"."threshold" IN ('30-days', '7-days', '1-day', 'overdue'))
);
--> statement-breakpoint
CREATE TABLE "rider_associations" (
	"id" text PRIMARY KEY NOT NULL,
	"legal_name" text NOT NULL,
	"contract_ref" text NOT NULL,
	"status" text NOT NULL,
	"contact_name" text NOT NULL,
	"contact_phone" text NOT NULL,
	"contact_email" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rider_associations_status_valid" CHECK ("rider_associations"."status" IN ('contracted', 'suspended', 'ended'))
);
--> statement-breakpoint
CREATE TABLE "scale_calibration_records" (
	"id" text PRIMARY KEY NOT NULL,
	"scale_id" text NOT NULL,
	"evidence_refs" text[] NOT NULL,
	"calibrated_by" text NOT NULL,
	"calibrated_at" timestamp with time zone NOT NULL,
	"valid_until" timestamp with time zone NOT NULL,
	CONSTRAINT "scale_calibration_validity_valid" CHECK ("scale_calibration_records"."valid_until" > "scale_calibration_records"."calibrated_at")
);
--> statement-breakpoint
CREATE TABLE "seller_referral_attributions" (
	"seller_participant_id" text PRIMARY KEY NOT NULL,
	"referrer_runner_id" text NOT NULL,
	"referral_code" text NOT NULL,
	"attributed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "seller_referral_not_self" CHECK ("seller_referral_attributions"."seller_participant_id" <> "seller_referral_attributions"."referrer_runner_id")
);
--> statement-breakpoint
CREATE TABLE "store_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"store_id" text NOT NULL,
	"name" text NOT NULL,
	"pickup_address" text NOT NULL,
	"pickup_latitude" double precision NOT NULL,
	"pickup_longitude" double precision NOT NULL,
	"pickup_instructions" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"eligible_at" timestamp with time zone NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	CONSTRAINT "store_revisions_status_valid" CHECK ("store_revisions"."status" IN ('pending', 'approved', 'rejected')),
	CONSTRAINT "store_revisions_cooling_off_valid" CHECK ("store_revisions"."eligible_at" = "store_revisions"."submitted_at" + interval '120 hours'),
	CONSTRAINT "store_revisions_approval_valid" CHECK ("store_revisions"."status" <> 'approved' OR ("store_revisions"."reviewed_by" IS NOT NULL AND "store_revisions"."reviewed_at" >= "store_revisions"."eligible_at"))
);
--> statement-breakpoint
CREATE TABLE "transport_verification_policies" (
	"market_id" text NOT NULL,
	"transport_mode" text NOT NULL,
	"requires_mobility_verification" boolean NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "transport_verification_mode_valid" CHECK ("transport_verification_policies"."transport_mode" IN ('walking', 'bicycle', 'motorcycle', 'car'))
);
--> statement-breakpoint
CREATE TABLE "trip_auction_offers" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"runner_id" text NOT NULL,
	"runner_kind" text NOT NULL,
	"delivery_price_kobo" bigint NOT NULL,
	"operational_status" jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"selected_at" timestamp with time zone,
	CONSTRAINT "trip_auction_offer_runner_kind_valid" CHECK ("trip_auction_offers"."runner_kind" IN ('internal', 'gig')),
	CONSTRAINT "trip_auction_offer_status_valid" CHECK ("trip_auction_offers"."status" IN ('open', 'selected', 'expired')),
	CONSTRAINT "trip_auction_offer_expiry_valid" CHECK ("trip_auction_offers"."expires_at" > "trip_auction_offers"."created_at" AND "trip_auction_offers"."expires_at" <= "trip_auction_offers"."created_at" + interval '2 minutes'),
	CONSTRAINT "trip_auction_offer_price_nonnegative" CHECK ("trip_auction_offers"."delivery_price_kobo" >= 0),
	CONSTRAINT "trip_auction_offer_selection_valid" CHECK (("trip_auction_offers"."status" = 'selected') = ("trip_auction_offers"."selected_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "trip_auction_selections" (
	"run_id" text PRIMARY KEY NOT NULL,
	"offer_id" text NOT NULL,
	"buyer_id" text NOT NULL,
	"runner_id" text NOT NULL,
	"runner_kind" text NOT NULL,
	"delivery_price_kobo" bigint NOT NULL,
	"held_delivery_kobo" bigint NOT NULL,
	"required_top_up_kobo" bigint NOT NULL,
	"over_hold_kobo" bigint NOT NULL,
	"recipient_snapshot" jsonb NOT NULL,
	"selected_at" timestamp with time zone NOT NULL,
	CONSTRAINT "trip_auction_selections_offer_id_unique" UNIQUE("offer_id"),
	CONSTRAINT "trip_auction_selection_amounts_valid" CHECK ("trip_auction_selections"."delivery_price_kobo" >= 0 AND "trip_auction_selections"."held_delivery_kobo" >= 0 AND "trip_auction_selections"."required_top_up_kobo" = greatest(0, "trip_auction_selections"."delivery_price_kobo" - "trip_auction_selections"."held_delivery_kobo") AND "trip_auction_selections"."over_hold_kobo" = greatest(0, "trip_auction_selections"."held_delivery_kobo" - "trip_auction_selections"."delivery_price_kobo"))
);
--> statement-breakpoint
ALTER TABLE "live_runs" DROP CONSTRAINT "live_runs_status_valid";--> statement-breakpoint
ALTER TABLE "runs_archive" DROP CONSTRAINT "runs_archive_status_valid";--> statement-breakpoint
ALTER TABLE "live_runs" ADD COLUMN "run_kind" text;--> statement-breakpoint
ALTER TABLE "live_runs" ADD COLUMN "runner_kind" text;--> statement-breakpoint
ALTER TABLE "live_runs" ADD COLUMN "runner_pool_id" text;--> statement-breakpoint
ALTER TABLE "live_runs" ADD COLUMN "recipient_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "live_runs" ADD COLUMN "delivery_pricing" jsonb;--> statement-breakpoint
ALTER TABLE "live_runs" ADD COLUMN "muster_point_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "live_runs" ADD COLUMN "auction_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "muster_default_charge_policy" text DEFAULT 'buyer' NOT NULL;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "muster_gig_runners_eligible" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "runner_pool_memberships" ADD COLUMN "market_id" text;--> statement-breakpoint
ALTER TABLE "runner_pool_memberships" ADD COLUMN "joined_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "runner_pool_memberships" ADD COLUMN "ended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "runner_pools" ADD COLUMN "rider_association_id" text;--> statement-breakpoint
ALTER TABLE "runner_pools" ADD COLUMN "approved_by" text;--> statement-breakpoint
ALTER TABLE "runner_pools" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "runs_archive" ADD COLUMN "run_kind" text;--> statement-breakpoint
ALTER TABLE "runs_archive" ADD COLUMN "runner_kind" text;--> statement-breakpoint
ALTER TABLE "runs_archive" ADD COLUMN "runner_pool_id" text;--> statement-breakpoint
ALTER TABLE "runs_archive" ADD COLUMN "recipient_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "runs_archive" ADD COLUMN "delivery_pricing" jsonb;--> statement-breakpoint
ALTER TABLE "runs_archive" ADD COLUMN "muster_point_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "shop_items" ADD COLUMN "normalized_name" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "pickup_address" text;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "pickup_latitude" double precision;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "pickup_longitude" double precision;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "pickup_instructions" text;--> statement-breakpoint
UPDATE "runner_pool_memberships" membership SET "market_id" = pool."market_id" FROM "runner_pools" pool WHERE pool."id" = membership."pool_id" AND membership."market_id" IS NULL;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "normalize_shop_item_name"(value text) RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
	SELECT regexp_replace(
		btrim(regexp_replace(
			lower(replace(normalize(value, NFKC), 'İ', 'i̇')),
			'[\f\n\r\t\v \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]',
			' ',
			'g'
		)),
		' +',
		' ',
		'g'
	)
$$;--> statement-breakpoint
CREATE TEMP TABLE "store_merge_plan" AS
WITH duplicate_groups AS (
	SELECT "market_id", "seller_id" FROM "stores" GROUP BY "market_id", "seller_id" HAVING count(*) > 1
), ranked AS (
	SELECT store."id", store."market_id", store."seller_id",
		row_number() OVER (
			PARTITION BY store."market_id", store."seller_id"
			ORDER BY (
				EXISTS (SELECT 1 FROM "archived_products" product WHERE product."store_id" = store."id")
				OR EXISTS (SELECT 1 FROM "live_runs" run WHERE store."id" = ANY(run."store_ids"))
			) DESC, store."joined_at", store."created_at", store."id"
		) AS position
	FROM "stores" store JOIN duplicate_groups duplicate ON duplicate."market_id" = store."market_id" AND duplicate."seller_id" = store."seller_id"
)
SELECT duplicate."id" AS duplicate_store_id, duplicate."market_id", duplicate."seller_id", canonical."id" AS canonical_store_id
FROM ranked duplicate JOIN ranked canonical ON canonical."market_id" = duplicate."market_id" AND canonical."seller_id" = duplicate."seller_id" AND canonical."position" = 1
WHERE duplicate."position" > 1;--> statement-breakpoint
UPDATE "archived_products" product SET "store_id" = merge."canonical_store_id"
FROM "store_merge_plan" merge WHERE product."store_id" = merge."duplicate_store_id";--> statement-breakpoint
UPDATE "archived_products" product SET "final_state" = jsonb_set(product."final_state", '{storeId}', to_jsonb(merge."canonical_store_id"), false)
FROM "store_merge_plan" merge WHERE product."final_state"->>'storeId' = merge."duplicate_store_id";--> statement-breakpoint
UPDATE "live_runs" run SET "store_ids" = merged."store_ids"
FROM (
	SELECT source."run_id", COALESCE(array_agg(DISTINCT reference."store_id" ORDER BY reference."store_id"), '{}'::text[]) AS "store_ids"
	FROM "live_runs" source
	CROSS JOIN LATERAL (
		SELECT COALESCE(merge."canonical_store_id", original."store_id") AS "store_id"
		FROM unnest(source."store_ids") original("store_id")
		LEFT JOIN "store_merge_plan" merge ON merge."duplicate_store_id" = original."store_id"
	) reference
	GROUP BY source."run_id"
) merged
WHERE run."run_id" = merged."run_id" AND EXISTS (
	SELECT 1 FROM unnest(run."store_ids") original("store_id") JOIN "store_merge_plan" merge ON merge."duplicate_store_id" = original."store_id"
);--> statement-breakpoint
UPDATE "carts_archive" cart SET "snapshot" = jsonb_set(cart."snapshot", '{products}', merged."products", false)
FROM (
	SELECT source."id", jsonb_agg(
		CASE WHEN merge."canonical_store_id" IS NULL THEN product."value"
			ELSE jsonb_set(product."value", '{storeId}', to_jsonb(merge."canonical_store_id"), false) END
		ORDER BY product."ordinality"
	) AS "products"
	FROM "carts_archive" source
	CROSS JOIN LATERAL jsonb_array_elements(
		CASE WHEN jsonb_typeof(source."snapshot"->'products') = 'array' THEN source."snapshot"->'products' ELSE '[]'::jsonb END
	) WITH ORDINALITY product("value", "ordinality")
	LEFT JOIN "store_merge_plan" merge ON merge."duplicate_store_id" = product."value"->>'storeId'
	GROUP BY source."id"
) merged
WHERE cart."id" = merged."id" AND EXISTS (
	SELECT 1 FROM jsonb_array_elements(cart."snapshot"->'products') product("value")
	JOIN "store_merge_plan" merge ON merge."duplicate_store_id" = product."value"->>'storeId'
);--> statement-breakpoint
UPDATE "seller_presence" presence SET "store_id" = merge."canonical_store_id"
FROM "store_merge_plan" merge WHERE presence."store_id" = merge."duplicate_store_id";--> statement-breakpoint
UPDATE "shop_items" item SET "store_id" = merge."canonical_store_id"
FROM "store_merge_plan" merge WHERE item."store_id" = merge."duplicate_store_id";--> statement-breakpoint
UPDATE "stores" canonical SET "shop_items" = COALESCE((
	SELECT jsonb_agg("item" ORDER BY "item") FROM (
		SELECT DISTINCT item."value" AS "item"
		FROM "stores" source
		CROSS JOIN LATERAL jsonb_array_elements_text(source."shop_items") item("value")
		WHERE source."id" = canonical."id" OR EXISTS (
			SELECT 1 FROM "store_merge_plan" merge
			WHERE merge."canonical_store_id" = canonical."id" AND merge."duplicate_store_id" = source."id"
		)
	) names
), '[]'::jsonb)
WHERE EXISTS (SELECT 1 FROM "store_merge_plan" merge WHERE merge."canonical_store_id" = canonical."id");--> statement-breakpoint
DELETE FROM "stores" store USING "store_merge_plan" merge WHERE store."id" = merge."duplicate_store_id";--> statement-breakpoint
DROP TABLE "store_merge_plan";--> statement-breakpoint
UPDATE "shop_items" SET "normalized_name" = normalize_shop_item_name("name");--> statement-breakpoint
CREATE TEMP TABLE "shop_item_merge_plan" AS
WITH ranked AS (
	SELECT "id", "store_id", "normalized_name",
		row_number() OVER (PARTITION BY "store_id", "normalized_name" ORDER BY "active" DESC, "created_at", "id") AS position
	FROM "shop_items"
)
SELECT duplicate."id" AS duplicate_shop_item_id, canonical."id" AS canonical_shop_item_id
FROM ranked duplicate JOIN ranked canonical ON canonical."store_id" = duplicate."store_id" AND canonical."normalized_name" = duplicate."normalized_name" AND canonical."position" = 1
WHERE duplicate."position" > 1;--> statement-breakpoint
DELETE FROM "shop_items" item USING "shop_item_merge_plan" merge WHERE item."id" = merge."duplicate_shop_item_id";--> statement-breakpoint
DROP TABLE "shop_item_merge_plan";--> statement-breakpoint
WITH legacy_items AS (
	SELECT DISTINCT ON (store."id", normalize_shop_item_name(item."value"))
		store."id" AS store_id, btrim(item."value") AS name, normalize_shop_item_name(item."value") AS normalized_name,
		store."joined_at", store."updated_at"
	FROM "stores" store CROSS JOIN LATERAL jsonb_array_elements_text(store."shop_items") WITH ORDINALITY item("value", "ordinality")
	WHERE normalize_shop_item_name(item."value") <> ''
	ORDER BY store."id", normalize_shop_item_name(item."value"), item."ordinality", item."value"
)
INSERT INTO "shop_items" ("id", "store_id", "name", "normalized_name", "attributes", "active", "created_at", "updated_at")
SELECT 'legacy-shop-item:' || legacy."store_id" || ':' || md5(legacy."normalized_name"), legacy."store_id", legacy."name", legacy."normalized_name", '{}'::jsonb, true, legacy."joined_at", legacy."updated_at"
FROM legacy_items legacy
WHERE NOT EXISTS (
	SELECT 1 FROM "shop_items" existing WHERE existing."store_id" = legacy."store_id" AND existing."normalized_name" = legacy."normalized_name"
)
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "normalize_shop_item_identity"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW."normalized_name" := normalize_shop_item_name(NEW."name"); RETURN NEW; END $$;--> statement-breakpoint
CREATE TRIGGER "shop_items_normalize_identity" BEFORE INSERT OR UPDATE OF "name", "normalized_name" ON "shop_items" FOR EACH ROW EXECUTE FUNCTION "normalize_shop_item_identity"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "normalize_runner_pool_membership_market"() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE pool_market text; BEGIN SELECT "market_id" INTO pool_market FROM "runner_pools" WHERE "id" = NEW."pool_id"; IF pool_market IS NULL THEN RAISE EXCEPTION 'unknown runner pool'; END IF; IF NEW."market_id" IS NOT NULL AND NEW."market_id" <> pool_market THEN RAISE EXCEPTION 'membership market does not match pool'; END IF; NEW."market_id" := pool_market; RETURN NEW; END $$;--> statement-breakpoint
CREATE TRIGGER "runner_pool_membership_normalize_market" BEFORE INSERT OR UPDATE OF "pool_id", "market_id" ON "runner_pool_memberships" FOR EACH ROW EXECUTE FUNCTION "normalize_runner_pool_membership_market"();--> statement-breakpoint
ALTER TABLE "buyer_collections" ADD CONSTRAINT "buyer_collections_point_id_muster_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."muster_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calibrated_scales" ADD CONSTRAINT "calibrated_scales_point_id_muster_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."muster_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "internal_runner_applications" ADD CONSTRAINT "internal_runner_applications_participant_id_participant_profiles_participant_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participant_profiles"("participant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "internal_runner_applications" ADD CONSTRAINT "internal_runner_applications_rider_association_id_rider_associations_id_fk" FOREIGN KEY ("rider_association_id") REFERENCES "public"."rider_associations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "internal_runner_applications" ADD CONSTRAINT "internal_runner_applications_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mobility_verifications" ADD CONSTRAINT "mobility_verifications_participant_id_participant_profiles_participant_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participant_profiles"("participant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "muster_point_measurements" ADD CONSTRAINT "muster_point_measurements_point_id_muster_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."muster_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "muster_point_measurements" ADD CONSTRAINT "muster_point_measurements_scale_id_calibrated_scales_id_fk" FOREIGN KEY ("scale_id") REFERENCES "public"."calibrated_scales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "muster_point_receipts" ADD CONSTRAINT "muster_point_receipts_point_id_muster_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."muster_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "muster_point_staff_scopes" ADD CONSTRAINT "muster_point_staff_scopes_point_id_muster_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."muster_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "muster_points" ADD CONSTRAINT "muster_points_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "participant_capabilities" ADD CONSTRAINT "participant_capabilities_participant_id_participant_profiles_participant_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participant_profiles"("participant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_delivery_payable_resolutions" ADD CONSTRAINT "platform_delivery_payable_resolutions_payable_id_platform_delivery_payables_id_fk" FOREIGN KEY ("payable_id") REFERENCES "public"."platform_delivery_payables"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_delivery_payables" ADD CONSTRAINT "platform_delivery_payables_settlement_record_id_settlement_records_id_fk" FOREIGN KEY ("settlement_record_id") REFERENCES "public"."settlement_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pool_settlement_accounts" ADD CONSTRAINT "pool_settlement_accounts_pool_id_runner_pools_id_fk" FOREIGN KEY ("pool_id") REFERENCES "public"."runner_pools"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reserved_goods_clearances" ADD CONSTRAINT "reserved_goods_clearances_seller_participant_id_participant_profiles_participant_id_fk" FOREIGN KEY ("seller_participant_id") REFERENCES "public"."participant_profiles"("participant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reserved_goods_clearances" ADD CONSTRAINT "reserved_goods_clearances_reserved_goods_id_reserved_goods_id_fk" FOREIGN KEY ("reserved_goods_id") REFERENCES "public"."reserved_goods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reserved_goods_mappings" ADD CONSTRAINT "reserved_goods_mappings_reserved_goods_id_reserved_goods_id_fk" FOREIGN KEY ("reserved_goods_id") REFERENCES "public"."reserved_goods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scale_calibration_records" ADD CONSTRAINT "scale_calibration_records_scale_id_calibrated_scales_id_fk" FOREIGN KEY ("scale_id") REFERENCES "public"."calibrated_scales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_referral_attributions" ADD CONSTRAINT "seller_referral_attributions_seller_participant_id_participant_profiles_participant_id_fk" FOREIGN KEY ("seller_participant_id") REFERENCES "public"."participant_profiles"("participant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_referral_attributions" ADD CONSTRAINT "seller_referral_attributions_referrer_runner_id_participant_profiles_participant_id_fk" FOREIGN KEY ("referrer_runner_id") REFERENCES "public"."participant_profiles"("participant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_revisions" ADD CONSTRAINT "store_revisions_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transport_verification_policies" ADD CONSTRAINT "transport_verification_policies_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_auction_selections" ADD CONSTRAINT "trip_auction_selections_offer_id_trip_auction_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."trip_auction_offers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "governance_audit_entity_idx" ON "governance_audit" USING btree ("entity_type","entity_id","occurred_at");--> statement-breakpoint
CREATE INDEX "internal_runner_application_queue_idx" ON "internal_runner_applications" USING btree ("market_id","status");--> statement-breakpoint
CREATE INDEX "internal_runner_application_participant_idx" ON "internal_runner_applications" USING btree ("participant_id");--> statement-breakpoint
CREATE INDEX "mobility_verification_revalidation_idx" ON "mobility_verifications" USING btree ("status","revalidation_due_at");--> statement-breakpoint
CREATE INDEX "muster_evidence_run_idx" ON "muster_evidence" USING btree ("run_id","kind");--> statement-breakpoint
CREATE INDEX "muster_evidence_cleanup_idx" ON "muster_evidence" USING btree ("status","delete_after");--> statement-breakpoint
CREATE INDEX "muster_measurement_run_idx" ON "muster_point_measurements" USING btree ("run_id","measured_at");--> statement-breakpoint
CREATE UNIQUE INDEX "muster_point_staff_scope_unique" ON "muster_point_staff_scopes" USING btree ("point_id","operator_id");--> statement-breakpoint
CREATE INDEX "muster_point_staff_operator_idx" ON "muster_point_staff_scopes" USING btree ("operator_id","active");--> statement-breakpoint
CREATE INDEX "muster_points_market_idx" ON "muster_points" USING btree ("market_id","active");--> statement-breakpoint
CREATE UNIQUE INDEX "participant_capability_unique" ON "participant_capabilities" USING btree ("participant_id","capability");--> statement-breakpoint
CREATE INDEX "participant_capability_participant_idx" ON "participant_capabilities" USING btree ("participant_id");--> statement-breakpoint
CREATE INDEX "participant_capability_history_idx" ON "participant_capability_history" USING btree ("participant_id","capability","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "platform_delivery_resolution_external_ref_unique" ON "platform_delivery_payable_resolutions" USING btree ("external_reference");--> statement-breakpoint
CREATE UNIQUE INDEX "platform_delivery_payable_settlement_unique" ON "platform_delivery_payables" USING btree ("settlement_record_id");--> statement-breakpoint
CREATE INDEX "platform_delivery_payable_run_idx" ON "platform_delivery_payables" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "platform_delivery_payable_pool_idx" ON "platform_delivery_payables" USING btree ("pool_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "pool_settlement_account_current_unique" ON "pool_settlement_accounts" USING btree ("pool_id") WHERE "pool_settlement_accounts"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "pool_settlement_account_pool_idx" ON "pool_settlement_accounts" USING btree ("pool_id");--> statement-breakpoint
CREATE UNIQUE INDEX "reserved_goods_clearance_unique" ON "reserved_goods_clearances" USING btree ("seller_participant_id","reserved_goods_id");--> statement-breakpoint
CREATE INDEX "reserved_goods_clearance_revalidation_idx" ON "reserved_goods_clearances" USING btree ("status","revalidation_due_at");--> statement-breakpoint
CREATE UNIQUE INDEX "reserved_goods_mapping_unique" ON "reserved_goods_mappings" USING btree ("reserved_goods_id","normalized_name");--> statement-breakpoint
CREATE INDEX "reserved_goods_mapping_name_idx" ON "reserved_goods_mappings" USING btree ("normalized_name");--> statement-breakpoint
CREATE UNIQUE INDEX "revalidation_alert_unique" ON "revalidation_alerts" USING btree ("subject_type","subject_id","threshold","recipient_id");--> statement-breakpoint
CREATE INDEX "scale_calibration_scale_idx" ON "scale_calibration_records" USING btree ("scale_id","calibrated_at");--> statement-breakpoint
CREATE INDEX "seller_referral_referrer_idx" ON "seller_referral_attributions" USING btree ("referrer_runner_id");--> statement-breakpoint
CREATE INDEX "store_revisions_queue_idx" ON "store_revisions" USING btree ("status","eligible_at");--> statement-breakpoint
CREATE UNIQUE INDEX "transport_verification_policy_unique" ON "transport_verification_policies" USING btree ("market_id","transport_mode");--> statement-breakpoint
CREATE UNIQUE INDEX "trip_auction_one_open_offer_unique" ON "trip_auction_offers" USING btree ("run_id","runner_id") WHERE "trip_auction_offers"."status" = 'open';--> statement-breakpoint
CREATE INDEX "trip_auction_offer_run_idx" ON "trip_auction_offers" USING btree ("run_id","status","expires_at");--> statement-breakpoint
ALTER TABLE "runner_pool_memberships" ADD CONSTRAINT "runner_pool_memberships_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "runner_pool_membership_one_active_market_unique" ON "runner_pool_memberships" USING btree ("market_id","runner_id") WHERE "runner_pool_memberships"."active" = true AND "runner_pool_memberships"."market_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "runner_pool_membership_runner_market_idx" ON "runner_pool_memberships" USING btree ("runner_id","market_id");--> statement-breakpoint
CREATE UNIQUE INDEX "runner_pools_one_active_market_unique" ON "runner_pools" USING btree ("market_id") WHERE "runner_pools"."active" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "shop_items_store_normalized_unique" ON "shop_items" USING btree ("store_id","normalized_name");--> statement-breakpoint
CREATE INDEX "shop_items_normalized_name_idx" ON "shop_items" USING btree ("normalized_name");--> statement-breakpoint
ALTER TABLE "live_runs" ADD CONSTRAINT "live_runs_kind_valid" CHECK ("live_runs"."run_kind" IS NULL OR "live_runs"."run_kind" IN ('buyer-location', 'muster-point'));--> statement-breakpoint
ALTER TABLE "live_runs" ADD CONSTRAINT "live_runs_runner_kind_valid" CHECK ("live_runs"."runner_kind" IS NULL OR "live_runs"."runner_kind" IN ('internal', 'gig'));--> statement-breakpoint
ALTER TABLE "live_runs" ADD CONSTRAINT "live_runs_status_valid" CHECK ("live_runs"."status" IN ('unassigned', 'assigned', 'collecting', 'delivering', 'delivered', 'closed', 'aborted', 'expired'));--> statement-breakpoint
ALTER TABLE "markets" ADD CONSTRAINT "markets_muster_charge_policy_valid" CHECK ("markets"."muster_default_charge_policy" IN ('buyer', 'platform'));--> statement-breakpoint
ALTER TABLE "runs_archive" ADD CONSTRAINT "runs_archive_kind_valid" CHECK ("runs_archive"."run_kind" IS NULL OR "runs_archive"."run_kind" IN ('buyer-location', 'muster-point'));--> statement-breakpoint
ALTER TABLE "runs_archive" ADD CONSTRAINT "runs_archive_runner_kind_valid" CHECK ("runs_archive"."runner_kind" IS NULL OR "runs_archive"."runner_kind" IN ('internal', 'gig'));--> statement-breakpoint
ALTER TABLE "runs_archive" ADD CONSTRAINT "runs_archive_status_valid" CHECK ("runs_archive"."status" IN ('unassigned', 'assigned', 'collecting', 'delivering', 'delivered', 'closed', 'aborted', 'expired'));