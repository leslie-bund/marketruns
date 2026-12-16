import type { FullConfig } from "@playwright/test";
import {
  createActor,
  connect,
  IDENTITY_URL,
  refreshActor,
  loadState,
  request,
  saveState,
  type Actor,
  type ParticipantRole,
  type ScenarioState,
} from "./support/scenario";

async function joinMarket(actor: Actor, role: ParticipantRole, market: string): Promise<void> {
  await request("/command", {
    actor,
    body: { type: "market.joined", participantId: actor.participant.id, role, market },
  });
}

async function createOperator(prefix: string, organizationId: string, memberId: string) {
  const email = `${prefix}-operator@example.com`;
  const response = await fetch(`${IDENTITY_URL}/participant-auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:8796" },
    body: JSON.stringify({ name: "Stateful Muster Operator", email, password: "StatefulLocalMuster!2026" }),
  });
  const body = await response.json().catch(() => ({})) as { user?: { id?: string } };
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  if (!response.ok || !body.user?.id || !cookie) throw new Error(`Direct synthetic Muster identity setup failed: ${response.status} ${JSON.stringify(body)}`);
  const linkedResponse = await fetch(`${IDENTITY_URL}/participant-auth/participant`, { headers: { cookie } });
  const linked = await linkedResponse.json().catch(() => ({})) as { participantId?: string };
  if (!linkedResponse.ok || !linked.participantId) throw new Error(`Muster Participant link failed: ${linkedResponse.status} ${JSON.stringify(linked)}`);
  const [cookieName, cookieValue] = cookie.split("=", 2);
  if (!cookieName || !cookieValue) throw new Error("Muster identity returned an invalid session cookie");
  return { userId: body.user.id, participantId: linked.participantId, organizationId, memberId, cookieName, cookieValue };
}

export default async function globalSetup(_config: FullConfig): Promise<void> {
  const batch = process.env.STATEFUL_BATCH ?? "all";
  if (["runner", "muster", "tracking"].includes(batch)) {
    const existing = loadState();
    console.log(`Reusing stateful scenario ${existing.prefix} for ${batch} batch`);
    return;
  }
  const databaseUrl = process.env.STATEFUL_DATABASE_URL ?? process.env.DATABASE_URL;
  const deviceId = process.env.STATEFUL_DEVICE_ID;
  if (!databaseUrl || !deviceId) throw new Error("STATEFUL_DATABASE_URL and STATEFUL_DEVICE_ID are required");
  if (process.env.STATEFUL_SYNTHETIC_DEVICE !== "1") throw new Error("Stateful mobile scenarios require a disposable simulator and STATEFUL_SYNTHETIC_DEVICE=1");
  const sql = connect(databaseUrl);
  const prefix = `stateful-${Date.now()}`;
  const markets: [string, string] = [`${prefix}-market-a`, `${prefix}-market-b`];
  const points = { sortationA: `${prefix}-sort-a`, sortationB: `${prefix}-sort-b`, consolidation: `${prefix}-consolidation` };
  const routes: [string, string] = [`${prefix}-route-a`, `${prefix}-route-b`];
  const organizationId = `${prefix}-organization`;
  const memberId = `${prefix}-member`;
  const bagCategoryId = `${prefix}-bag`;
  const bagCategoryLabel = `Stateful Bag ${prefix} · up to 25 kg`;
  const now = Date.now();
  const iso = (value: number) => new Date(value).toISOString();
  try {
    await sql`DELETE FROM bag_categories WHERE id LIKE 'stateful-%'`;
    const [buyer, sellerA, sellerB, first, second, last] = await Promise.all([
      createActor("buyer", "Stateful Buyer"),
      createActor("seller", "Stateful Seller A"),
      createActor("seller", "Stateful Seller B"),
      createActor("runner", "Stateful First Runner"),
      createActor("runner", "Stateful Second Runner"),
      createActor("runner", "Stateful Last Runner"),
    ]);
    const sellers: [Actor, Actor] = [sellerA, sellerB];
    const runners = { first, second, last };
    const operator = await createOperator(prefix, organizationId, memberId);
    for (const market of markets) {
      await sql`
        INSERT INTO markets (id,name,opens_at,closes_at,config,active,center_latitude,center_longitude,created_at,updated_at)
        VALUES (${market},${market},'00:00','23:59',${JSON.stringify({
          closeAt: now + 8 * 60 * 60_000,
          bufferMs: 0,
          fulfillmentPricing: { sortationPerBagKobo: 100, deliveryMargin: { fixedKobo: 250, bps: 500 } },
        })},true,6.5,3.3,${iso(now)},${iso(now)})
      `;
      await joinMarket(buyer, "buyer", market);
      await joinMarket(first, "runner", market);
      await joinMarket(second, "runner", market);
      await joinMarket(last, "runner", market);
    }
    await joinMarket(sellerA, "seller", markets[0]);
    await joinMarket(sellerB, "seller", markets[1]);
    await Promise.all([buyer, sellerA, sellerB, first, second, last].map((actor) => refreshActor(actor)));

    await sql`
      INSERT INTO operator_organization (id,name,slug,created_at,updated_at)
      VALUES (${organizationId},${prefix},${prefix},${iso(now)},${iso(now)})
    `;
    await sql`
      INSERT INTO operator_member (id,organization_id,user_id,role,created_at)
      VALUES (${memberId},${organizationId},${operator.userId},'owner',${iso(now)})
    `;
    await sql`
      INSERT INTO bag_categories (id,version,name,length_cm,width_cm,height_cm,max_weight_kg,reference_weight_kg,svg_ref,active,created_at)
      VALUES (${bagCategoryId},1,${`Stateful Bag ${prefix}`},40,30,20,25,5,'stateful-bag-v1.svg',true,${iso(now)})
    `;

    const pointRows = [
      { id: points.sortationA, market: markets[0], kind: "sortation", latitude: 6.5, longitude: 3.3 },
      { id: points.sortationB, market: markets[1], kind: "sortation", latitude: 6.52, longitude: 3.32 },
      { id: points.consolidation, market: markets[0], kind: "consolidation", latitude: 6.54, longitude: 3.34 },
    ];
    for (const point of pointRows) {
      await sql`
        INSERT INTO logistics_network_points (
          id,market_id,organization_id,kind,name,latitude,longitude,collection_instructions,collection_hours,
          operational_state,bag_capacity,usable_volume_cm3,daily_rent_kobo,minimum_storage_kobo,storage_margin_snapshot,
          verification,verified_by,verified_at,verification_due_at,created_at,updated_at
        ) VALUES (
          ${point.id},${point.market},${organizationId},${point.kind},${point.id},${point.latitude},${point.longitude},
          'Synthetic collection instructions',${JSON.stringify({ monday: "00:00-23:59" })},'active',100,1000000,1000,500,
          ${JSON.stringify({ fixedKobo: 50, bps: 100 })},'verified',${operator.participantId},${iso(now - 1000)},${iso(now + 86_400_000)},${iso(now)},${iso(now)}
        )
      `;
    }
    for (const [pointId, marketId] of [
      [points.sortationA, markets[0]], [points.sortationB, markets[1]],
      [points.consolidation, markets[0]], [points.consolidation, markets[1]],
    ] as const) {
      await sql`INSERT INTO logistics_market_points (point_id,market_id) VALUES (${pointId},${marketId})`;
    }
    for (const [index, origin] of [points.sortationA, points.sortationB].entries()) {
      const originPoint = pointRows[index]!;
      const geometry = { type: "LineString", coordinates: [[originPoint.longitude, originPoint.latitude], [3.34, 6.54]] };
      const stops = [
        { id: `${routes[index]}-stop-origin`, sequence: 1, kind: "sortation", pointId: origin, location: { latitude: originPoint.latitude, longitude: originPoint.longitude } },
        { id: `${routes[index]}-stop-destination`, sequence: 2, kind: "consolidation", pointId: points.consolidation, location: { latitude: 6.54, longitude: 3.34 } },
      ];
      await sql`
        INSERT INTO logistics_routes (id,version,leg,origin_point_id,destination_point_id,geometry,distance_meters,duration_ms,stops,active,created_at)
        VALUES (${routes[index]},1,'second-mile',${origin},${points.consolidation},${JSON.stringify(geometry)},10000,600000,${JSON.stringify(stops)},true,${iso(now)})
      `;
    }
    for (const market of markets) {
      for (const leg of ["first-mile", "second-mile", "last-mile"]) {
        await sql`
          INSERT INTO dispatch_policies (id,market_id,leg,preferred_channel,gig_enabled,preferred_window_ms,all_runner_window_ms,active,created_at,updated_at)
          VALUES (${`${prefix}-policy-${market}-${leg}`},${market},${leg},'internal',false,120000,480000,true,${iso(now)},${iso(now)})
        `;
      }
    }
    await sql`
      INSERT INTO runner_contracts (id,runner_id,leg,channel,active,fixed_consignment_fee_kobo,effective_from,created_at)
      VALUES (${`${prefix}-contract-first`},${first.participant.id},'first-mile','internal',true,1000,${iso(now - 1000)},${iso(now)})
    `;
    await sql`
      INSERT INTO runner_contracts (id,runner_id,leg,channel,active,rate_amount_kobo,rate_weight_amount,rate_weight_unit_kg,rate_distance_km,effective_from,created_at)
      VALUES (${`${prefix}-contract-second`},${second.participant.id},'second-mile','internal',true,100,2,1,2,${iso(now - 1000)},${iso(now)})
    `;
    await sql`
      INSERT INTO runner_contracts (id,runner_id,leg,channel,active,floor_rate,effective_from,created_at)
      VALUES (${`${prefix}-contract-last`},${last.participant.id},'last-mile','internal',true,${JSON.stringify({ baseKobo: 1000, perKilometerKobo: 100, perMinuteKobo: 10, bagCapacity: 20 })},${iso(now - 1000)},${iso(now)})
    `;

    const stores: [string, string] = [`${prefix}-store-a`, `${prefix}-store-b`];
    const listings: [string, string] = [`${prefix}-listing-a`, `${prefix}-listing-b`];
    const products: [string, string] = [`${prefix}-product-a`, `${prefix}-product-b`];
    for (const [index, seller] of sellers.entries()) {
      const market = markets[index]!;
      await request("/command", {
        actor: seller,
        body: {
          type: "store.registered",
          storeId: stores[index],
          market,
          name: `Stateful Store ${index}`,
          exchangePoint: `Stateful Exchange ${index}`,
          pickupLocation: {
            address: `Synthetic Pickup ${index}`,
            location: { latitude: 6.499 + index / 1000, longitude: 3.299 + index / 1000 },
            instructions: "Synthetic pickup only",
          },
          shopItems: ["Stateful Produce"],
        },
      });
      await request("/fulfillment/seller/listings", {
        actor: seller,
        body: {
          id: listings[index],
          storeId: stores[index],
          marketId: market,
          name: `Stateful Listing ${index}`,
          fulfillment: index === 0 ? "runner-pickup" : "seller-self-submit",
          bagCategoryId,
          bagCategoryVersion: 1,
          content: { description: "Synthetic stateful listing" },
          media: [{ ref: `listings/${prefix}/${index}` }],
          productTemplate: { shopItem: "Stateful Produce", quantity: 1, unit: "crate" },
        },
      });
      await request("/command", {
        actor: buyer,
        body: {
          type: "intent.posted",
          intentId: `${prefix}-intent-${index}`,
          shopItem: "Stateful Produce",
          quantity: 1,
          unit: "crate",
          priceBand: { minKobo: 4000, maxKobo: 8000 },
          market,
        },
      });
      await request(`/markets/${encodeURIComponent(market)}/offers`, {
        actor: seller,
        body: {
          productId: products[index],
          intentId: `${prefix}-intent-${index}`,
          market,
          sellerListingId: listings[index],
          storeId: stores[index],
          sellerParticipantId: seller.participant.id,
          shopItem: "Stateful Produce",
          quantity: 1,
          unit: "crate",
          priceKobo: index === 0 ? 5000 : 7000,
          sellerName: `Stateful Store ${index}`,
          exchangePoint: `Stateful Exchange ${index}`,
          bagCategoryId,
        },
      });
      await request("/command", { actor: buyer, body: { type: "product.accepted", productId: products[index] } });
    }
    const carts: [string, string] = [`cart:${markets[0]}:${buyer.participant.id}`, `cart:${markets[1]}:${buyer.participant.id}`];
    const state: ScenarioState = {
      prefix, databaseUrl, deviceId, markets, points, routes, bagCategoryId, bagCategoryLabel,
      buyer, sellers, runners, stores, listings, products, carts, operator,
    };
    const storedListings = await sql`SELECT id FROM seller_listings WHERE id = ANY(${listings})`;
    if (storedListings.length !== 2) throw new Error("Persistent Seller Listing seed did not reach Postgres");
    const premature = await sql`SELECT cart_id FROM fulfillment_carts WHERE cart_id = ANY(${carts})`;
    if (premature.length !== 0) throw new Error("Unpaid seeded Carts unexpectedly created fulfillment records");
    saveState(state);
    console.log(`Stateful seed ready: ${prefix}; 2 Markets, 2 Sellers, 3 Runners, 2 accepted unpaid Carts`);
  } finally {
    await sql.end();
  }
}
