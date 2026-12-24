import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("Markets delegates point management to Logistics Network Points", async () => {
  const [markets, readme, runbook] = await Promise.all([
    read("../src/pages/MarketsPage.tsx"),
    read("../README.md"),
    read("../../../docs/runbooks/first-live-test.md"),
  ]);
  assert.doesNotMatch(markets, /MusterPointsPanel|admin\/muster|Muster points/);
  assert.match(markets, /to="\/logistics\?tab=configuration"/);
  assert.match(markets, /Configuration → Network Points/);
  assert.match(readme, /Logistics → Configuration → Network Points/);
  assert.doesNotMatch(readme, /Markets → Muster Points/);
  assert.doesNotMatch(runbook, /Markets → Muster Points/);
  await assert.rejects(readFile(new URL("../src/components/MusterPointsPanel.tsx", import.meta.url)), { code: "ENOENT" });
});

test("Logistics opens the Configuration tab from the canonical Network Points link", async () => {
  const [source, readme] = await Promise.all([read("../src/pages/LogisticsPage.tsx"), read("../README.md")]);
  assert.match(source, /useSearchParams\(\)/);
  assert.match(source, /searchParams\.get\("tab"\)/);
  assert.match(source, /isTab\(requestedTab\) \? requestedTab : "network"/);
  assert.match(source, /setSearchParams\(next, \{ replace: true \}\)/);
  assert.match(readme, /single Ops point-management surface/);
});

test("the legacy Muster point write helpers are no longer exposed by the Ops client", async () => {
  const source = await read("../src/lib/ops-api.ts");
  for (const helper of ["updateMusterPolicy", "createMusterPoint", "updateMusterPoint", "deactivateMusterPoint", "setMusterPointStaff", "createCalibratedScale", "revalidateScale", "setScaleActive"]) {
    assert.doesNotMatch(source, new RegExp(`function ${helper}\\b`));
  }
});
