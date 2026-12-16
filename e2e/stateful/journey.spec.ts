import { expect, test, type Page } from "@playwright/test";
import { createLogisticsDatabase } from "../../apps/edge/src/logistics/db";
import { runPostgresScheduledLogisticsAutomation } from "../../apps/edge/src/logistics/automation";
import { PostgresCheckoutRepository } from "../../apps/edge/src/logistics/checkout-repository";
import { PostgresLogisticsRepository } from "../../apps/edge/src/logistics/repository";
import { LogisticsService } from "../../apps/edge/src/logistics/service";
import {
  confirmParticipantCustody,
  connect,
  installMobileActor,
  loadState,
  request,
  runMaestro,
  saveState,
  type ScenarioState,
} from "./support/scenario";

const destination = (state: ScenarioState) => ({ mode: "collection", collectionPointId: state.points.consolidation });

async function withDatabase<T>(state: ScenarioState, callback: (sql: ReturnType<typeof connect>) => Promise<T>): Promise<T> {
  const sql = connect(state.databaseUrl);
  try { return await callback(sql); } finally { await sql.end(); }
}

async function verifyPackaging(state: ScenarioState, index: 0 | 1): Promise<void> {
  const response = await request<{
    packaging: { snapshot: { bagCategoryId: string; bagCount: number }; submissionMethod: string };
  }>(`/fulfillment/products/${encodeURIComponent(state.products[index])}/packaging`, { actor: state.sellers[index] });
  expect(response.packaging.snapshot.bagCategoryId).toBe(state.bagCategoryId);
  expect(response.packaging.snapshot.bagCount).toBe(2);
  expect(response.packaging.submissionMethod).toBe(index === 0 ? "runner-pickup" : "seller-self-submit");
  const cart = await request<{ cart: { products: Array<{ packaging?: { bagCount: number }; fulfillment?: string }> } }>(
    `/markets/${encodeURIComponent(state.markets[index])}/cart`, { actor: state.buyer },
  );
  expect(cart.cart.products[0]?.packaging?.bagCount).toBe(2);
  expect(cart.cart.products[0]?.fulfillment).toBe(index === 0 ? "runner-pickup" : "seller-self-submit");
  await withDatabase(state, async (sql) => {
    const rows = await sql`SELECT active_product_id FROM seller_listings WHERE id = ${state.listings[index]}`;
    expect(rows[0]?.active_product_id).toBe(state.products[index]);
    const paid = await sql`SELECT cart_id FROM fulfillment_carts WHERE cart_id = ${state.carts[index]}`;
    expect(paid).toHaveLength(0);
  });
}

async function reserveQuoteAndHold(state: ScenarioState, index: 0 | 1): Promise<void> {
  const quote = await request<NonNullable<ScenarioState["quotes"]>[number]>("/fulfillment/quote", {
    actor: state.buyer,
    body: {
      cartId: state.carts[index],
      destination: destination(state),
      ...(index === 1 ? { deliveryGroupId: state.deliveryGroupId } : {}),
    },
  });
  state.quotes = [...(state.quotes ?? []), quote];
  state.deliveryGroupId = quote.deliveryGroupId;
  const paymentRef = `${state.prefix}-payment-${index}`;
  state.paymentRefs = index === 0 ? [paymentRef, ""] : [state.paymentRefs![0], paymentRef];
  await withDatabase(state, async (sql) => {
    await sql`
      INSERT INTO payment_holds (id,tx_ref,provider_tx_id,cart_id,run_id,buyer_id,amount_kobo,payment_method,status,created_at,updated_at)
      VALUES (${`hold:${paymentRef}`},${paymentRef},${`synthetic-provider:${paymentRef}`},${state.carts[index]},null,${state.buyer.participant.id},${quote.totalKobo},'card','held',now(),now())
    `;
    const stored = await sql`SELECT snapshot FROM fulfillment_checkout_quotes WHERE quote_id = ${quote.quoteId}`;
    expect(stored).toHaveLength(1);
    const snapshot = typeof stored[0]!.snapshot === "string" ? JSON.parse(stored[0]!.snapshot) : stored[0]!.snapshot;
    expect(snapshot.sortationPoint.id).toBe(index === 0 ? state.points.sortationA : state.points.sortationB);
    expect(snapshot.cartPath.pointIds).toEqual([state.markets[index], index === 0 ? state.points.sortationA : state.points.sortationB, state.points.consolidation]);
  });
  saveState(state);
}

async function driveCheckout(state: ScenarioState, index: 0 | 1): Promise<void> {
  const quote = state.quotes![index];
  const market = state.markets[index];
  const cartId = state.carts[index];
  const paymentRef = state.paymentRefs![index];
  installMobileActor(state.buyer, state.deviceId, market, {
    "market-runs:cart-state": JSON.stringify({ [market]: { cartId } }),
    "market-runs:checkout-payment-state": JSON.stringify({
      [market]: {
        [cartId]: {
          cartId,
          attempts: [{ txRef: paymentRef, amountKobo: quote.totalKobo, holdAmountKobo: quote.totalKobo, stage: "held" }],
          updatedAt: Date.now(),
        },
      },
    }),
    [`market-runs:fulfillment-checkout:${cartId}`]: JSON.stringify({ destination: destination(state), quote }),
  });
  runMaestro("stateful-buyer-checkout", state.deviceId, "marketruns://buyer/checkout");
  await withDatabase(state, async (sql) => {
    const holds = await sql`SELECT run_id,amount_kobo::int,status FROM payment_holds WHERE tx_ref = ${paymentRef}`;
    expect(holds[0]).toMatchObject({ run_id: `fulfillment-cart:${cartId}`, amount_kobo: quote.totalKobo, status: "held" });
    const carts = await sql`SELECT delivery_group_id,payment_status FROM fulfillment_carts WHERE cart_id = ${cartId}`;
    expect(carts[0]).toMatchObject({ delivery_group_id: quote.deliveryGroupId, payment_status: "paid" });
    const checkoutHolds = await sql`SELECT amount_kobo::int,status FROM fulfillment_checkout_holds WHERE cart_id = ${cartId} AND payment_ref = ${paymentRef}`;
    expect(checkoutHolds[0]).toMatchObject({ amount_kobo: quote.totalKobo, status: "verified" });
    const quotes = await sql`SELECT status,total_kobo::int FROM fulfillment_checkout_quotes WHERE quote_id = ${quote.quoteId}`;
    expect(quotes[0]).toMatchObject({ status: "finalized", total_kobo: quote.totalKobo });
    const outbox = await sql`SELECT id FROM fulfillment_outbox WHERE event_type = 'fulfillment.checkout.committed' AND aggregate_id = ${cartId}`;
    expect(outbox).toHaveLength(1);
  });
}

async function openMuster(page: Page, state: ScenarioState, pointId: string): Promise<void> {
  await page.context().addCookies([{
    name: state.operator.cookieName,
    value: state.operator.cookieValue,
    url: "http://localhost:8796",
  }]);
  await page.addInitScript(({ organizationId, pointId }) => {
    window.localStorage.setItem("muster.organization", organizationId);
    window.localStorage.setItem("muster.point", pointId);
  }, { organizationId: state.operator.organizationId, pointId });
  await page.goto("/custody");
  test.info().annotations.push({ type: "LOCAL AUTH WORKAROUND", description: "A synthetic Participant Bearer doubles as the Muster proxy credential because global Participant auth currently rejects the configured BFF shared secret before operatorProxyAuth." });
  await expect(page.getByRole("navigation", { name: "Operator navigation" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Evidence at every exchange." })).toBeVisible();
}

async function confirmSortationReceipt(page: Page, state: ScenarioState, index: 0 | 1): Promise<void> {
  const pointId = index === 0 ? state.points.sortationA : state.points.sortationB;
  await openMuster(page, state, pointId);
  await page.getByLabel("Cart IDs").fill(state.carts[index]);
  await page.getByRole("button", { name: "Issue custody challenge" }).click();
  await expect(page.getByText("One-time short code", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Verify proof" }).click();
  await expect(page.getByText("Proof valid; custody is not confirmed")).toBeVisible();
  await withDatabase(state, async (sql) => {
    const events = await sql`
      SELECT event.id FROM custody_events event
      JOIN custody_event_subjects subject ON subject.event_id = event.id
      WHERE subject.subject_type = 'cart' AND subject.subject_id = ${state.carts[index]} AND event.action = 'sortation-receipt'
    `;
    expect(events).toHaveLength(0);
  });
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  await page.getByLabel("Fresh handoff photo").setInputFiles({ name: `stateful-receipt-${index}.png`, mimeType: "image/png", buffer: pixel });
  await expect(page.getByText("Private evidence upload complete")).toBeVisible({ timeout: 20_000 });
  await withDatabase(state, async (sql) => {
    const events = await sql`
      SELECT event.id FROM custody_events event
      JOIN custody_event_subjects subject ON subject.event_id = event.id
      WHERE subject.subject_type = 'cart' AND subject.subject_id = ${state.carts[index]} AND event.action = 'sortation-receipt'
    `;
    expect(events).toHaveLength(0);
  });
  await page.getByRole("button", { name: "Confirm custody with photo" }).click();
  await expect(page.getByText("Edge confirmation accepted")).toBeVisible({ timeout: 20_000 });
  await withDatabase(state, async (sql) => {
    const rows = await sql`
      SELECT event.id,event.confirmation_state,event.actor_id,event.photo_refs,challenge.subjects
      FROM custody_events event
      JOIN custody_event_subjects subject ON subject.event_id = event.id
      JOIN custody_challenges challenge ON challenge.id = event.challenge_id
      WHERE subject.subject_type = 'cart' AND subject.subject_id = ${state.carts[index]}
        AND event.action = 'sortation-receipt'
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ confirmation_state: "confirmed", actor_id: state.operator.participantId });
    expect(rows[0]!.photo_refs[0]).toMatch(/^r2:\/\//);
    expect(rows[0]!.subjects.pointId).toBe(pointId);
    const confirmedOutbox = await sql`SELECT id FROM fulfillment_outbox WHERE event_type = 'logistics.custody.confirmed' AND aggregate_id = ${rows[0]!.id}`;
    expect(confirmedOutbox).toHaveLength(1);
    const pendingOutbox = await sql`SELECT id FROM fulfillment_outbox WHERE event_type = 'logistics.custody.pending' AND aggregate_id = ${rows[0]!.id}`;
    expect(pendingOutbox).toHaveLength(0);
    const quotes = await sql`SELECT quote_id,total_kobo::int,snapshot FROM fulfillment_checkout_quotes WHERE cart_id = ${state.carts[index]}`;
    expect(quotes[0]!.total_kobo).toBe(state.quotes![index].totalKobo);
    const holds = await sql`SELECT amount_kobo::int,status FROM payment_holds WHERE tx_ref = ${state.paymentRefs![index]}`;
    expect(holds[0]).toMatchObject({ amount_kobo: state.quotes![index].totalKobo, status: "held" });
  });
}

test.describe.serial("seeded multi-role stateful replacement journey", () => {
  test("Seller A packaging UI updates ProductDO and the unpaid Cart", async () => {
    const state = loadState();
    installMobileActor(state.sellers[0], state.deviceId, state.markets[0]);
    runMaestro("stateful-seller-packaging-a", state.deviceId, `marketruns://seller/packaging?productId=${encodeURIComponent(state.products[0])}`, { BAG_CATEGORY_LABEL: state.bagCategoryLabel });
    await verifyPackaging(state, 0);
  });

  test("Seller B packaging UI updates ProductDO and the unpaid Cart", async () => {
    const state = loadState();
    installMobileActor(state.sellers[1], state.deviceId, state.markets[1]);
    runMaestro("stateful-seller-packaging-b", state.deviceId, `marketruns://seller/packaging?productId=${encodeURIComponent(state.products[1])}`, { BAG_CATEGORY_LABEL: state.bagCategoryLabel });
    await verifyPackaging(state, 1);
  });

  test("Buyer Cart A checkout UI binds the exact synthetic hold and commits one outbox event", async () => {
    const state = loadState();
    await reserveQuoteAndHold(state, 0);
    await driveCheckout(state, 0);
  });

  test("Buyer Cart B checkout UI joins the same group with its own hold and local Sortation Point", async () => {
    const state = loadState();
    await reserveQuoteAndHold(state, 1);
    await driveCheckout(state, 1);
    await request("/fulfillment/checkout", {
      actor: state.buyer,
      body: { cartId: state.carts[1], quoteId: state.quotes![1].quoteId, paymentRefs: [state.paymentRefs![1]] },
    });
    await withDatabase(state, async (sql) => {
      const carts = await sql`SELECT cart_id,market_id,payment_status FROM fulfillment_carts WHERE delivery_group_id = ${state.deliveryGroupId} ORDER BY cart_id`;
      expect(carts).toHaveLength(2);
      expect(carts.map((row) => row.market_id).sort()).toEqual([...state.markets].sort());
      expect(carts.every((row) => row.payment_status === "paid")).toBe(true);
      const outbox = await sql`SELECT dedupe_key FROM fulfillment_outbox WHERE event_type = 'fulfillment.checkout.committed' AND aggregate_id = ANY(${state.carts})`;
      expect(outbox).toHaveLength(2);
      expect(new Set(outbox.map((row) => row.dedupe_key)).size).toBe(2);
      const trips = await sql`SELECT id,leg FROM fulfillment_trips WHERE id LIKE ${`trip:%${state.prefix}%`} ORDER BY id`;
      expect(trips.some((trip) => trip.leg === "first-mile" && trip.id.includes(state.carts[0]))).toBe(true);
      expect(trips.some((trip) => trip.leg === "first-mile" && trip.id.includes(state.carts[1]))).toBe(false);
    });
  });

});

test.describe.serial("downstream custody journey with explicitly seeded paid state", () => {
  test("Repository-only paid fixture preserves checkout evidence and identifies the UI blocker", async () => {
    const state = loadState();
    test.info().annotations.push({
      type: "CHECKOUT UI BLOCKER",
      description: "If mobile checkout failed, downstream fixtures commit the same reserved quote through PostgresCheckoutRepository. Downstream passes do not prove the checkout UI or HttpCheckoutPayments adapter.",
    });
    const resources = createLogisticsDatabase({ DATABASE_URL: state.databaseUrl });
    try {
      const repository = new PostgresCheckoutRepository(resources.db);
      for (const index of [0, 1] as const) {
        const packagingPath = `/fulfillment/products/${encodeURIComponent(state.products[index])}/packaging`;
        const packaging = await request<{ packaging: unknown }>(packagingPath, { actor: state.sellers[index] });
        if (!packaging.packaging) {
          test.info().annotations.push({ type: "SELLER UI BLOCKER", description: `Product ${state.products[index]} packaging is supplied through the authenticated Seller API for downstream fixture setup.` });
          await request(packagingPath, {
            method: "PUT",
            actor: state.sellers[index],
            body: {
              bagCategoryId: state.bagCategoryId,
              bagCount: 2,
              submissionMethod: index === 0 ? "runner-pickup" : "seller-self-submit",
            },
          });
        }
        if (!state.quotes?.[index]) await reserveQuoteAndHold(state, index);
        const quote = await repository.quoteByCart(state.carts[index]);
        if (!quote) throw new Error(`Missing reserved quote for downstream Cart ${state.carts[index]}`);
        if (quote.status === "quoted") {
          await repository.commit({
            quote,
            paymentRefs: [state.paymentRefs![index]],
            holds: [{ paymentRef: state.paymentRefs![index], amountKobo: quote.totalKobo }],
            now: Date.now(),
          });
        }
        const bind = await fetch(`http://127.0.0.1:8790/payments/holds/${encodeURIComponent(state.paymentRefs![index])}/bind`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-payments-internal": "market-runs-dev-payments-internal" },
          body: JSON.stringify({
            runId: `fulfillment-cart:${state.carts[index]}`,
            fulfillmentCartId: state.carts[index],
            deliveryGroupId: quote.deliveryGroupId,
            planId: quote.planId,
          }),
        });
        if (!bind.ok) throw new Error(`Synthetic downstream hold binding failed with ${bind.status}: ${await bind.text()}`);
      }
    } finally {
      await resources.client.end();
    }
    await withDatabase(state, async (sql) => {
      const carts = await sql`SELECT cart_id,payment_status FROM fulfillment_carts WHERE delivery_group_id = ${state.deliveryGroupId}`;
      expect(carts).toHaveLength(2);
      expect(carts.every((cart) => cart.payment_status === "paid")).toBe(true);
      const holds = await sql`SELECT tx_ref,run_id FROM payment_holds WHERE tx_ref = ANY(${state.paymentRefs!})`;
      expect(holds).toHaveLength(2);
      for (const [index, paymentRef] of state.paymentRefs!.entries()) {
        expect(holds.find((hold) => hold.tx_ref === paymentRef)?.run_id).toBe(`fulfillment-cart:${state.carts[index]}`);
      }
      const outbox = await sql`SELECT aggregate_id FROM fulfillment_outbox WHERE event_type = 'fulfillment.checkout.committed' AND aggregate_id = ANY(${state.carts})`;
      expect(outbox).toHaveLength(2);
    });
    saveState(state);
  });

  test("Runner First-Mile acceptance UI creates exactly one assignment", async () => {
    const state = loadState();
    const resources = createLogisticsDatabase({ DATABASE_URL: state.databaseUrl });
    try {
      await runPostgresScheduledLogisticsAutomation({
        db: resources.db,
        now: Date.now(),
        osrmBaseUrl: "http://127.0.0.1:5050",
      });
    } finally {
      await resources.client.end();
    }
    installMobileActor(state.runners.first, state.deviceId, state.markets[0]);
    runMaestro("stateful-runner-accept-first", state.deviceId, "marketruns://runner/trips");
    await withDatabase(state, async (sql) => {
      const trips = await sql`SELECT id,status FROM fulfillment_trips WHERE leg = 'first-mile' AND id LIKE ${`%${state.prefix}%`}`;
      expect(trips).toHaveLength(1);
      expect(trips[0]!.status).toBe("assigned");
      const assignments = await sql`SELECT runner_id,trip_id FROM dispatch_assignments WHERE trip_id = ${trips[0]!.id}`;
      expect(assignments).toHaveLength(1);
      expect(assignments[0]).toMatchObject({ runner_id: state.runners.first.participant.id, trip_id: trips[0]!.id });
    });
  });

  test("Runner First-Mile pickup UI and Seller self-submission create append-only custody", async () => {
    const state = loadState();
    const firstTrip = await withDatabase(state, async (sql) => {
      const rows = await sql`SELECT id FROM fulfillment_trips WHERE leg = 'first-mile' AND id LIKE ${`%${state.prefix}%`}`;
      return rows[0]!.id as string;
    });
    installMobileActor(state.runners.first, state.deviceId, state.markets[0]);
    runMaestro("stateful-runner-pickup-first", state.deviceId, "marketruns://runner/trips");
    const pickup = await withDatabase(state, async (sql) => {
      const rows = await sql`SELECT id,confirmation_state FROM custody_events WHERE trip_id = ${firstTrip} AND action = 'pickup' AND actor_id = ${state.runners.first.participant.id}`;
      expect(rows).toHaveLength(1);
      expect(rows[0]!.confirmation_state).toBe("confirmed");
      return { eventId: rows[0]!.id as string, state: rows[0]!.confirmation_state as string };
    });
    const submission = await confirmParticipantCustody(state.sellers[1], {
      action: "pickup", cartIds: [state.carts[1]], suffix: `${state.prefix}-seller-self-submit`,
    });
    expect(submission.state).toBe("confirmed");
    await withDatabase(state, async (sql) => {
      const events = await sql`SELECT id,trip_id,actor_id,action,confirmation_state FROM custody_events WHERE id = ANY(${[String(pickup.eventId), String(submission.eventId)]}) ORDER BY action`;
      expect(events).toHaveLength(2);
      expect(events.every((event) => event.confirmation_state === "confirmed")).toBe(true);
      expect(events.find((event) => event.id === String(pickup.eventId))).toMatchObject({ trip_id: firstTrip, actor_id: state.runners.first.participant.id, action: "pickup" });
      expect(events.find((event) => event.id === String(submission.eventId))).toMatchObject({ actor_id: state.sellers[1].participant.id, action: "pickup" });
      const subjects = await sql`SELECT event_id,subject_id FROM custody_event_subjects WHERE event_id = ANY(${[String(pickup.eventId), String(submission.eventId)]}) ORDER BY event_id`;
      expect(subjects).toHaveLength(2);
      const outbox = await sql`SELECT aggregate_id FROM fulfillment_outbox WHERE event_type = 'logistics.custody.confirmed' AND aggregate_id = ANY(${[String(pickup.eventId), String(submission.eventId)]})`;
      expect(outbox).toHaveLength(2);
      const quotes = await sql`SELECT cart_id,total_kobo::int FROM fulfillment_checkout_quotes WHERE cart_id = ANY(${state.carts}) ORDER BY cart_id`;
      for (const quote of quotes) expect(quote.total_kobo).toBe(state.quotes!.find((item) => item.cartId === quote.cart_id)!.totalKobo);
    });
  });

  test("Domain-only custody fixture preserves evidence while HTTP participant routes are blocked", async () => {
    const state = loadState();
    test.info().annotations.push({
      type: "ROUTING PRODUCT FAILURE",
      description: "The checkout router rejects Runner/Seller participant routes with a buyer-role error. This fixture uses LogisticsService directly so Muster UI coverage remains independent.",
    });
    const resources = createLogisticsDatabase({ DATABASE_URL: state.databaseUrl });
    try {
      const repository = new PostgresLogisticsRepository(resources.db);
      const service = new LogisticsService({ repository, custodySecret: "market-runs-dev-custody-secret-32chars" });
      const tripRows = await resources.client`SELECT id FROM fulfillment_trips WHERE leg = 'first-mile' AND id LIKE ${`%${state.prefix}%`}`;
      const tripId = String(tripRows[0]!.id);
      const assignments = await resources.client`SELECT id FROM dispatch_assignments WHERE trip_id = ${tripId}`;
      if (assignments.length === 0) {
        const offers = await resources.client`SELECT id FROM dispatch_offers WHERE trip_id = ${tripId} AND runner_id = ${state.runners.first.participant.id} AND status = 'open' AND expires_at > now()`;
        if (offers.length === 0) {
          await runPostgresScheduledLogisticsAutomation({ db: resources.db, now: Date.now(), osrmBaseUrl: "http://127.0.0.1:5050" });
        }
        const current = await resources.client`SELECT id,offered_at FROM dispatch_offers WHERE trip_id = ${tripId} AND runner_id = ${state.runners.first.participant.id} AND status = 'open' ORDER BY offered_at DESC LIMIT 1`;
        if (current.length === 0) throw new Error("No First-Mile offer exists for the domain-only assignment fixture");
        const acceptedAt = new Date(String(current[0]!.offered_at)).getTime() + 1000;
        await repository.acceptRunnerOffer({ kind: "runner", id: state.runners.first.participant.id }, String(current[0]!.id), acceptedAt);
      }
      const fixtures = [
        { actor: state.runners.first, cartId: state.carts[0], tripId, key: `${state.prefix}-domain-first-pickup` },
        { actor: state.sellers[1], cartId: state.carts[1], tripId: undefined, key: `${state.prefix}-domain-self-submit` },
      ];
      for (const fixture of fixtures) {
        const existing = await resources.client`SELECT id FROM custody_events WHERE id = ${`custody-event:${fixture.key}`}`;
        if (existing.length) continue;
        const actor = { id: fixture.actor.participant.id, role: fixture.actor.participant.role };
        const challenge = await service.issueParticipantCustodyChallenge(actor, {
          action: "pickup",
          subjects: { cartIds: [fixture.cartId] },
          ...(fixture.tripId ? { tripId: fixture.tripId } : {}),
        });
        const confirmed = await service.confirmParticipantCustody(actor, {
          proof: { kind: "short-code", challengeId: challenge.challengeId, code: challenge.code },
          photos: [{ ref: `r2://archive/${fixture.key}.jpg`, capturedAt: Date.now() }],
          connectivity: "online",
          idempotencyKey: fixture.key,
        });
        expect(confirmed.state).toBe("confirmed");
      }
      const events = await resources.client`SELECT id,confirmation_state FROM custody_events WHERE id = ANY(${fixtures.map((fixture) => `custody-event:${fixture.key}`)})`;
      expect(events).toHaveLength(2);
      expect(events.every((event) => event.confirmation_state === "confirmed")).toBe(true);
    } finally {
      await resources.client.end();
    }
  });

  test("Muster Sortation A receipt UI confirms custody and preserves money", async ({ page }) => {
    const state = loadState();
    await confirmSortationReceipt(page, state, 0);
  });

  test("Muster Sortation B receipt UI confirms custody and preserves money", async ({ page }) => {
    const state = loadState();
    await confirmSortationReceipt(page, state, 1);
  });

  test("Muster Second-Mile load sealing UI preserves money and creates no automatic Dispatch", async ({ page }) => {
    const state = loadState();
    const load = await withDatabase(state, async (sql) => {
      const rows = await sql`
        SELECT load.id,load.pallet_id FROM second_mile_loads load
        JOIN second_mile_load_carts member ON member.load_id = load.id
        WHERE member.cart_id = ${state.carts[0]} AND load.sortation_point_id = ${state.points.sortationA} AND load.status = 'building'
      `;
      expect(rows).toHaveLength(1);
      return rows[0]! as { id: string; pallet_id: string };
    });
    await openMuster(page, state, state.points.sortationA);
    await page.goto("/loads");
    await expect(page.getByRole("heading", { name: "Whole Carts, measured and sealed." })).toBeVisible();
    await page.getByLabel("Second-Mile load").selectOption(load.id);
    await page.getByLabel("Actual weight (kg)").fill("12.5");
    await page.getByLabel("Actual volume (cm³)").fill("2400");
    const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    await page.getByLabel("Fresh seal evidence photo").setInputFiles({ name: "stateful-second-mile-seal.png", mimeType: "image/png", buffer: pixel });
    await expect(page.getByText("Fresh evidence ready")).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "Seal Second-Mile load" }).click();
    await expect(page.getByText(`Load ${load.id} sealed by the edge`)).toBeVisible({ timeout: 20_000 });
    await withDatabase(state, async (sql) => {
      const sealed = await sql`SELECT status,actual_weight_kg::float,actual_volume_cm3::float,sortation_verified_by,sealed_at FROM second_mile_loads WHERE id = ${load.id}`;
      expect(sealed[0]).toMatchObject({ status: "sealed", actual_weight_kg: 12.5, actual_volume_cm3: 2400, sortation_verified_by: state.operator.participantId });
      expect(sealed[0]!.sealed_at).not.toBeNull();
      const outbox = await sql`SELECT id FROM fulfillment_outbox WHERE aggregate_id = ${load.id} AND event_type = 'logistics.second-mile-load.sealed'`;
      expect(outbox).toHaveLength(1);
      const dispatch = await sql`SELECT id FROM fulfillment_outbox WHERE aggregate_id = ${load.id} AND event_type LIKE '%dispatch%'`;
      expect(dispatch).toHaveLength(0);
      const quotes = await sql`SELECT total_kobo::int FROM fulfillment_checkout_quotes WHERE cart_id = ${state.carts[0]}`;
      expect(quotes[0]!.total_kobo).toBe(state.quotes![0].totalKobo);
      const holds = await sql`SELECT amount_kobo::int,status FROM payment_holds WHERE tx_ref = ${state.paymentRefs![0]}`;
      expect(holds[0]).toMatchObject({ amount_kobo: state.quotes![0].totalKobo, status: "held" });
    });
  });

  test("Buyer tracking UI remains buyer-safe after real custody transitions", async () => {
    const state = loadState();
    installMobileActor(state.buyer, state.deviceId, state.markets[0]);
    runMaestro("stateful-buyer-tracking", state.deviceId, `marketruns://buyer/fulfillment?groupId=${encodeURIComponent(state.deliveryGroupId!)}`);
    const projection = await request<Record<string, unknown>>(`/fulfillment/delivery-groups/${encodeURIComponent(state.deliveryGroupId!)}/buyer-status`, { actor: state.buyer });
    const required = ["deliveryGroupId", "status", "destination", "charges", "updatedAt"];
    for (const key of required) expect(projection).toHaveProperty(key);
    for (const key of Object.keys(projection)) expect([...required, "instructions"]).toContain(key);
    expect(JSON.stringify(projection)).not.toMatch(/pallet|worksheet|runnerPayable|routeGeometry/i);
  });

});

test("Collection provider path is explicitly unavailable under the local dispatcher", async () => {
    const state = loadState();
    const response = await fetch("http://localhost:8787/payments/charges/confirm", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${state.buyer.session.token}`,
        "x-participant-id": state.buyer.participant.id,
        "x-participant-role": "buyer",
      },
      body: JSON.stringify({ txRef: `${state.prefix}-unverified-charge`, cartId: state.carts[0], buyerId: state.buyer.participant.id, expectedAmountKobo: 1 }),
    });
    expect(response.status).toBe(503);
    expect((await response.json()).error).toBe("collection-unavailable");
    test.info().annotations.push({ type: "VENDOR DEPENDENT", description: "Real charge verification and hold creation remain unverified; holds in this suite are synthetic SQL fixtures." });
  });

test("Ops manual finance UI records write-once external evidence without provider Dispatch", async ({ page }) => {
  const email = process.env.E2E_OPS_EMAIL;
  const password = process.env.E2E_OPS_PASSWORD;
  test.skip(!email || !password, "Requires the synthetic Ops admin account on the isolated rehearsal database");
  const state = loadState();
  const worksheetId = `${state.prefix}-consolidation-worksheet`;
  await withDatabase(state, async (sql) => {
    await sql`
      INSERT INTO manual_payout_worksheets (
        id,worksheet_type,point_id,organization_id,actual_volume_days,daily_rent_kobo,
        period_start,period_end,calculation_snapshot,calculated_amount_kobo,proposed_amount_kobo,status,created_by,created_at
      ) VALUES (
        ${worksheetId},'consolidation',${state.points.consolidation},${state.operator.organizationId},2.5,100000,
        now() - interval '2 days',now() - interval '1 day',${JSON.stringify({ formula: "2.5 volume-days × 100000 kobo", evidenceRefs: [`r2://archive/${worksheetId}-source.json`] })},
        250000,250000,'pending','stateful-e2e-seed',now()
      )
    `;
  });
  await page.goto("http://127.0.0.1:7100/");
  await page.getByLabel("Email", { exact: true }).fill(email!);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in with password" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await page.goto("http://127.0.0.1:7100/logistics");
  await expect(page.getByRole("heading", { name: "Logistics", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Manual finance" }).click();
  await page.getByLabel("Selected manual worksheet").selectOption(worksheetId);
  await page.getByLabel("Adjustment reason").fill("Synthetic monthly consolidation review");
  await page.getByLabel("Approval reference").fill(`${worksheetId}-approval`);
  await page.getByLabel("Approval evidence reference").fill(`r2://archive/${worksheetId}-approval.pdf`);
  await page.getByLabel("External payment reference").fill(`${worksheetId}-external`);
  await page.getByLabel("External payment evidence reference").fill(`r2://archive/${worksheetId}-external.pdf`);
  await page.getByRole("button", { name: "Submit manual worksheet" }).click();
  await expect(page.getByText(`${worksheetId} was submitted for manual review.`)).toBeVisible();
  await withDatabase(state, async (sql) => {
    const approvals = await sql`SELECT decision,evidence_ref,external_payment_reference,external_payment_evidence_ref,paid_at FROM manual_payout_approvals WHERE worksheet_id = ${worksheetId}`;
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      decision: "approved",
      evidence_ref: `r2://archive/${worksheetId}-approval.pdf`,
      external_payment_reference: `${worksheetId}-external`,
      external_payment_evidence_ref: `r2://archive/${worksheetId}-external.pdf`,
    });
    expect(approvals[0]!.paid_at).not.toBeNull();
    const worksheets = await sql`SELECT status,calculated_amount_kobo::int,proposed_amount_kobo::int FROM manual_payout_worksheets WHERE id = ${worksheetId}`;
    expect(worksheets[0]).toMatchObject({ status: "approved", calculated_amount_kobo: 250000, proposed_amount_kobo: 250000 });
    const dispatchOutbox = await sql`SELECT id FROM fulfillment_outbox WHERE aggregate_id = ${worksheetId} AND event_type LIKE '%dispatch%'`;
    expect(dispatchOutbox).toHaveLength(0);
    const dispatches = await sql`SELECT id FROM payment_dispatches WHERE id LIKE ${`%${worksheetId}%`}`;
    expect(dispatches).toHaveLength(0);
    const reviews = await sql`SELECT id FROM fulfillment_outbox WHERE aggregate_id = ${worksheetId} AND event_type = 'logistics.manual-worksheet.reviewed'`;
    expect(reviews).toHaveLength(1);
  });
});

  test("Real self-hosted OSRM engine remains unverified", async () => {
    test.skip(true, "NOT TESTED: routing uses the local deterministic OSRM-shaped test double on port 5050, not a real map-backed OSRM engine.");
  });

  test("Runner Second/Last-Mile custody native execution remains unverified", async () => {
    test.skip(true, "NOT TESTED: target controls and the shared First-Mile native evidence flow are implemented; dedicated Second/Last-Mile device execution has not run in this rehearsal.");
  });

  test("Final dispute clocks and automatic weekly Dispatch remain unverified", async () => {
    test.skip(true, "BLOCKED: this deployed rehearsal stack exposes no supported replacement clock seam; timestamps are not rewritten to manufacture Settlement.");
  });
