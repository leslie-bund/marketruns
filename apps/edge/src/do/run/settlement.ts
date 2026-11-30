import { MVP_ABORT_SPLIT } from "@market-runs/domain";
import type { SettlementInput } from "@market-runs/domain";
import type { RunState } from "./state.js";

/**
 * Settlement construction for a Run: the SettlementInput for a mode is built
 * from the run's actual legs and seeded coefficients. Non-completed modes
 * carry the MVP abort split and, for disputed mode, the evidence outcome
 * (ADR-0007). Pure over state — the RunDO owns orchestration.
 */
export function buildSettlementInput(
  state: RunState,
  mode: "completed" | "aborted" | "disputed" | "expired",
  dispute?: SettlementInput["dispute"],
): SettlementInput {
  const run = state.run;
  const config = state.settlementConfig;
  if (!run || !config) throw new Error("run has no settlement configuration");
  const sellers = state.legs.map((leg) => ({
    sellerId: leg.sellerId,
    amountKobo: leg.amountKobo,
    stopCompleted:
      run.stops.find((stop) => leg.storeId !== undefined
        ? stop.storeId === leg.storeId
        : (stop.sellerParticipantId ?? stop.sellerName) === leg.sellerId)?.status === "completed",
  }));
  const pricing = run.deliveryPricing;
  return {
    mode,
    sellers,
    ...(pricing === undefined
      ? { deliveryPriceKobo: run.floorRateKobo }
      : {
          runnerDeliveryBasisKobo: pricing.runnerDeliveryBasisKobo,
          buyerDeliveryChargeKobo: pricing.buyerDeliveryChargeKobo,
          platformDeliveryFundingKobo: pricing.platformDeliveryFundingKobo,
        }),
    deliveryMarginKobo: config.deliveryMarginKobo,
    goodsCommissionBps: config.goodsCommissionBps,
    ...(state.buyerHoldKobo !== undefined ? { buyerHoldKobo: state.buyerHoldKobo } : {}),
    ...(mode !== "completed" ? { abortSplit: MVP_ABORT_SPLIT } : {}),
    ...(dispute ? { dispute } : {}),
  };
}

