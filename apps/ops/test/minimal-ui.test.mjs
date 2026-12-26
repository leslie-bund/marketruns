import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const user = {
  id: "operator-1",
  name: "Ada",
  email: "ada@marketruns.org",
  role: "admin",
  mustChangePassword: false,
};

let server;
let components;
let RunDetail;
let OperationsShell;
let PaymentsPage;
let PlatformPayablesPanel;
let RunnerPoolsPage;
let RiderAssociationsPanel;
let InternalApplicationsPanel;
let TransportPolicyPanel;
let PoolSettlementAccountPanel;
let RunnerContributionsPanel;
let TripAuctionPanel;
let ParticipantGovernancePanel;
let RecipientSnapshot;
let Login;
let opsApi;
let musterCustody;
let form;
let BiometricDiagnosticsPage;
let DictionaryPage;

before(async () => {
  server = await createServer({
    root,
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false },
  });
  components = await server.ssrLoadModule("/src/components/ops.tsx");
  RunDetail = (await server.ssrLoadModule("/src/components/RunDetail.tsx")).default;
  OperationsShell = (await server.ssrLoadModule("/src/components/OperationsShell.tsx")).default;
  PaymentsPage = (await server.ssrLoadModule("/src/pages/PaymentsPage.tsx")).default;
  PlatformPayablesPanel = (await server.ssrLoadModule("/src/components/PlatformPayablesPanel.tsx")).default;
  RunnerPoolsPage = (await server.ssrLoadModule("/src/pages/RunnerPoolsPage.tsx")).default;
  RiderAssociationsPanel = (await server.ssrLoadModule("/src/components/RiderAssociationsPanel.tsx")).default;
  InternalApplicationsPanel = (await server.ssrLoadModule("/src/components/InternalApplicationsPanel.tsx")).default;
  TransportPolicyPanel = (await server.ssrLoadModule("/src/components/TransportPolicyPanel.tsx")).default;
  PoolSettlementAccountPanel = (await server.ssrLoadModule("/src/components/PoolSettlementAccountPanel.tsx")).default;
  RunnerContributionsPanel = (await server.ssrLoadModule("/src/components/RunnerContributionsPanel.tsx")).default;
  TripAuctionPanel = (await server.ssrLoadModule("/src/components/TripAuctionPanel.tsx")).default;
  ParticipantGovernancePanel = (await server.ssrLoadModule("/src/components/ParticipantGovernancePanel.tsx")).default;
  Login = (await server.ssrLoadModule("/src/pages/Login.tsx")).default;
  opsApi = await server.ssrLoadModule("/src/lib/ops-api.ts");
  musterCustody = await server.ssrLoadModule("/src/lib/muster.ts");
  form = await server.ssrLoadModule("/src/lib/form.ts");
  BiometricDiagnosticsPage = (await server.ssrLoadModule("/src/pages/BiometricDiagnosticsPage.tsx")).default;
  DictionaryPage = (await server.ssrLoadModule("/src/pages/DictionaryPage.tsx")).default;
});

after(async () => {
  await server.close();
});

test("shared headers and empty states render only their essential hierarchy", () => {
  const header = renderToStaticMarkup(createElement(components.PageHeader, {
    title: "Runs",
    actions: createElement("button", null, "Refresh"),
  }));
  const empty = renderToStaticMarkup(createElement(components.EmptyState, { title: "No runs" }));

  assert.match(header, /<h1>Runs<\/h1>/);
  assert.match(header, /<div class="page-actions"><button>Refresh<\/button><\/div>/);
  assert.doesNotMatch(header, /overline|page-header.*<p>/);
  assert.match(empty, /<strong>No runs<\/strong>/);
  assert.doesNotMatch(empty, /<p>/);
});

test("the shell omits taglines and does not invent an environment", () => {
  const html = renderToStaticMarkup(createElement(
    MemoryRouter,
    null,
    createElement(OperationsShell, { user, onSignedOut() {} }),
  ));

  assert.match(html, /Market Runs/);
  assert.match(html, /ada@marketruns\.org/);
  assert.doesNotMatch(html, /Staging|Every action is role-authorized|Durable records · Live operational state/);
});

test("login omits the staff-only tagline and secondary access prose", () => {
  const html = renderToStaticMarkup(createElement(Login, { onAuthenticated() {} }));

  assert.match(html, /Operations sign in/);
  assert.match(html, /Sign in with password/);
  assert.doesNotMatch(html, /Staff access only|login-access/);
});

test("the dedicated dictionary page includes global curation and Reserved Goods", async () => {
  const html = renderToStaticMarkup(createElement(
    MemoryRouter,
    null,
    createElement(Routes, null, createElement(
      Route,
      { element: createElement(Outlet, { context: user }) },
      createElement(Route, { index: true, element: createElement(DictionaryPage) }),
    )),
  ));
  assert.match(html, /Global Shop Item dictionary/);
  assert.match(html, /Reserved Goods/);
  assert.match(html, /new seller entries awaiting review/);
  const [vocabulary, reservedGoods, shopItemOptions] = await Promise.all([
    readFile(new URL("../src/components/VocabularyPanel.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/ReservedGoodsPanel.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/ShopItemOptionField.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(vocabulary, /<SearchField/);
  assert.match(vocabulary, /<Pager/);
  assert.match(vocabulary, /includesQuery\(\[entry\.id, entry\.name, entry\.normalizedName\], query\)/);
  assert.match(reservedGoods, /<ShopItemOptionField/);
  assert.match(shopItemOptions, /usePagedResource<ShopItemDictionaryEntry>/);
  assert.match(shopItemOptions, /search: query\.trim\(\) \|\| undefined/);
  assert.match(reservedGoods, /createReservedGoodsMapping\(\{ reservedGoodsId, dictionaryId \}\)/);
  assert.doesNotMatch(reservedGoods, /Shop Item name or alias/);
});

test("biometric diagnostics requires a manual participant id and explicit consent", () => {
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(BiometricDiagnosticsPage)));
  assert.match(html, /Biometric diagnostics/);
  assert.match(html, /Participant ID/);
  assert.match(html, /type="checkbox"/);
  assert.match(html, /Start one-attempt diagnostic/);
  assert.match(html, /ten minutes/);
  assert.match(html, /seven days/);
  assert.doesNotMatch(html, /eligible-participant|Eligible participant/);
});

test("retired run guidance remains a visible warning", () => {
  const html = renderToStaticMarkup(createElement(RunDetail, {
    detail: null,
    archivedMessage: "Use the durable recovery flow instead.",
  }));

  assert.match(html, /role="alert"/);
  assert.match(html, /Live run detail unavailable/);
  assert.match(html, /Use the durable recovery flow instead\./);
});

test("Payments keeps one page stack around compact tab panels", () => {
  const html = renderToStaticMarkup(createElement(
    MemoryRouter,
    null,
    createElement(Routes, null, createElement(
      Route,
      { element: createElement(Outlet, { context: user }) },
      createElement(Route, { index: true, element: createElement(PaymentsPage) }),
    )),
  ));

  assert.match(html, /class="page-stack"/);
  assert.match(html, /class="payment-panel"/);
  assert.doesNotMatch(html, /Payment workers execute settlement legs/);
  assert.match(html, /Delivery payables/);
});

test("Run detail presents delivery funding, risk, custody, and pending measurement", () => {
  const receivedAt = Date.now() - 73 * 60 * 60 * 1000;
  const html = renderToStaticMarkup(createElement(RunDetail, {
    canManage: true,
    isAdmin: true,
    detail: {
      run: {
        id: "run:muster-1",
        market: "Balogun",
        kind: "muster-point",
        status: "closed",
        floorRateKobo: 100000,
        deliveryPricing: {
          runnerDeliveryBasisKobo: 100000,
          buyerDeliveryChargeKobo: 0,
          platformDeliveryFundingKobo: 100000,
          deliveryMarginKobo: 10000,
          netRunnerPayableKobo: 90000,
        },
        delivery: { kind: "muster-point", name: "Point A", musterPointId: "point:a" },
        musterPoint: {
          pointId: "point:a", marketId: "Balogun", name: "Point A", chargePolicy: "platform",
          location: { latitude: 6.45, longitude: 3.39 }, collectionInstructions: "Desk 2",
        },
        runnerId: "participant:runner",
        runnerKind: "internal",
        runnerPoolId: "pool:internal",
        stops: [],
        handoffs: [],
      },
      recipient: {
        kind: "pool", runnerKind: "internal", runnerId: "participant:runner", poolId: "pool:internal",
        poolSettlementAccount: {
          id: "account:pool", poolId: "pool:internal", bankCode: "001", accountNumber: "0123456789",
          accountName: "Internal Pool", resolvedAt: receivedAt, createdBy: "operator-1", createdAt: receivedAt,
        },
      },
      musterReceipt: {
        runId: "run:muster-1", cartId: "cart:1", pointId: "point:a", challengeId: "challenge:receipt",
        photoCaptureRef: "r2://archive/evidence/runs/muster/receipt.jpg", receivedByOperatorId: "operator-1", receivedAt,
      },
      measurementStatus: "measurement-pending",
      measurements: [],
      riskAlerts: [
        { id: "risk:presence", runId: "run:muster-1", runnerId: "participant:runner", kind: "presence-lost", observedAt: receivedAt },
        { id: "risk:battery", runId: "run:muster-1", runnerId: "participant:runner", kind: "battery-below-50", observedAt: receivedAt },
      ],
    },
  }));

  assert.match(html, /Platform funding/);
  assert.match(html, /Net Runner payable/);
  assert.match(html, /Presence Lost/);
  assert.match(html, /Battery Below 50/);
  assert.match(html, /Collection escalation/);
  assert.match(html, /Measurement pending/);
  assert.match(html, /Record custody exception/);
  assert.match(html, /\*\*\*\*\*\*6789/);
  assert.doesNotMatch(html, /0123456789|Internal Pool|Account name|Bank code|auto-confirm/);
});

test("Run and payable recipient summaries mask adversarial raw account payloads", async () => {
  RecipientSnapshot = (await server.ssrLoadModule("/src/components/RecipientSnapshot.tsx")).default;
  const html = renderToStaticMarkup(createElement(RecipientSnapshot, {
    recipient: {
      kind: "participant", runnerKind: "gig", runnerId: "participant:runner",
      payoutAccount: {
        bankCode: "058", accountNumber: "9876543210", accountName: "Private Recipient", verifiedAt: 1,
      },
    },
  }));
  const [runDetail, payables] = await Promise.all([
    readFile(new URL("../src/components/RunDetail.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/PlatformPayablesPanel.tsx", import.meta.url), "utf8"),
  ]);

  assert.match(html, /\*\*\*\*\*\*3210/);
  assert.doesNotMatch(html, /9876543210|Private Recipient|Bank code|Account name/);
  assert.match(runDetail, /<RecipientSnapshot recipient=\{detail\.recipient\}/);
  assert.match(payables, /<RecipientSnapshot recipient=\{selected\.recipient\}/);
});

test("Platform payable resolution exposes exactly the three evidence fields", async () => {
  const source = await readFile(new URL("../src/components/PayableResolutionDialog.tsx", import.meta.url), "utf8");

  assert.match(source, /<label>External reference<input/);
  assert.match(source, /<label>Evidence reference<input/);
  assert.match(source, /<label>Resolution note<textarea/);
  assert.doesNotMatch(source, /<label>(Amount|Run|Settlement|Recipient|Resolved by)/);
});

test("Collection follow-up distinguishes pending, reminder, escalation, and collection", () => {
  const day = 24 * 60 * 60 * 1000;
  assert.equal(musterCustody.collectionFollowUpState(0, false, 23 * 60 * 60 * 1000), "pending");
  assert.equal(musterCustody.collectionFollowUpState(0, false, day), "reminder");
  assert.equal(musterCustody.collectionFollowUpState(0, false, 3 * day - 1), "reminder");
  assert.equal(musterCustody.collectionFollowUpState(0, false, 3 * day), "escalation");
  assert.equal(musterCustody.collectionFollowUpState(0, true, 3 * day), "collected");
});

test("Revalidation alerts use the 30-day, 7-day, 1-day, and overdue thresholds", () => {
  const day = 24 * 60 * 60 * 1000;
  assert.equal(form.revalidationThreshold(31 * day, 0), null);
  assert.equal(form.revalidationThreshold(30 * day, 0), "30-days");
  assert.equal(form.revalidationThreshold(7 * day, 0), "7-days");
  assert.equal(form.revalidationThreshold(day, 0), "1-day");
  assert.equal(form.revalidationThreshold(0, 1), "overdue");
});

test("Payable queue defaults to actionable unpaid obligations", () => {
  const html = renderToStaticMarkup(createElement(PlatformPayablesPanel, { isAdmin: true }));
  assert.match(html, /Platform Delivery Payables/);
  assert.match(html, /Loading manual delivery payables/);
  assert.match(html, /<option value="unpaid" selected="">Unpaid<\/option>/);
  assert.match(html, /<option value="resolved">Resolved<\/option>/);
});

test("Participant governance never renders pool banking fields", async () => {
  const [page, panel] = await Promise.all([
    readFile(new URL("../src/pages/ParticipantsPage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/ParticipantGovernancePanel.tsx", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(`${page}\n${panel}`, /poolSettlementAccount|accountNumber|accountName|bankCode/);
});

test("Ops API sends global dictionary merge and write-once payable payloads", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (path, init) => {
    calls.push({ path, init });
    return Response.json({ payable: { id: "payable:1", status: "resolved" } });
  };
  try {
    await opsApi.mergeShopItemDictionaryEntries("dictionary:rice", "dictionary:white-rice");
    await opsApi.resolvePlatformDeliveryPayable("payable:1", {
      externalReference: "bank:123",
      evidenceRef: "evidence:123",
      note: "Reviewed external receipt",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(calls[0].path, "/ops/api/admin/shop-item-dictionary/dictionary%3Arice/merge");
  assert.deepEqual(JSON.parse(calls[0].init.body), { targetId: "dictionary:white-rice" });
  assert.equal(calls[1].path, "/ops/api/admin/platform-delivery-payables/payable%3A1/resolution");
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    externalReference: "bank:123",
    evidenceRef: "evidence:123",
    note: "Reviewed external receipt",
  });
  assert.equal(calls[0].init.credentials, "same-origin");
  assert.equal(calls[1].init.credentials, "same-origin");
});


test("dictionary and Store item APIs use stable ids and exact review payloads", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (path, init) => {
    calls.push({ path, init });
    return Response.json({ entry: { id: "dictionary:rice" }, item: { id: "shop-item:rice" } });
  };
  try {
    await opsApi.createShopItemDictionaryEntry("Rice");
    await opsApi.updateShopItemDictionaryEntry("dictionary:rice", { reviewed: true });
    await opsApi.createShopItem("store:one", { dictionaryId: "dictionary:rice", active: true });
    await opsApi.createReservedGoodsMapping({ reservedGoodsId: "reserved:one", dictionaryId: "dictionary:rice" });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls.map(({ path, init }) => ({ path, body: JSON.parse(init.body) })), [
    { path: "/ops/api/admin/shop-item-dictionary", body: { name: "Rice" } },
    { path: "/ops/api/admin/shop-item-dictionary/dictionary%3Arice", body: { reviewed: true } },
    { path: "/ops/api/stores/store%3Aone/items", body: { dictionaryId: "dictionary:rice", active: true } },
    { path: "/ops/api/admin/reserved-goods-mappings", body: { reservedGoodsId: "reserved:one", dictionaryId: "dictionary:rice" } },
  ]);
});

test("Pool creation requires association and audited approval evidence without client-forged approval metadata", async () => {
  const source = await readFile(new URL("../src/pages/RunnerPoolsPage.tsx", import.meta.url), "utf8");

  assert.match(source, /Rider Association<select/);
  assert.match(source, /Approval evidence reference<input/);
  assert.match(source, /Approval note<textarea/);
  assert.match(source, /approvalEvidenceRef\.trim\(\)/);
  assert.match(source, /approvalNote\.trim\(\)/);
  assert.match(source, /riderAssociationId,/);
  assert.match(source, /useState\(pool\?\.riderAssociationId \?\? ""\)/);
  assert.doesNotMatch(source, /createRunnerPool\(\{[^}]*approved(By|At)/);
});

test("Runner governance API writes use the implemented paths and exact bodies", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (path, init) => {
    calls.push({ path, init });
    return Response.json({
      association: { id: "association:1" },
      application: { id: "application:1" },
      policy: { marketId: "Balogun", transportMode: "motorcycle", requiresMobilityVerification: true },
      resolution: { bankCode: "044", accountNumber: "******6789", accountName: "Resolved Pool" },
      account: { id: "account:1", accountNumber: "******6789" },
    });
  };
  try {
    await opsApi.createRunnerPool({
      marketId: "Balogun", name: "Island Internal Runners", active: true, riderAssociationId: "association:1",
      approvalEvidenceRef: "evidence:pool-approval", approvalNote: "Contract and launch supply reviewed",
    });
    await opsApi.addRunner("pool:1", "participant:runner");
    await opsApi.createRiderAssociation({
      legalName: "Lagos Riders", contractRef: "contract:1", contactName: "Coordinator",
      contactPhone: "+2348000000000", contactEmail: "riders@example.test", status: "contracted",
    });
    await opsApi.updateRiderAssociation("association:1", { status: "suspended" });
    await opsApi.endRiderAssociation("association:1");
    await opsApi.reviewInternalRunnerApplication("application:1", { status: "approved", reviewNote: "Evidence checked" });
    await opsApi.reviewCapabilityAdmission("participant:1", "runner", { admission: "admitted", marketId: "Balogun", reason: "Prerequisites checked" });
    await opsApi.updateTransportVerificationPolicy("Balogun", "motorcycle", true);
    await opsApi.resolvePoolSettlementAccount("pool:1", { bankCode: "044", accountNumber: "0123456789" });
    await opsApi.savePoolSettlementAccount("pool:1", { bankCode: "044", accountNumber: "0123456789" });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(calls.map(({ path, init }) => ({ path, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : null })), [
    { path: "/ops/api/runner-pools", method: "POST", body: { marketId: "Balogun", name: "Island Internal Runners", active: true, riderAssociationId: "association:1", approvalEvidenceRef: "evidence:pool-approval", approvalNote: "Contract and launch supply reviewed" } },
    { path: "/ops/api/runner-pools/pool%3A1/members/participant%3Arunner", method: "PUT", body: {} },
    { path: "/ops/api/rider-associations", method: "POST", body: { legalName: "Lagos Riders", contractRef: "contract:1", contactName: "Coordinator", contactPhone: "+2348000000000", contactEmail: "riders@example.test", status: "contracted" } },
    { path: "/ops/api/rider-associations/association%3A1", method: "PATCH", body: { status: "suspended" } },
    { path: "/ops/api/rider-associations/association%3A1", method: "DELETE", body: null },
    { path: "/ops/api/internal-runner-applications/application%3A1/review", method: "POST", body: { status: "approved", reviewNote: "Evidence checked" } },
    { path: "/ops/api/participant-capabilities/participant%3A1/capabilities/runner/admission", method: "POST", body: { admission: "admitted", marketId: "Balogun", reason: "Prerequisites checked" } },
    { path: "/ops/api/transport-verification-policies/Balogun/motorcycle", method: "PUT", body: { requiresMobilityVerification: true } },
    { path: "/ops/api/runner-pools/pool%3A1/settlement-account/resolve", method: "POST", body: { bankCode: "044", accountNumber: "0123456789" } },
    { path: "/ops/api/runner-pools/pool%3A1/settlement-account", method: "PUT", body: { bankCode: "044", accountNumber: "0123456789" } },
  ]);
  assert.ok(calls.every(({ init }) => init.credentials === "same-origin"));
});

test("Add runner preserves the canonical one-active-pool conflict for the dialog", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (path, init) => {
    calls.push({ path, init });
    return Response.json({ error: "runner-active-pool-conflict", message: "Runner already has an active Internal Runner Pool in this Market" }, { status: 409 });
  };
  try {
    await assert.rejects(
      opsApi.addRunner("pool:new", "participant:already-active"),
      (error) => error instanceof opsApi.OpsApiError && error.status === 409 && error.message === "Runner already has an active Internal Runner Pool in this Market",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/ops/api/runner-pools/pool%3Anew/members/participant%3Aalready-active");
  assert.equal(calls[0].init.method, "PUT");
});

test("Store and Shop Item deletion controls tell the truth about catalog deactivation and retained history", async () => {
  const source = await readFile(new URL("../src/pages/StoresPage.tsx", import.meta.url), "utf8");

  assert.match(source, /aria-label="Deactivate store"/);
  assert.match(source, /title=\{`Deactivate \$\{selected\.name\}\?`\}/);
  assert.match(source, /confirmLabel="Deactivate store"/);
  assert.match(source, /aria-label=\{`Deactivate \$\{item\.name\}`\}/);
  assert.match(source, /confirmLabel="Deactivate item"/);
  assert.match(source, /Store and Run history remain|Store history remains|Historical run and settlement records are retained/);
  assert.match(source, /<StoreRevisionPanel/);
  assert.doesNotMatch(source, /Delete store|Delete item|was deleted|This deletes the manageable store/);
});

test("new governance surfaces keep viewer, operator, and admin controls distinct", async () => {
  const renderPools = (role) => renderToStaticMarkup(createElement(
    MemoryRouter,
    null,
    createElement(Routes, null, createElement(
      Route,
      { element: createElement(Outlet, { context: { ...user, role } }) },
      createElement(Route, { index: true, element: createElement(RunnerPoolsPage) }),
    )),
  ));
  const viewerPools = renderPools("viewer");
  const adminPools = renderPools("admin");
  assert.doesNotMatch(viewerPools, /Create pool/);
  assert.match(adminPools, /Create pool/);
  assert.match(viewerPools, /Rider Associations/);
  assert.match(viewerPools, /Internal Applications/);

  const viewerAssociations = renderToStaticMarkup(createElement(RiderAssociationsPanel, { canManage: false }));
  const operatorAssociations = renderToStaticMarkup(createElement(RiderAssociationsPanel, { canManage: true }));
  assert.doesNotMatch(viewerAssociations, /Create association/);
  assert.match(operatorAssociations, /Create association/);

  const [participant, applications, transport, account] = await Promise.all([
    readFile(new URL("../src/components/ParticipantGovernancePanel.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/InternalApplicationsPanel.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/TransportPolicyPanel.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/PoolSettlementAccountPanel.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(participant, /canManage && \(capability\.admission === "pending"/);
  assert.match(applications, /canManage && selected\.status === "pending"/);
  assert.match(transport, /canManage && <button/);
  assert.match(account, /isAdmin && <button/);
  assert.doesNotMatch(account, /canManage/);
});

test("new oversight reads render loading and empty states without fake records", () => {
  const market = { id: "Balogun", name: "Balogun", opensAt: "08:00", closesAt: "18:00", active: true, config: null };
  const run = { id: "run:1", market: "Balogun", status: "unassigned", floorRateKobo: 100000, delivery: { kind: "plus-code", plusCode: "6FR5+8X" }, stops: [], handoffs: [] };
  const pool = { id: "pool:1", marketId: "Balogun", name: "Internal Pool", active: true, members: [] };
  const applications = renderToStaticMarkup(createElement(InternalApplicationsPanel, { markets: [market], canManage: false }));
  const transport = renderToStaticMarkup(createElement(TransportPolicyPanel, { market, canManage: false }));
  const account = renderToStaticMarkup(createElement(PoolSettlementAccountPanel, { poolId: pool.id, isAdmin: false }));
  const contributions = renderToStaticMarkup(createElement(RunnerContributionsPanel, { pool }));
  const auction = renderToStaticMarkup(createElement(TripAuctionPanel, { run }));
  const participant = renderToStaticMarkup(createElement(ParticipantGovernancePanel, { participantId: "participant:1", markets: ["Balogun"], canManage: false, isAdmin: false }));

  assert.match(applications, /Loading Internal Runner Applications/);
  assert.match(applications, /<option value="pending" selected="">Pending/);
  assert.match(transport, /Loading transport policy/);
  assert.match(account, /Reading Pool Settlement Account/);
  assert.doesNotMatch(account, /Resolve account/);
  assert.match(contributions, /No Runner Contributions without a pool member/);
  assert.doesNotMatch(contributions, /<button|Refresh/);
  assert.match(auction, /Loading Trip Auction oversight/);
  assert.match(participant, /Loading capability history/);
  assert.doesNotMatch(participant, /Review admission|Suspend|Restore/);
});

test("auction and contribution views expose only read-only operational fields", async () => {
  const [auction, contributions, account] = await Promise.all([
    readFile(new URL("../src/components/TripAuctionPanel.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/RunnerContributionsPanel.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/PoolSettlementAccountPanel.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(auction, /\/ops\/api\/runs\/\$\{encodeURIComponent\(run\.id\)\}\/auction/);
  assert.match(auction, /\/offers\/\$\{encodeURIComponent\(selected\.id\)\}/);
  assert.match(auction, /\/runners\/\$\{encodeURIComponent\(selected\.runnerId\)\}\/operational-status/);
  assert.match(auction, /completedRunCount/);
  assert.match(auction, /currentWorkload/);
  assert.doesNotMatch(auction, /battery|location|accountNumber|accountName|bankCode|payoutAccount/);
  assert.match(contributions, /addQuery\("\/ops\/api\/runner-contributions", \{ runnerId, poolId: pool\.id \}\)/);
  assert.doesNotMatch(contributions, /<input|ops-api|accountNumber|accountName|bankCode/);
  assert.match(account, /pending\.resolution\.accountNumber/);
  assert.doesNotMatch(account, /pending\.input\.accountNumber/);
});

test("new resources have explicit read errors and API failures remain actionable", async () => {
  const files = [
    "RiderAssociationsPanel.tsx", "InternalApplicationsPanel.tsx", "TransportPolicyPanel.tsx",
    "PoolSettlementAccountPanel.tsx", "RunnerContributionsPanel.tsx", "TripAuctionPanel.tsx",
  ];
  for (const file of files) {
    const source = await readFile(new URL(`../src/components/${file}`, import.meta.url), "utf8");
    assert.match(source, /<ErrorState/, file);
  }

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ message: "Internal Runner Application review is write-once" }, { status: 409 });
  try {
    await assert.rejects(
      opsApi.reviewInternalRunnerApplication("application:1", { status: "rejected" }),
      (error) => error instanceof opsApi.OpsApiError && error.status === 409 && error.message === "Internal Runner Application review is write-once",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  const html = renderToStaticMarkup(createElement(components.ErrorState, {
    title: "Internal Runner Applications unavailable",
    error: "Internal Runner Application review is write-once",
    onRetry() {},
  }));
  assert.match(html, /role="alert"/);
  assert.match(html, /write-once/);
  assert.match(html, /Try again/);
});
