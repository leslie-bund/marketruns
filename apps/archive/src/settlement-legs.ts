import type { SettlementOutcome } from "@market-runs/domain";
import type { LedgerAccount } from "../../../infra/drizzle/schema.js";

export interface LedgerLeg {
  account: LedgerAccount;
  partyId?: string;
  debitKobo: number;
  creditKobo: number;
  memo: string;
}

/** Convert a settlement result into balanced ledger entries, in integer kobo. */
export function settlementLegs(
  outcome: SettlementOutcome,
  capture: { buyerId: string; runnerId: string },
  delivery?: { buyerCaptureKobo: number; platformDeliveryFundingKobo: number },
): LedgerLeg[] {
  const legs: LedgerLeg[] = [];
  const add = (account: LedgerAccount, amount: number, memo: string, partyId?: string, side: "debit" | "credit" = "credit") => {
    if (amount <= 0) return;
    legs.push({ account, ...(partyId ? { partyId } : {}), debitKobo: side === "debit" ? amount : 0, creditKobo: side === "credit" ? amount : 0, memo });
  };
  for (const seller of outcome.sellers) add("seller_payable", seller.amountKobo, "Seller settlement", seller.sellerId);
  const manualPayable = outcome.platformDeliveryPayableKobo !== undefined;
  if (manualPayable && delivery === undefined) throw new Error("split delivery capture and platform funding are required");
  if (manualPayable) {
    add("platform_delivery_payable", outcome.runnerKobo, "Unpaid platform delivery payable", capture.runnerId);
  } else {
    add("runner_payable", outcome.runnerKobo, "Runner settlement", capture.runnerId);
  }
  add("platform_revenue", outcome.platformKobo, "Platform settlement");
  add("buyer_refund", outcome.buyerRefundKobo, "Buyer settlement refund", capture.buyerId);

  const buyerCaptureKobo = delivery?.buyerCaptureKobo ?? legs.reduce((sum, leg) => sum + leg.creditKobo, 0);
  if (buyerCaptureKobo > 0) add("buyer_capture", buyerCaptureKobo, "Buyer capture", capture.buyerId, "debit");
  if (manualPayable && delivery) {
    const funding = delivery.platformDeliveryFundingKobo;
    const payable = outcome.platformDeliveryPayableKobo ?? 0;
    const retained = outcome.platformDeliveryRetainedKobo ?? 0;
    if (payable !== outcome.runnerKobo || funding < payable + retained) {
      throw new Error("invalid platform delivery outcome");
    }
    add("platform_delivery_funding", funding, "Platform delivery funding", undefined, "debit");
    add("platform_delivery_expense", payable, "Platform-funded Runner delivery expense", capture.runnerId, "debit");
    add("platform_delivery_funding", payable, "Platform delivery funding applied to Runner expense", capture.runnerId);
    add("platform_delivery_funding", retained, "Unused platform delivery funding retained");
  }
  return legs;
}
