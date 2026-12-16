import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
let server;
let api;
let InvitationPanel;

before(async () => {
  server = await createServer({ root, logLevel: "silent", server: { middlewareMode: true, hmr: false } });
  api = await server.ssrLoadModule("/src/lib/logistics-api.ts");
  InvitationPanel = (await server.ssrLoadModule("/src/components/logistics/MusterOrganizationInvitationPanel.tsx")).default;
});

after(async () => {
  await server.close();
});

const input = { name: "Island Sortation Operators", slug: "island-sortation", ownerEmail: "owner@example.test", resend: true };

async function withFetch(mock, run) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try { return await run(); } finally { globalThis.fetch = original; }
}

test("Muster Organization invitation POSTs the exact admin contract and returns edge fields", async () => {
  const calls = [];
  const edgeResponse = {
    organization: { id: "organization:1", slug: input.slug },
    invitation: { id: "invitation:1", status: "pending" },
    delivery: { status: "sent", reference: "email:1" },
  };
  const result = await withFetch(async (path, init) => {
    calls.push({ path, init });
    return Response.json(edgeResponse);
  }, () => api.inviteMusterOrganization(input));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/ops/api/logistics/organizations/invite");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.credentials, "same-origin");
  assert.deepEqual(JSON.parse(calls[0].init.body), input);
  assert.deepEqual(result, edgeResponse);
});

test("invitation input rejects unsafe slugs, invalid email, and non-boolean resend before fetch", async () => {
  let calls = 0;
  await withFetch(async () => { calls += 1; return Response.json({}); }, async () => {
    await assert.rejects(api.inviteMusterOrganization({ ...input, slug: "Island Sortation" }), /Invalid Muster Organization invitation/);
    await assert.rejects(api.inviteMusterOrganization({ ...input, slug: "island_sortation" }), /Invalid Muster Organization invitation/);
    await assert.rejects(api.inviteMusterOrganization({ ...input, ownerEmail: "not-an-email" }), /Invalid Muster Organization invitation/);
    await assert.rejects(api.inviteMusterOrganization({ ...input, resend: "yes" }), /Invalid Muster Organization invitation/);
  });
  assert.equal(calls, 0);
});

test("edge authorization and delivery failures propagate without a fabricated organization", async () => {
  await withFetch(async () => Response.json({ message: "Admin role required" }, { status: 403 }), async () => {
    await assert.rejects(
      api.inviteMusterOrganization(input),
      (error) => error.status === 403 && error.message === "Admin role required",
    );
  });
  await withFetch(async () => Response.json({ organization: { id: "organization:1" }, invitation: { id: "invitation:1" } }), async () => {
    await assert.rejects(api.inviteMusterOrganization(input), /Invalid Muster Organization invitation/);
  });
});

test("viewer, operator, and finance equivalents receive no invitation form", () => {
  const html = renderToStaticMarkup(createElement(InvitationPanel, { isAdmin: false }));
  assert.match(html, /Admin authorization is required to request or resend invitations/);
  assert.match(html, /Muster invitation flow/);
  assert.match(html, /never creates an Organization in the browser/);
  assert.doesNotMatch(html, /<form|<input|Request Muster invitation|Resend Muster invitation/);
});

test("admin form exposes name, URL-safe slug, owner email, and explicit resend behavior", () => {
  const html = renderToStaticMarkup(createElement(InvitationPanel, { isAdmin: true }));
  assert.match(html, /Organization name/);
  assert.match(html, /URL-safe slug/);
  assert.match(html, /pattern="\[a-z0-9\]\+\(\?:-\[a-z0-9\]\+\)\*"/);
  assert.match(html, /Owner email/);
  assert.match(html, /type="email"/);
  assert.match(html, /type="checkbox"/);
  assert.match(html, /Off requests an initial invitation\. On asks the edge to resend/);
  assert.match(html, /Request Muster invitation/);
  assert.match(html, /no Organization is created client-side/);
});

test("Logistics Operators tab gates the panel to admin and shows success only after the edge response", async () => {
  const [page, panel] = await Promise.all([
    readFile(new URL("../src/pages/LogisticsPage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/logistics/MusterOrganizationInvitationPanel.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(page, /\{ id: "operators", label: "Operators & invitations" \}/);
  assert.match(page, /tab === "operators" && <MusterOrganizationInvitationPanel isAdmin=\{user\.role === "admin"\} \/>/);
  assert.match(panel, /setResult\(await inviteMusterOrganization\(\{ name, slug, ownerEmail, resend \}\)\)/);
  assert.match(panel, /setError\(reason instanceof Error/);
  assert.match(panel, /Organization, invitation, and delivery response/);
  assert.doesNotMatch(panel, /createOrganization|Organization created|created successfully|setTimeout/);
});
