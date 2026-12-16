CREATE TABLE "bag_categories" (
	"id" text NOT NULL,
	"version" integer NOT NULL,
	"name" text NOT NULL,
	"length_cm" double precision NOT NULL,
	"width_cm" double precision NOT NULL,
	"height_cm" double precision NOT NULL,
	"max_weight_kg" double precision NOT NULL,
	"reference_weight_kg" double precision NOT NULL,
	"svg_ref" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone,
	CONSTRAINT "bag_categories_id_version_pk" PRIMARY KEY("id","version"),
	CONSTRAINT "bag_categories_version_positive" CHECK ("bag_categories"."version" > 0),
	CONSTRAINT "bag_categories_dimensions_positive" CHECK ("bag_categories"."length_cm" > 0 AND "bag_categories"."width_cm" > 0 AND "bag_categories"."height_cm" > 0),
	CONSTRAINT "bag_categories_weights_valid" CHECK ("bag_categories"."max_weight_kg" > 0 AND "bag_categories"."reference_weight_kg" > 0 AND "bag_categories"."reference_weight_kg" <= "bag_categories"."max_weight_kg")
);
--> statement-breakpoint
CREATE TABLE "custody_challenges" (
	"id" text PRIMARY KEY NOT NULL,
	"trip_id" text,
	"kind" text NOT NULL,
	"challenge_digest" text NOT NULL,
	"subjects" jsonb NOT NULL,
	"issued_to_actor_id" text NOT NULL,
	"issued_by_actor_id" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	CONSTRAINT "custody_challenges_kind_valid" CHECK ("custody_challenges"."kind" IN ('qr', 'short-code')),
	CONSTRAINT "custody_challenges_expiry_valid" CHECK ("custody_challenges"."expires_at" > "custody_challenges"."issued_at"),
	CONSTRAINT "custody_challenges_consumption_valid" CHECK ("custody_challenges"."consumed_at" IS NULL OR ("custody_challenges"."consumed_at" >= "custody_challenges"."issued_at" AND "custody_challenges"."consumed_at" <= "custody_challenges"."expires_at"))
);
--> statement-breakpoint
CREATE TABLE "custody_event_subjects" (
	"event_id" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	CONSTRAINT "custody_event_subjects_event_id_subject_type_subject_id_pk" PRIMARY KEY("event_id","subject_type","subject_id"),
	CONSTRAINT "custody_event_subjects_type_valid" CHECK ("custody_event_subjects"."subject_type" IN ('product', 'cart', 'pallet'))
);
--> statement-breakpoint
CREATE TABLE "custody_events" (
	"id" text PRIMARY KEY NOT NULL,
	"trip_id" text,
	"challenge_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"photo_refs" text[] NOT NULL,
	"connectivity" text NOT NULL,
	"confirmation_state" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custody_events_action_valid" CHECK ("custody_events"."action" IN ('pickup', 'sortation-receipt', 'load', 'consolidation-receipt', 'delivery', 'collection')),
	CONSTRAINT "custody_events_connectivity_valid" CHECK ("custody_events"."connectivity" IN ('online', 'offline')),
	CONSTRAINT "custody_events_confirmation_valid" CHECK ("custody_events"."confirmation_state" IN ('pending', 'confirmed') AND ("custody_events"."connectivity" = 'online' OR "custody_events"."confirmation_state" = 'pending')),
	CONSTRAINT "custody_events_photo_required" CHECK (array_length("custody_events"."photo_refs", 1) >= 1)
);
--> statement-breakpoint
CREATE TABLE "delivery_groups" (
	"id" text PRIMARY KEY NOT NULL,
	"buyer_id" text NOT NULL,
	"consolidation_point_id" text NOT NULL,
	"mode" text NOT NULL,
	"destination" jsonb NOT NULL,
	"charge_snapshot" jsonb,
	"buyer_status" text DEFAULT 'confirmed' NOT NULL,
	"action_state" text DEFAULT 'none' NOT NULL,
	"collection_available_from" timestamp with time zone,
	"prepaid_storage_ends_at" timestamp with time zone,
	"outstanding_demurrage_kobo" bigint DEFAULT 0 NOT NULL,
	"locked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_groups_mode_valid" CHECK ("delivery_groups"."mode" IN ('collection', 'home')),
	CONSTRAINT "delivery_groups_buyer_status_valid" CHECK ("delivery_groups"."buyer_status" IN ('confirmed', 'being-prepared', 'ready-for-collection', 'out-for-delivery', 'delayed', 'completed')),
	CONSTRAINT "delivery_groups_action_state_valid" CHECK ("delivery_groups"."action_state" IN ('none', 'awaiting-payment', 'awaiting-collection', 'awaiting-demurrage-payment')),
	CONSTRAINT "delivery_groups_demurrage_nonnegative" CHECK ("delivery_groups"."outstanding_demurrage_kobo" >= 0),
	CONSTRAINT "delivery_groups_demurrage_action_valid" CHECK ("delivery_groups"."action_state" <> 'awaiting-demurrage-payment' OR "delivery_groups"."outstanding_demurrage_kobo" > 0),
	CONSTRAINT "delivery_groups_prepaid_storage_valid" CHECK ("delivery_groups"."prepaid_storage_ends_at" IS NULL OR "delivery_groups"."collection_available_from" IS NULL OR "delivery_groups"."prepaid_storage_ends_at" >= "delivery_groups"."collection_available_from")
);
--> statement-breakpoint
CREATE TABLE "dispatch_assignments" (
	"id" text PRIMARY KEY NOT NULL,
	"trip_id" text NOT NULL,
	"offer_id" text NOT NULL,
	"contract_id" text NOT NULL,
	"runner_id" text NOT NULL,
	"runner_channel" text NOT NULL,
	"runner_payable_kobo" bigint NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dispatch_assignments_channel_valid" CHECK ("dispatch_assignments"."runner_channel" IN ('internal', 'gig')),
	CONSTRAINT "dispatch_assignments_payable_nonnegative" CHECK ("dispatch_assignments"."runner_payable_kobo" >= 0)
);
--> statement-breakpoint
CREATE TABLE "dispatch_offers" (
	"id" text PRIMARY KEY NOT NULL,
	"trip_id" text NOT NULL,
	"runner_id" text NOT NULL,
	"runner_channel" text NOT NULL,
	"channel_preference" text DEFAULT 'any' NOT NULL,
	"route_snapshot" jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"offered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dispatch_offers_channel_valid" CHECK ("dispatch_offers"."runner_channel" IN ('internal', 'gig')),
	CONSTRAINT "dispatch_offers_preference_valid" CHECK ("dispatch_offers"."channel_preference" IN ('internal', 'gig', 'any')),
	CONSTRAINT "dispatch_offers_status_valid" CHECK ("dispatch_offers"."status" IN ('open', 'accepted', 'expired', 'rejected')),
	CONSTRAINT "dispatch_offers_expiry_valid" CHECK ("dispatch_offers"."expires_at" > "dispatch_offers"."offered_at")
);
--> statement-breakpoint
CREATE TABLE "dispatch_policies" (
	"id" text PRIMARY KEY NOT NULL,
	"market_id" text NOT NULL,
	"leg" text NOT NULL,
	"preferred_channel" text DEFAULT 'internal' NOT NULL,
	"gig_enabled" boolean DEFAULT false NOT NULL,
	"preferred_window_ms" integer DEFAULT 120000 NOT NULL,
	"all_runner_window_ms" integer DEFAULT 480000 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dispatch_policies_leg_valid" CHECK ("dispatch_policies"."leg" IN ('first-mile', 'second-mile', 'last-mile')),
	CONSTRAINT "dispatch_policies_channel_valid" CHECK ("dispatch_policies"."preferred_channel" IN ('internal', 'gig')),
	CONSTRAINT "dispatch_policies_gig_preference_valid" CHECK ("dispatch_policies"."preferred_channel" = 'internal' OR "dispatch_policies"."gig_enabled" = true),
	CONSTRAINT "dispatch_policies_windows_positive" CHECK ("dispatch_policies"."preferred_window_ms" > 0 AND "dispatch_policies"."all_runner_window_ms" > 0)
);
--> statement-breakpoint
CREATE TABLE "fulfillment_carts" (
	"cart_id" text PRIMARY KEY NOT NULL,
	"delivery_group_id" text NOT NULL,
	"market_id" text NOT NULL,
	"buyer_id" text NOT NULL,
	"payment_status" text DEFAULT 'pending' NOT NULL,
	"preparation_status" text DEFAULT 'being-prepared' NOT NULL,
	"bag_count" integer NOT NULL,
	"declared_bag_volume_cm3" double precision NOT NULL,
	"paid_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fulfillment_carts_payment_valid" CHECK ("fulfillment_carts"."payment_status" IN ('pending', 'paid')),
	CONSTRAINT "fulfillment_carts_preparation_valid" CHECK ("fulfillment_carts"."preparation_status" IN ('being-prepared', 'ready-for-collection')),
	CONSTRAINT "fulfillment_carts_bag_values_positive" CHECK ("fulfillment_carts"."bag_count" > 0 AND "fulfillment_carts"."declared_bag_volume_cm3" > 0),
	CONSTRAINT "fulfillment_carts_paid_timestamp_valid" CHECK (("fulfillment_carts"."payment_status" = 'paid') = ("fulfillment_carts"."paid_at" IS NOT NULL)),
	CONSTRAINT "fulfillment_carts_ready_timestamp_valid" CHECK (("fulfillment_carts"."preparation_status" = 'ready-for-collection') = ("fulfillment_carts"."ready_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "fulfillment_checkout_holds" (
	"cart_id" text NOT NULL,
	"payment_ref" text NOT NULL,
	"amount_kobo" bigint NOT NULL,
	"status" text DEFAULT 'verified' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "fulfillment_checkout_holds_cart_id_payment_ref_pk" PRIMARY KEY("cart_id","payment_ref"),
	CONSTRAINT "fulfillment_checkout_holds_status_valid" CHECK ("fulfillment_checkout_holds"."status" = 'verified'),
	CONSTRAINT "fulfillment_checkout_holds_amount_positive" CHECK ("fulfillment_checkout_holds"."amount_kobo" > 0)
);
--> statement-breakpoint
CREATE TABLE "fulfillment_checkout_quotes" (
	"quote_id" text PRIMARY KEY NOT NULL,
	"cart_id" text NOT NULL,
	"buyer_id" text NOT NULL,
	"market_id" text NOT NULL,
	"delivery_group_id" text NOT NULL,
	"plan_id" text NOT NULL,
	"service_day" date NOT NULL,
	"destination" jsonb NOT NULL,
	"goods_kobo" bigint NOT NULL,
	"delivery_kobo" bigint NOT NULL,
	"total_kobo" bigint NOT NULL,
	"status" text DEFAULT 'quoted' NOT NULL,
	"payment_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "fulfillment_checkout_quotes_status_valid" CHECK ("fulfillment_checkout_quotes"."status" IN ('quoted', 'committed', 'finalized')),
	CONSTRAINT "fulfillment_checkout_quotes_amounts_valid" CHECK ("fulfillment_checkout_quotes"."goods_kobo" >= 0 AND "fulfillment_checkout_quotes"."delivery_kobo" >= 0 AND "fulfillment_checkout_quotes"."total_kobo" = "fulfillment_checkout_quotes"."goods_kobo" + "fulfillment_checkout_quotes"."delivery_kobo"),
	CONSTRAINT "fulfillment_checkout_quotes_expiry_valid" CHECK ("fulfillment_checkout_quotes"."expires_at" > "fulfillment_checkout_quotes"."created_at")
);
--> statement-breakpoint
CREATE TABLE "fulfillment_outbox" (
	"id" text PRIMARY KEY NOT NULL,
	"aggregate_type" text NOT NULL,
	"aggregate_id" text NOT NULL,
	"event_type" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "fulfillment_outbox_status_valid" CHECK ("fulfillment_outbox"."status" IN ('pending', 'published', 'failed')),
	CONSTRAINT "fulfillment_outbox_attempts_nonnegative" CHECK ("fulfillment_outbox"."attempts" >= 0),
	CONSTRAINT "fulfillment_outbox_publication_valid" CHECK (("fulfillment_outbox"."status" = 'published') = ("fulfillment_outbox"."published_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "fulfillment_plan_groups" (
	"plan_id" text NOT NULL,
	"delivery_group_id" text NOT NULL,
	"sequence" integer NOT NULL,
	CONSTRAINT "fulfillment_plan_groups_plan_id_delivery_group_id_pk" PRIMARY KEY("plan_id","delivery_group_id"),
	CONSTRAINT "fulfillment_plan_groups_sequence_positive" CHECK ("fulfillment_plan_groups"."sequence" > 0)
);
--> statement-breakpoint
CREATE TABLE "fulfillment_plans" (
	"id" text PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fulfillment_plans_status_valid" CHECK ("fulfillment_plans"."status" IN ('draft', 'locked', 'dispatching', 'in-progress', 'completed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "fulfillment_product_packaging" (
	"product_id" text PRIMARY KEY NOT NULL,
	"cart_id" text NOT NULL,
	"seller_listing_id" text,
	"bag_category_id" text NOT NULL,
	"bag_category_version" integer NOT NULL,
	"bag_count" integer NOT NULL,
	"length_cm" double precision NOT NULL,
	"width_cm" double precision NOT NULL,
	"height_cm" double precision NOT NULL,
	"max_weight_kg" double precision NOT NULL,
	"reference_weight_kg" double precision NOT NULL,
	"svg_ref" text NOT NULL,
	"accepted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "fulfillment_product_packaging_count_version_positive" CHECK ("fulfillment_product_packaging"."bag_count" > 0 AND "fulfillment_product_packaging"."bag_category_version" > 0),
	CONSTRAINT "fulfillment_product_packaging_dimensions_positive" CHECK ("fulfillment_product_packaging"."length_cm" > 0 AND "fulfillment_product_packaging"."width_cm" > 0 AND "fulfillment_product_packaging"."height_cm" > 0),
	CONSTRAINT "fulfillment_product_packaging_weights_positive" CHECK ("fulfillment_product_packaging"."max_weight_kg" > 0 AND "fulfillment_product_packaging"."reference_weight_kg" > 0)
);
--> statement-breakpoint
CREATE TABLE "fulfillment_trip_stops" (
	"id" text PRIMARY KEY NOT NULL,
	"trip_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"kind" text NOT NULL,
	"point_id" text,
	"delivery_group_id" text,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"instructions" text,
	"arrived_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "fulfillment_trip_stops_sequence_positive" CHECK ("fulfillment_trip_stops"."sequence" > 0),
	CONSTRAINT "fulfillment_trip_stops_kind_valid" CHECK ("fulfillment_trip_stops"."kind" IN ('pickup', 'sortation', 'consolidation', 'delivery', 'collection')),
	CONSTRAINT "fulfillment_trip_stops_coordinates_valid" CHECK ("fulfillment_trip_stops"."latitude" BETWEEN -90 AND 90 AND "fulfillment_trip_stops"."longitude" BETWEEN -180 AND 180)
);
--> statement-breakpoint
CREATE TABLE "fulfillment_trips" (
	"id" text PRIMARY KEY NOT NULL,
	"plan_id" text NOT NULL,
	"leg" text NOT NULL,
	"route_id" text NOT NULL,
	"route_version" integer NOT NULL,
	"proposed_geometry" jsonb NOT NULL,
	"proposed_distance_meters" double precision NOT NULL,
	"proposed_duration_ms" bigint NOT NULL,
	"second_mile_load_id" text,
	"status" text DEFAULT 'proposed' NOT NULL,
	"actual_distance_meters" double precision,
	"actual_duration_ms" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "fulfillment_trips_leg_valid" CHECK ("fulfillment_trips"."leg" IN ('first-mile', 'second-mile', 'last-mile')),
	CONSTRAINT "fulfillment_trips_status_valid" CHECK ("fulfillment_trips"."status" IN ('proposed', 'dispatching', 'assigned', 'in-progress', 'completed', 'cancelled')),
	CONSTRAINT "fulfillment_trips_route_version_positive" CHECK ("fulfillment_trips"."route_version" > 0),
	CONSTRAINT "fulfillment_trips_proposed_measurements_nonnegative" CHECK ("fulfillment_trips"."proposed_distance_meters" >= 0 AND "fulfillment_trips"."proposed_duration_ms" >= 0),
	CONSTRAINT "fulfillment_trips_actual_measurements_nonnegative" CHECK (("fulfillment_trips"."actual_distance_meters" IS NULL OR "fulfillment_trips"."actual_distance_meters" >= 0) AND ("fulfillment_trips"."actual_duration_ms" IS NULL OR "fulfillment_trips"."actual_duration_ms" >= 0)),
	CONSTRAINT "fulfillment_trips_second_mile_load_valid" CHECK (("fulfillment_trips"."leg" = 'second-mile') = ("fulfillment_trips"."second_mile_load_id" IS NOT NULL)),
	CONSTRAINT "fulfillment_trips_completion_timestamp_valid" CHECK (("fulfillment_trips"."status" = 'completed') = ("fulfillment_trips"."completed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "logistics_network_points" (
	"id" text PRIMARY KEY NOT NULL,
	"market_id" text NOT NULL,
	"organization_id" text,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"collection_instructions" text,
	"collection_hours" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"operational_state" text DEFAULT 'active' NOT NULL,
	"bag_capacity" integer NOT NULL,
	"usable_volume_cm3" double precision NOT NULL,
	"daily_rent_kobo" bigint DEFAULT 0 NOT NULL,
	"minimum_storage_kobo" bigint DEFAULT 0 NOT NULL,
	"storage_margin_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"verification" text DEFAULT 'pending' NOT NULL,
	"verified_by" text,
	"verified_at" timestamp with time zone,
	"verification_due_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "logistics_network_points_kind_valid" CHECK ("logistics_network_points"."kind" IN ('sortation', 'consolidation')),
	CONSTRAINT "logistics_network_points_state_valid" CHECK ("logistics_network_points"."operational_state" IN ('active', 'paused', 'closed')),
	CONSTRAINT "logistics_network_points_verification_valid" CHECK ("logistics_network_points"."verification" IN ('pending', 'verified', 'suspended')),
	CONSTRAINT "logistics_network_points_capacity_positive" CHECK ("logistics_network_points"."bag_capacity" > 0 AND "logistics_network_points"."usable_volume_cm3" > 0),
	CONSTRAINT "logistics_network_points_storage_amounts_nonnegative" CHECK ("logistics_network_points"."daily_rent_kobo" >= 0 AND "logistics_network_points"."minimum_storage_kobo" >= 0),
	CONSTRAINT "logistics_network_points_coordinates_valid" CHECK ("logistics_network_points"."latitude" BETWEEN -90 AND 90 AND "logistics_network_points"."longitude" BETWEEN -180 AND 180),
	CONSTRAINT "logistics_network_points_verification_evidence" CHECK (("logistics_network_points"."verification" = 'verified') = ("logistics_network_points"."verified_by" IS NOT NULL AND "logistics_network_points"."verified_at" IS NOT NULL AND "logistics_network_points"."verification_due_at" IS NOT NULL)),
	CONSTRAINT "logistics_network_points_verification_due_valid" CHECK ("logistics_network_points"."verification_due_at" IS NULL OR "logistics_network_points"."verified_at" IS NULL OR "logistics_network_points"."verification_due_at" > "logistics_network_points"."verified_at")
);
--> statement-breakpoint
CREATE TABLE "logistics_routes" (
	"id" text NOT NULL,
	"version" integer NOT NULL,
	"leg" text NOT NULL,
	"origin_point_id" text NOT NULL,
	"destination_point_id" text,
	"geometry" jsonb NOT NULL,
	"distance_meters" double precision NOT NULL,
	"duration_ms" bigint NOT NULL,
	"stops" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone,
	CONSTRAINT "logistics_routes_id_version_pk" PRIMARY KEY("id","version"),
	CONSTRAINT "logistics_routes_version_positive" CHECK ("logistics_routes"."version" > 0),
	CONSTRAINT "logistics_routes_leg_valid" CHECK ("logistics_routes"."leg" IN ('first-mile', 'second-mile', 'last-mile')),
	CONSTRAINT "logistics_routes_measurements_nonnegative" CHECK ("logistics_routes"."distance_meters" >= 0 AND "logistics_routes"."duration_ms" >= 0)
);
--> statement-breakpoint
CREATE TABLE "manual_payout_approvals" (
	"worksheet_id" text PRIMARY KEY NOT NULL,
	"decision" text NOT NULL,
	"evidence_ref" text NOT NULL,
	"note" text NOT NULL,
	"decided_by" text NOT NULL,
	"decided_at" timestamp with time zone NOT NULL,
	"external_payment_reference" text,
	"external_payment_evidence_ref" text,
	"paid_at" timestamp with time zone,
	CONSTRAINT "manual_payout_approvals_decision_valid" CHECK ("manual_payout_approvals"."decision" IN ('approved', 'rejected')),
	CONSTRAINT "manual_payout_approvals_evidence_valid" CHECK (btrim("manual_payout_approvals"."evidence_ref") = "manual_payout_approvals"."evidence_ref" AND char_length("manual_payout_approvals"."evidence_ref") BETWEEN 1 AND 2048),
	CONSTRAINT "manual_payout_approvals_note_valid" CHECK (btrim("manual_payout_approvals"."note") = "manual_payout_approvals"."note" AND char_length("manual_payout_approvals"."note") BETWEEN 1 AND 2000),
	CONSTRAINT "manual_payout_approvals_payment_shape" CHECK ((
    "manual_payout_approvals"."external_payment_reference" IS NULL AND "manual_payout_approvals"."external_payment_evidence_ref" IS NULL AND "manual_payout_approvals"."paid_at" IS NULL
  ) OR (
    "manual_payout_approvals"."external_payment_reference" IS NOT NULL AND "manual_payout_approvals"."external_payment_evidence_ref" IS NOT NULL AND
    "manual_payout_approvals"."paid_at" IS NOT NULL AND "manual_payout_approvals"."paid_at" >= "manual_payout_approvals"."decided_at"
  )),
	CONSTRAINT "manual_payout_approvals_rejected_not_paid" CHECK ("manual_payout_approvals"."decision" = 'approved' OR "manual_payout_approvals"."external_payment_reference" IS NULL)
);
--> statement-breakpoint
CREATE TABLE "manual_payout_worksheets" (
	"id" text PRIMARY KEY NOT NULL,
	"worksheet_type" text NOT NULL,
	"trip_id" text,
	"runner_id" text,
	"contract_id" text,
	"actual_weight_kg" double precision,
	"actual_distance_km" double precision,
	"normalized_rate" jsonb,
	"point_id" text,
	"organization_id" text,
	"actual_volume_days" double precision,
	"daily_rent_kobo" bigint,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"calculation_snapshot" jsonb NOT NULL,
	"calculated_amount_kobo" bigint NOT NULL,
	"proposed_amount_kobo" bigint NOT NULL,
	"adjustment_reason" text,
	"adjustment_evidence_refs" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "manual_payout_worksheets_type_valid" CHECK ("manual_payout_worksheets"."worksheet_type" IN ('second-mile', 'consolidation')),
	CONSTRAINT "manual_payout_worksheets_status_valid" CHECK ("manual_payout_worksheets"."status" IN ('pending', 'approved', 'rejected', 'paid')),
	CONSTRAINT "manual_payout_worksheets_period_valid" CHECK ("manual_payout_worksheets"."period_end" > "manual_payout_worksheets"."period_start"),
	CONSTRAINT "manual_payout_worksheets_amounts_nonnegative" CHECK ("manual_payout_worksheets"."calculated_amount_kobo" >= 0 AND "manual_payout_worksheets"."proposed_amount_kobo" >= 0),
	CONSTRAINT "manual_payout_worksheets_second_mile_shape" CHECK ("manual_payout_worksheets"."worksheet_type" <> 'second-mile' OR (
    "manual_payout_worksheets"."trip_id" IS NOT NULL AND "manual_payout_worksheets"."runner_id" IS NOT NULL AND "manual_payout_worksheets"."contract_id" IS NOT NULL AND
    "manual_payout_worksheets"."actual_weight_kg" IS NOT NULL AND "manual_payout_worksheets"."actual_distance_km" IS NOT NULL AND
    "manual_payout_worksheets"."actual_weight_kg" > 0 AND "manual_payout_worksheets"."actual_distance_km" > 0 AND "manual_payout_worksheets"."normalized_rate" IS NOT NULL AND
    "manual_payout_worksheets"."point_id" IS NULL AND "manual_payout_worksheets"."organization_id" IS NULL AND "manual_payout_worksheets"."actual_volume_days" IS NULL AND "manual_payout_worksheets"."daily_rent_kobo" IS NULL
  )),
	CONSTRAINT "manual_payout_worksheets_consolidation_shape" CHECK ("manual_payout_worksheets"."worksheet_type" <> 'consolidation' OR (
    "manual_payout_worksheets"."point_id" IS NOT NULL AND "manual_payout_worksheets"."organization_id" IS NOT NULL AND
    "manual_payout_worksheets"."actual_volume_days" IS NOT NULL AND "manual_payout_worksheets"."daily_rent_kobo" IS NOT NULL AND
    "manual_payout_worksheets"."actual_volume_days" > 0 AND "manual_payout_worksheets"."daily_rent_kobo" >= 0 AND
    "manual_payout_worksheets"."trip_id" IS NULL AND "manual_payout_worksheets"."runner_id" IS NULL AND "manual_payout_worksheets"."contract_id" IS NULL AND
    "manual_payout_worksheets"."actual_weight_kg" IS NULL AND "manual_payout_worksheets"."actual_distance_km" IS NULL AND "manual_payout_worksheets"."normalized_rate" IS NULL
  )),
	CONSTRAINT "manual_payout_worksheets_adjustment_evidence_valid" CHECK ((
    "manual_payout_worksheets"."proposed_amount_kobo" = "manual_payout_worksheets"."calculated_amount_kobo" AND
    "manual_payout_worksheets"."adjustment_reason" IS NULL AND coalesce(array_length("manual_payout_worksheets"."adjustment_evidence_refs", 1), 0) = 0
  ) OR (
    "manual_payout_worksheets"."proposed_amount_kobo" <> "manual_payout_worksheets"."calculated_amount_kobo" AND
    "manual_payout_worksheets"."adjustment_reason" IS NOT NULL AND
    btrim("manual_payout_worksheets"."adjustment_reason") = "manual_payout_worksheets"."adjustment_reason" AND char_length("manual_payout_worksheets"."adjustment_reason") BETWEEN 1 AND 2000 AND
    coalesce(array_length("manual_payout_worksheets"."adjustment_evidence_refs", 1), 0) >= 1
  ))
);
--> statement-breakpoint
CREATE TABLE "packaging_discrepancies" (
	"id" text PRIMARY KEY NOT NULL,
	"product_id" text NOT NULL,
	"cart_id" text NOT NULL,
	"expected_snapshot" jsonb NOT NULL,
	"observed_snapshot" jsonb NOT NULL,
	"evidence_refs" text[] NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"recorded_by" text NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"resolved_by" text,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "packaging_discrepancies_status_valid" CHECK ("packaging_discrepancies"."status" IN ('open', 'accepted', 'resolved')),
	CONSTRAINT "packaging_discrepancies_evidence_required" CHECK (array_length("packaging_discrepancies"."evidence_refs", 1) >= 1),
	CONSTRAINT "packaging_discrepancies_resolution_valid" CHECK (("packaging_discrepancies"."status" = 'open') = ("packaging_discrepancies"."resolved_by" IS NULL AND "packaging_discrepancies"."resolved_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "runner_contracts" (
	"id" text PRIMARY KEY NOT NULL,
	"runner_id" text NOT NULL,
	"leg" text NOT NULL,
	"channel" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"fixed_consignment_fee_kobo" bigint,
	"rate_amount_kobo" bigint,
	"rate_weight_amount" double precision,
	"rate_weight_unit_kg" double precision,
	"rate_distance_km" double precision,
	"floor_rate" jsonb,
	"effective_from" timestamp with time zone NOT NULL,
	"effective_to" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runner_contracts_leg_valid" CHECK ("runner_contracts"."leg" IN ('first-mile', 'second-mile', 'last-mile')),
	CONSTRAINT "runner_contracts_channel_valid" CHECK ("runner_contracts"."channel" IN ('internal', 'gig')),
	CONSTRAINT "runner_contracts_effective_range_valid" CHECK ("runner_contracts"."effective_to" IS NULL OR "runner_contracts"."effective_to" > "runner_contracts"."effective_from"),
	CONSTRAINT "runner_contracts_first_mile_shape" CHECK ("runner_contracts"."leg" <> 'first-mile' OR ("runner_contracts"."fixed_consignment_fee_kobo" >= 0 AND "runner_contracts"."rate_amount_kobo" IS NULL AND "runner_contracts"."floor_rate" IS NULL)),
	CONSTRAINT "runner_contracts_second_mile_shape" CHECK ("runner_contracts"."leg" <> 'second-mile' OR ("runner_contracts"."fixed_consignment_fee_kobo" IS NULL AND "runner_contracts"."rate_amount_kobo" >= 0 AND "runner_contracts"."rate_weight_amount" > 0 AND "runner_contracts"."rate_weight_unit_kg" > 0 AND "runner_contracts"."rate_distance_km" > 0 AND "runner_contracts"."floor_rate" IS NULL)),
	CONSTRAINT "runner_contracts_last_mile_shape" CHECK ("runner_contracts"."leg" <> 'last-mile' OR ("runner_contracts"."fixed_consignment_fee_kobo" IS NULL AND "runner_contracts"."rate_amount_kobo" IS NULL AND "runner_contracts"."floor_rate" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "second_mile_load_carts" (
	"load_id" text NOT NULL,
	"cart_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "second_mile_load_carts_load_id_cart_id_pk" PRIMARY KEY("load_id","cart_id"),
	CONSTRAINT "second_mile_load_carts_sequence_positive" CHECK ("second_mile_load_carts"."sequence" > 0)
);
--> statement-breakpoint
CREATE TABLE "second_mile_loads" (
	"id" text PRIMARY KEY NOT NULL,
	"pallet_id" text NOT NULL,
	"sortation_point_id" text NOT NULL,
	"consolidation_point_id" text NOT NULL,
	"status" text DEFAULT 'building' NOT NULL,
	"bag_capacity" integer NOT NULL,
	"declared_bag_count" integer DEFAULT 0 NOT NULL,
	"actual_weight_kg" double precision,
	"actual_volume_cm3" double precision,
	"sortation_evidence_snapshot" jsonb,
	"sortation_verified_by" text,
	"sortation_verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sealed_at" timestamp with time zone,
	"received_at" timestamp with time zone,
	CONSTRAINT "second_mile_loads_status_valid" CHECK ("second_mile_loads"."status" IN ('building', 'sealed', 'in-transit', 'received')),
	CONSTRAINT "second_mile_loads_capacity_valid" CHECK ("second_mile_loads"."bag_capacity" > 0 AND "second_mile_loads"."declared_bag_count" >= 0 AND "second_mile_loads"."declared_bag_count" <= "second_mile_loads"."bag_capacity"),
	CONSTRAINT "second_mile_loads_actual_measurements_positive" CHECK ("second_mile_loads"."actual_weight_kg" IS NULL OR ("second_mile_loads"."actual_weight_kg" > 0 AND "second_mile_loads"."actual_volume_cm3" > 0)),
	CONSTRAINT "second_mile_loads_sortation_verification_shape" CHECK ((
    "second_mile_loads"."actual_weight_kg" IS NOT NULL AND "second_mile_loads"."actual_volume_cm3" IS NOT NULL AND
    "second_mile_loads"."sortation_evidence_snapshot" IS NOT NULL AND "second_mile_loads"."sortation_verified_by" IS NOT NULL AND "second_mile_loads"."sortation_verified_at" IS NOT NULL
  ) OR (
    "second_mile_loads"."actual_weight_kg" IS NULL AND "second_mile_loads"."actual_volume_cm3" IS NULL AND
    "second_mile_loads"."sortation_evidence_snapshot" IS NULL AND "second_mile_loads"."sortation_verified_by" IS NULL AND "second_mile_loads"."sortation_verified_at" IS NULL
  )),
	CONSTRAINT "second_mile_loads_sealed_requires_verification" CHECK ("second_mile_loads"."status" = 'building' OR "second_mile_loads"."actual_weight_kg" IS NOT NULL),
	CONSTRAINT "second_mile_loads_sealed_timestamp_valid" CHECK (("second_mile_loads"."status" = 'building') = ("second_mile_loads"."sealed_at" IS NULL)),
	CONSTRAINT "second_mile_loads_received_timestamp_valid" CHECK (("second_mile_loads"."status" = 'received') = ("second_mile_loads"."received_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "seller_listings" (
	"id" text PRIMARY KEY NOT NULL,
	"seller_id" text NOT NULL,
	"store_id" text NOT NULL,
	"market_id" text NOT NULL,
	"name" text NOT NULL,
	"content" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"media" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"product_template" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"fulfillment" text NOT NULL,
	"bag_category_id" text NOT NULL,
	"bag_category_version" integer NOT NULL,
	"active_product_id" text,
	"active_negotiation_id" text,
	"state" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "seller_listings_fulfillment_valid" CHECK ("seller_listings"."fulfillment" IN ('runner-pickup', 'seller-self-submit')),
	CONSTRAINT "seller_listings_state_valid" CHECK ("seller_listings"."state" IN ('active', 'inactive', 'restock')),
	CONSTRAINT "seller_listings_bag_version_positive" CHECK ("seller_listings"."bag_category_version" > 0),
	CONSTRAINT "seller_listings_active_product_state_valid" CHECK ("seller_listings"."active_product_id" IS NULL OR "seller_listings"."state" = 'active'),
	CONSTRAINT "seller_listings_active_negotiation_product_valid" CHECK ("seller_listings"."active_negotiation_id" IS NULL OR "seller_listings"."active_product_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "logistics_route_cache" (
	"cache_key" text PRIMARY KEY NOT NULL,
	"distance_meters" bigint NOT NULL,
	"duration_ms" bigint NOT NULL,
	"geometry" jsonb NOT NULL,
	"ordered_stop_ids" text[] NOT NULL,
	"calculated_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "custody_challenges" ADD CONSTRAINT "custody_challenges_trip_id_fulfillment_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."fulfillment_trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_event_subjects" ADD CONSTRAINT "custody_event_subjects_event_id_custody_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."custody_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_events" ADD CONSTRAINT "custody_events_trip_id_fulfillment_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."fulfillment_trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_events" ADD CONSTRAINT "custody_events_challenge_id_custody_challenges_id_fk" FOREIGN KEY ("challenge_id") REFERENCES "public"."custody_challenges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_groups" ADD CONSTRAINT "delivery_groups_consolidation_point_id_logistics_network_points_id_fk" FOREIGN KEY ("consolidation_point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch_assignments" ADD CONSTRAINT "dispatch_assignments_trip_id_fulfillment_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."fulfillment_trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch_assignments" ADD CONSTRAINT "dispatch_assignments_offer_id_dispatch_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."dispatch_offers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch_assignments" ADD CONSTRAINT "dispatch_assignments_contract_id_runner_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."runner_contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch_offers" ADD CONSTRAINT "dispatch_offers_trip_id_fulfillment_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."fulfillment_trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_carts" ADD CONSTRAINT "fulfillment_carts_delivery_group_id_delivery_groups_id_fk" FOREIGN KEY ("delivery_group_id") REFERENCES "public"."delivery_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_plan_groups" ADD CONSTRAINT "fulfillment_plan_groups_plan_id_fulfillment_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."fulfillment_plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_plan_groups" ADD CONSTRAINT "fulfillment_plan_groups_delivery_group_id_delivery_groups_id_fk" FOREIGN KEY ("delivery_group_id") REFERENCES "public"."delivery_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_product_packaging" ADD CONSTRAINT "fulfillment_product_packaging_cart_id_fulfillment_carts_cart_id_fk" FOREIGN KEY ("cart_id") REFERENCES "public"."fulfillment_carts"("cart_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_product_packaging" ADD CONSTRAINT "fulfillment_product_packaging_seller_listing_id_seller_listings_id_fk" FOREIGN KEY ("seller_listing_id") REFERENCES "public"."seller_listings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_trip_stops" ADD CONSTRAINT "fulfillment_trip_stops_trip_id_fulfillment_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."fulfillment_trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_trip_stops" ADD CONSTRAINT "fulfillment_trip_stops_delivery_group_id_delivery_groups_id_fk" FOREIGN KEY ("delivery_group_id") REFERENCES "public"."delivery_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_trips" ADD CONSTRAINT "fulfillment_trips_plan_id_fulfillment_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."fulfillment_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_trips" ADD CONSTRAINT "fulfillment_trips_second_mile_load_id_second_mile_loads_id_fk" FOREIGN KEY ("second_mile_load_id") REFERENCES "public"."second_mile_loads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "logistics_routes" ADD CONSTRAINT "logistics_routes_origin_point_id_logistics_network_points_id_fk" FOREIGN KEY ("origin_point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "logistics_routes" ADD CONSTRAINT "logistics_routes_destination_point_id_logistics_network_points_id_fk" FOREIGN KEY ("destination_point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_payout_approvals" ADD CONSTRAINT "manual_payout_approvals_worksheet_id_manual_payout_worksheets_id_fk" FOREIGN KEY ("worksheet_id") REFERENCES "public"."manual_payout_worksheets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_payout_worksheets" ADD CONSTRAINT "manual_payout_worksheets_trip_id_fulfillment_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."fulfillment_trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_payout_worksheets" ADD CONSTRAINT "manual_payout_worksheets_contract_id_runner_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."runner_contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_payout_worksheets" ADD CONSTRAINT "manual_payout_worksheets_point_id_logistics_network_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "packaging_discrepancies" ADD CONSTRAINT "packaging_discrepancies_product_id_fulfillment_product_packaging_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."fulfillment_product_packaging"("product_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "packaging_discrepancies" ADD CONSTRAINT "packaging_discrepancies_cart_id_fulfillment_carts_cart_id_fk" FOREIGN KEY ("cart_id") REFERENCES "public"."fulfillment_carts"("cart_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "second_mile_load_carts" ADD CONSTRAINT "second_mile_load_carts_load_id_second_mile_loads_id_fk" FOREIGN KEY ("load_id") REFERENCES "public"."second_mile_loads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "second_mile_load_carts" ADD CONSTRAINT "second_mile_load_carts_cart_id_fulfillment_carts_cart_id_fk" FOREIGN KEY ("cart_id") REFERENCES "public"."fulfillment_carts"("cart_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "second_mile_loads" ADD CONSTRAINT "second_mile_loads_sortation_point_id_logistics_network_points_id_fk" FOREIGN KEY ("sortation_point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "second_mile_loads" ADD CONSTRAINT "second_mile_loads_consolidation_point_id_logistics_network_points_id_fk" FOREIGN KEY ("consolidation_point_id") REFERENCES "public"."logistics_network_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bag_categories_one_active_version_unique" ON "bag_categories" USING btree ("id") WHERE "bag_categories"."active" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "custody_challenges_digest_unique" ON "custody_challenges" USING btree ("challenge_digest");--> statement-breakpoint
CREATE INDEX "custody_challenges_actor_expiry_idx" ON "custody_challenges" USING btree ("issued_to_actor_id","expires_at");--> statement-breakpoint
CREATE INDEX "custody_challenges_trip_idx" ON "custody_challenges" USING btree ("trip_id","issued_at");--> statement-breakpoint
CREATE INDEX "custody_event_subjects_subject_idx" ON "custody_event_subjects" USING btree ("subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "custody_events_trip_occurred_idx" ON "custody_events" USING btree ("trip_id","occurred_at");--> statement-breakpoint
CREATE INDEX "custody_events_state_recorded_idx" ON "custody_events" USING btree ("confirmation_state","recorded_at");--> statement-breakpoint
CREATE UNIQUE INDEX "custody_events_one_confirmed_challenge_unique" ON "custody_events" USING btree ("challenge_id") WHERE "custody_events"."confirmation_state" = 'confirmed';--> statement-breakpoint
CREATE INDEX "delivery_groups_buyer_created_idx" ON "delivery_groups" USING btree ("buyer_id","created_at");--> statement-breakpoint
CREATE INDEX "delivery_groups_buyer_status_action_idx" ON "delivery_groups" USING btree ("buyer_id","buyer_status","action_state");--> statement-breakpoint
CREATE INDEX "delivery_groups_consolidation_lock_idx" ON "delivery_groups" USING btree ("consolidation_point_id","locked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "dispatch_assignments_one_per_trip_unique" ON "dispatch_assignments" USING btree ("trip_id");--> statement-breakpoint
CREATE UNIQUE INDEX "dispatch_assignments_offer_unique" ON "dispatch_assignments" USING btree ("offer_id");--> statement-breakpoint
CREATE INDEX "dispatch_assignments_runner_idx" ON "dispatch_assignments" USING btree ("runner_id","accepted_at");--> statement-breakpoint
CREATE UNIQUE INDEX "dispatch_offers_one_open_runner_trip_unique" ON "dispatch_offers" USING btree ("trip_id","runner_id") WHERE "dispatch_offers"."status" = 'open';--> statement-breakpoint
CREATE INDEX "dispatch_offers_runner_status_idx" ON "dispatch_offers" USING btree ("runner_id","status","expires_at");--> statement-breakpoint
CREATE INDEX "dispatch_offers_trip_status_idx" ON "dispatch_offers" USING btree ("trip_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "dispatch_policies_one_active_leg_unique" ON "dispatch_policies" USING btree ("market_id","leg") WHERE "dispatch_policies"."active" = true;--> statement-breakpoint
CREATE INDEX "fulfillment_carts_group_readiness_idx" ON "fulfillment_carts" USING btree ("delivery_group_id","payment_status","preparation_status");--> statement-breakpoint
CREATE INDEX "fulfillment_carts_buyer_market_idx" ON "fulfillment_carts" USING btree ("buyer_id","market_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfillment_checkout_holds_payment_ref_unique" ON "fulfillment_checkout_holds" USING btree ("payment_ref");--> statement-breakpoint
CREATE INDEX "fulfillment_checkout_holds_cart_status_idx" ON "fulfillment_checkout_holds" USING btree ("cart_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfillment_checkout_quotes_cart_unique" ON "fulfillment_checkout_quotes" USING btree ("cart_id");--> statement-breakpoint
CREATE INDEX "fulfillment_checkout_quotes_status_expiry_idx" ON "fulfillment_checkout_quotes" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "fulfillment_checkout_quotes_group_plan_idx" ON "fulfillment_checkout_quotes" USING btree ("delivery_group_id","plan_id");--> statement-breakpoint
CREATE INDEX "fulfillment_checkout_quotes_buyer_created_idx" ON "fulfillment_checkout_quotes" USING btree ("buyer_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfillment_outbox_dedupe_unique" ON "fulfillment_outbox" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "fulfillment_outbox_delivery_idx" ON "fulfillment_outbox" USING btree ("status","available_at");--> statement-breakpoint
CREATE INDEX "fulfillment_outbox_aggregate_idx" ON "fulfillment_outbox" USING btree ("aggregate_type","aggregate_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfillment_plan_groups_one_plan_per_group_unique" ON "fulfillment_plan_groups" USING btree ("delivery_group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfillment_plan_groups_sequence_unique" ON "fulfillment_plan_groups" USING btree ("plan_id","sequence");--> statement-breakpoint
CREATE INDEX "fulfillment_plans_status_created_idx" ON "fulfillment_plans" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "fulfillment_product_packaging_cart_idx" ON "fulfillment_product_packaging" USING btree ("cart_id");--> statement-breakpoint
CREATE INDEX "fulfillment_product_packaging_listing_idx" ON "fulfillment_product_packaging" USING btree ("seller_listing_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfillment_trip_stops_sequence_unique" ON "fulfillment_trip_stops" USING btree ("trip_id","sequence");--> statement-breakpoint
CREATE INDEX "fulfillment_trip_stops_group_idx" ON "fulfillment_trip_stops" USING btree ("delivery_group_id");--> statement-breakpoint
CREATE INDEX "fulfillment_trips_plan_leg_idx" ON "fulfillment_trips" USING btree ("plan_id","leg");--> statement-breakpoint
CREATE INDEX "fulfillment_trips_status_idx" ON "fulfillment_trips" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfillment_trips_second_mile_load_unique" ON "fulfillment_trips" USING btree ("second_mile_load_id") WHERE "fulfillment_trips"."second_mile_load_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "logistics_network_points_market_kind_state_idx" ON "logistics_network_points" USING btree ("market_id","kind","operational_state");--> statement-breakpoint
CREATE INDEX "logistics_network_points_organization_idx" ON "logistics_network_points" USING btree ("organization_id","verification");--> statement-breakpoint
CREATE UNIQUE INDEX "logistics_routes_one_active_version_unique" ON "logistics_routes" USING btree ("id","leg") WHERE "logistics_routes"."active" = true;--> statement-breakpoint
CREATE INDEX "logistics_routes_points_idx" ON "logistics_routes" USING btree ("origin_point_id","destination_point_id","leg");--> statement-breakpoint
CREATE UNIQUE INDEX "manual_payout_approvals_external_reference_unique" ON "manual_payout_approvals" USING btree ("external_payment_reference") WHERE "manual_payout_approvals"."external_payment_reference" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "manual_payout_worksheets_second_mile_period_unique" ON "manual_payout_worksheets" USING btree ("trip_id","period_start","period_end") WHERE "manual_payout_worksheets"."worksheet_type" = 'second-mile';--> statement-breakpoint
CREATE UNIQUE INDEX "manual_payout_worksheets_consolidation_period_unique" ON "manual_payout_worksheets" USING btree ("point_id","organization_id","period_start","period_end") WHERE "manual_payout_worksheets"."worksheet_type" = 'consolidation';--> statement-breakpoint
CREATE INDEX "manual_payout_worksheets_runner_status_idx" ON "manual_payout_worksheets" USING btree ("runner_id","status");--> statement-breakpoint
CREATE INDEX "manual_payout_worksheets_point_period_idx" ON "manual_payout_worksheets" USING btree ("point_id","period_start","period_end");--> statement-breakpoint
CREATE INDEX "packaging_discrepancies_cart_status_idx" ON "packaging_discrepancies" USING btree ("cart_id","status");--> statement-breakpoint
CREATE INDEX "packaging_discrepancies_product_idx" ON "packaging_discrepancies" USING btree ("product_id","recorded_at");--> statement-breakpoint
CREATE INDEX "runner_contracts_eligibility_idx" ON "runner_contracts" USING btree ("leg","channel","active","effective_from");--> statement-breakpoint
CREATE INDEX "runner_contracts_runner_idx" ON "runner_contracts" USING btree ("runner_id","active");--> statement-breakpoint
CREATE UNIQUE INDEX "second_mile_load_carts_one_load_per_cart_unique" ON "second_mile_load_carts" USING btree ("cart_id");--> statement-breakpoint
CREATE UNIQUE INDEX "second_mile_load_carts_sequence_unique" ON "second_mile_load_carts" USING btree ("load_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "second_mile_loads_pallet_unique" ON "second_mile_loads" USING btree ("pallet_id");--> statement-breakpoint
CREATE INDEX "second_mile_loads_sortation_status_idx" ON "second_mile_loads" USING btree ("sortation_point_id","status");--> statement-breakpoint
CREATE INDEX "second_mile_loads_consolidation_status_idx" ON "second_mile_loads" USING btree ("consolidation_point_id","status");--> statement-breakpoint
CREATE INDEX "seller_listings_store_state_idx" ON "seller_listings" USING btree ("store_id","state");--> statement-breakpoint
CREATE INDEX "seller_listings_seller_market_idx" ON "seller_listings" USING btree ("seller_id","market_id");--> statement-breakpoint
CREATE UNIQUE INDEX "seller_listings_active_product_unique" ON "seller_listings" USING btree ("active_product_id") WHERE "seller_listings"."active_product_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "seller_listings_active_negotiation_unique" ON "seller_listings" USING btree ("active_negotiation_id") WHERE "seller_listings"."active_negotiation_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "logistics_route_cache_expiry_idx" ON "logistics_route_cache" USING btree ("expires_at");