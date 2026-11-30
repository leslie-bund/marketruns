import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const buyerHome = read("app/buyer/index.tsx");
const sellerHome = read("app/seller/index.tsx");
const sellerRun = read("app/seller/trip.tsx");
const sellerTabs = read("app/seller/_layout.tsx");
const checkout = read("app/buyer/checkout.tsx");
const post = read("app/buyer/post.tsx");
const controls = read("src/ui/controls.tsx");

const ownedScreens = [
  "app/buyer/index.tsx",
  "app/buyer/post.tsx",
  "app/buyer/products.tsx",
  "app/buyer/negotiation.tsx",
  "app/buyer/cart.tsx",
  "app/buyer/checkout.tsx",
  "app/buyer/run.tsx",
  "app/seller/index.tsx",
  "app/seller/join.tsx",
  "app/seller/store.tsx",
  "app/capabilities.tsx",
  "app/seller/respond.tsx",
  "app/seller/negotiations.tsx",
  "app/seller/negotiation.tsx",
  "app/seller/trip.tsx",
  "app/runner/index.tsx",
  "app/runner/handoff.tsx",
  "app/notifications.tsx",
  "app/receipt.tsx",
  "app/signin.tsx",
  "app/device-reset.tsx",
  "app/consumer-policy.tsx",
];

test("owned screens use clear titles without decorative eyebrows", () => {
  for (const path of ownedScreens) assert.doesNotMatch(read(path), /eyebrow=/, path);
});

test("home screens do not duplicate existing tab navigation", () => {
  assert.doesNotMatch(buyerHome, /\/buyer\/cart|\/buyer\/run/);
  assert.doesNotMatch(sellerHome, /\/seller\/negotiations|\/seller\/trip/);
});

test("visible seller Trip labels are Run labels without changing the route", () => {
  assert.match(sellerRun, /<Page title="Run">/);
  assert.doesNotMatch(sellerRun, /title="Trip"|Active trips|this trip|View trip/);
  assert.match(sellerTabs, /name="trip"/);
  assert.match(sellerTabs, /title: "Run"/);
  assert.match(sellerTabs, /tabBarLabel: "Run"/);
});

test("long option lists use shared comboboxes and binary choices use compact options", () => {
  assert.match(controls, /export function ComboBox/);
  assert.match(controls, /export function OptionGroup/);
  assert.match(post, /<ComboBox/);
  assert.match(checkout, /<ComboBox/);
  assert.equal(checkout.match(/<OptionGroup/g)?.length, 2);
});

test("concise UI preserves evidence, consent, and availability meaning", () => {
  const buyerRun = read("app/buyer/run.tsx");
  const capture = read("src/features/capture-media.tsx");
  const signIn = read("app/signin.tsx");
  const recovery = read("app/device-reset.tsx");
  assert.match(buyerRun, /Photo required · auto-confirm paused/);
  assert.match(buyerRun, /settlement paused for review/);
  assert.match(capture, /Camera only · video up to 15 seconds/);
  for (const source of [signIn, recovery]) {
    assert.match(source, /biometric-capture-v2/);
    assert.match(source, /transit-only/);
    assert.match(source, /1:N search/);
  }
  assert.match(sellerHome, /New Intent availability/);
  assert.match(sellerHome, /"Enabled"/);
  assert.doesNotMatch(sellerHome, /Online with fresh GPS/);
});
