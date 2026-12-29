ALTER TABLE "manual_payout_worksheets" DROP CONSTRAINT "manual_payout_worksheets_second_mile_shape";--> statement-breakpoint
ALTER TABLE "manual_payout_worksheets" ADD CONSTRAINT "manual_payout_worksheets_second_mile_shape" CHECK ("manual_payout_worksheets"."worksheet_type" <> 'second-mile' OR (
    "manual_payout_worksheets"."trip_id" IS NOT NULL AND "manual_payout_worksheets"."runner_id" IS NOT NULL AND "manual_payout_worksheets"."contract_id" IS NOT NULL AND
    "manual_payout_worksheets"."actual_weight_kg" IS NOT NULL AND "manual_payout_worksheets"."actual_weight_kg" > 0 AND
    ("manual_payout_worksheets"."actual_distance_km" IS NULL OR "manual_payout_worksheets"."actual_distance_km" > 0) AND "manual_payout_worksheets"."normalized_rate" IS NOT NULL AND
    "manual_payout_worksheets"."point_id" IS NULL AND "manual_payout_worksheets"."organization_id" IS NULL AND "manual_payout_worksheets"."actual_volume_days" IS NULL AND "manual_payout_worksheets"."daily_rent_kobo" IS NULL
  ));