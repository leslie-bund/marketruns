import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Buyer Intents are selection-only and carry the global dictionary id", async () => {
  const [screen, api] = await Promise.all([read("app/buyer/post.tsx"), read("src/api/client.ts")]);
  assert.match(screen, /shopItemDictionaryId: draft\.dictionaryId/);
  assert.match(screen, /Search and select a Shop Item/);
  assert.doesNotMatch(screen, /Custom Shop Item/);
  assert.match(api, /shopItemDictionaryIds/);
});

test("Seller Store flows search and create global dictionary entries", async () => {
  const [join, store, api] = await Promise.all([
    read("app/seller/join.tsx"),
    read("app/seller/store.tsx"),
    read("src/api/adr.ts"),
  ]);
  assert.match(join, /Search the global Shop Item dictionary/);
  assert.match(join, /ensureShopItemDictionaryEntry/);
  assert.match(store, /Create & add/);
  assert.match(api, /body: JSON\.stringify\(\{ dictionaryId \}\)/);
});
