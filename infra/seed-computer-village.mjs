#!/usr/bin/env node
import postgres from "postgres";

const entries = [
  "USB-C Fast Charger",
  "Power Bank (20000mAh)",
  "Bluetooth Earphones",
  "Screen Protector",
  "Memory Card (128GB)",
];

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Set DATABASE_URL for the Computer Village dictionary seed");

const client = postgres(databaseUrl, { max: 1, prepare: false });
try {
  let created = 0;
  for (const [index, name] of entries.entries()) {
    const id = `shop-item-dictionary:computer-village:${index + 1}`;
    const inserted = await client`
      INSERT INTO shop_item_dictionary (
        id, name, normalized_name, active, merged_into_id, created_by, created_at, updated_at, reviewed_by, reviewed_at
      ) VALUES (
        ${id}, ${name}, normalize_shop_item_name(${name}), true, null,
        'system:computer-village-seed', now(), now(), 'system:computer-village-seed', now()
      )
      ON CONFLICT (normalized_name) DO NOTHING
      RETURNING id
    `;
    if (inserted.length === 1) created += 1;
  }
  console.log(`Computer Village dictionary seed complete: ${created} created, ${entries.length - created} already present.`);
} finally {
  await client.end();
}
