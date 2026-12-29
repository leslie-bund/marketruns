import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const products = source("app/buyer/products.tsx");
const respond = source("app/seller/respond.tsx");
const captureMedia = source("src/features/capture-media.tsx");
const notifications = source("app/notifications.tsx");
const negotiations = source("app/seller/negotiations.tsx");
const badges = source("src/features/seller/hooks.ts");
const opsCapture = source("../ops/src/lib/format.ts");
const opsEvidence = source("../ops/src/components/ops.tsx");

test("product and ops evidence never rely on unauthenticated image links", () => {
  assert.match(products, /productCaptureUrl\(product.id\)/);
  assert.match(products, /headers: \{ \.\.\.sessionHeaders\(\), \.\.\.participantHeaders\(\) \}/);
  assert.match(respond, /CaptureMediaInput purpose="product"/);
  assert.match(captureMedia, /captureUrl\(value.photo.ref\), headers:/);
  assert.match(opsCapture, /`\/ops\/api\/captures\/\$\{encodeURIComponent/);
  assert.match(opsEvidence, /href=\{url\}/);
  assert.doesNotMatch(opsEvidence, /href="\/captures\//);
});

test("notification centre distinguishes first load, pages results, and reports read errors", () => {
  assert.match(notifications, /useState<NotificationListResponse \| null>\(null\)/);
  assert.match(notifications, /Loading notifications…/);
  assert.match(notifications, /PAGE_SIZE/);
  assert.match(notifications, /title="Previous"/);
  assert.match(notifications, /title="Next"/);
  assert.match(notifications, /Mark loaded as read/);
  assert.match(notifications, /Could not mark the notification as read/);
  assert.doesNotMatch(notifications, /Mark all as read/);
  assert.match(notifications, /NotificationDeepLinkSchema\.safeParse\(deepLink\)/);
  assert.doesNotMatch(notifications, /router\.push\(deepLink/);
});

test("accepted Products open the replacement pickup screen with seller-scoped assigned Trips", () => {
  assert.match(negotiations, /pathname: "\/seller\/trip"/);
  assert.match(badges, /listSellerTrips/);
  assert.match(badges, /trip\.status === "assigned"/);
});
