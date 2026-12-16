import type { Env } from "./config/env.js";
import { coreRegistry } from "./registry/index.js";
import { drainMarketRematch } from "./app/routes/listings.js";

export async function drainAllMarketRematches(env: Env): Promise<{ examined: number; succeeded: number; remaining: number }> {
  const markets = await coreRegistry(env).listMarkets();
  const results = await Promise.all(markets.map((market) => drainMarketRematch(env, { marketId: market.id })));
  return results.reduce((total, result) => ({
    examined: total.examined + result.examined,
    succeeded: total.succeeded + result.succeeded,
    remaining: total.remaining + result.remaining,
  }), { examined: 0, succeeded: 0, remaining: 0 });
}
