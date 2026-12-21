CREATE TABLE "shop_item_dictionary" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"merged_into_id" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	CONSTRAINT "shop_item_dictionary_normalized_name_unique" UNIQUE("normalized_name")
);
--> statement-breakpoint
ALTER TABLE "shop_items" ADD COLUMN "dictionary_id" text;--> statement-breakpoint
INSERT INTO "shop_item_dictionary" (
	"id", "name", "normalized_name", "active", "created_by", "created_at", "updated_at", "reviewed_by", "reviewed_at"
)
SELECT
	'shop-item-dictionary:' || md5(item."normalized_name"),
	MIN(item."name"),
	item."normalized_name",
	true,
	'system:dictionary-backfill',
	MIN(item."created_at"),
	MAX(item."updated_at"),
	'system:dictionary-backfill',
	now()
FROM "shop_items" item
WHERE item."normalized_name" <> ''
GROUP BY item."normalized_name"
ON CONFLICT ("normalized_name") DO NOTHING;--> statement-breakpoint
UPDATE "shop_items" item
SET "dictionary_id" = dictionary."id"
FROM "shop_item_dictionary" dictionary
WHERE item."normalized_name" = dictionary."normalized_name";--> statement-breakpoint
ALTER TABLE "shop_items" ADD CONSTRAINT "shop_items_dictionary_id_shop_item_dictionary_id_fk" FOREIGN KEY ("dictionary_id") REFERENCES "public"."shop_item_dictionary"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shop_item_dictionary_active_name_idx" ON "shop_item_dictionary" USING btree ("active","normalized_name");--> statement-breakpoint
CREATE INDEX "shop_item_dictionary_review_idx" ON "shop_item_dictionary" USING btree ("reviewed_at","created_at");--> statement-breakpoint
CREATE INDEX "shop_items_dictionary_id_idx" ON "shop_items" USING btree ("dictionary_id");--> statement-breakpoint
ALTER TABLE "shop_items" DROP COLUMN "attributes";--> statement-breakpoint
ALTER TABLE "stores" DROP COLUMN "shop_items";