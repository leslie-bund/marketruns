export type SettlementMode = "completed" | "aborted" | "disputed" | "expired";

export interface SellerAmount {
  sellerId: string;
  amountKobo: number;
  stopCompleted: boolean;
}

export interface AbortSplit {
  /** Fraction of delivery price paid to the Runner for disruption, in basis points. */
  disruptionCompensationBps: number;
  /** Fraction of delivery price retained by the platform, in basis points. */
  platformFeeBps: number;
  /** Maximum loss absorbed by the platform in an ambiguous dispute, in kobo. */
  ambiguousLossCapKobo: number;
}

export const MVP_ABORT_SPLIT: AbortSplit = {
  disruptionCompensationBps: 2_500,
  platformFeeBps: 1_000,
  ambiguousLossCapKobo: 5_000,
};

interface SettlementInputBase {
  mode: SettlementMode;
  sellers: SellerAmount[];
  /** Maximum platform deduction from the runner's earned gross delivery payout. */
  deliveryMarginKobo: number;
  /** Commission deducted independently from each completed seller's goods proceeds. */
  goodsCommissionBps: number;
  /** Actual buyer hold. A shortfall requires a top-up before Settlement; excess is refunded explicitly. */
  buyerHoldKobo?: number;
  abortSplit?: AbortSplit;
  /** In disputed mode, evidence resolves to these adjustments within this function. */
  dispute?: {
    ambiguous: boolean;
    /** Amount of buyer loss the platform absorbs when evidence is ambiguous. */
    requestedPlatformLossKobo?: number;
  };
}

export type SettlementInput = SettlementInputBase & (
  | {
    /** Legacy buyer-funded gross delivery proceeds, before the runner deduction. */
    deliveryPriceKobo: number;
    runnerDeliveryBasisKobo?: never;
    buyerDeliveryChargeKobo?: never;
    platformDeliveryFundingKobo?: never;
  }
  | {
    deliveryPriceKobo?: never;
    /** Gross Runner delivery basis; normal margin applies to the earned portion. */
    runnerDeliveryBasisKobo: number;
    /** Actual buyer-paid delivery component of the hold. */
    buyerDeliveryChargeKobo: number;
    /** Platform-only gross delivery funding; never buyer capture or a buyer refund source. */
    platformDeliveryFundingKobo: number;
  }
);

export interface SettlementOutcome {
  sellers: Array<{ sellerId: string; amountKobo: number }>;
  runnerKobo: number;
  platformKobo: number;
  buyerRefundKobo: number;
  platformLossKobo: number;
  /** Included in buyerRefundKobo; disclosed separately for the original-hold overage. */
  excessHoldRefundKobo?: number;
  /** Net Runner/pool manual payable, equal to runnerKobo whenever platform funding is present. */
  platformDeliveryPayableKobo?: number;
  /** Unused or unearned platform funding retained by the platform, never paid to the buyer. */
  platformDeliveryRetainedKobo?: number;
}

const bps = 10_000;
const bpsBigInt = BigInt(bps);
const maxSafeInteger = BigInt(Number.MAX_SAFE_INTEGER);

function requireKobo(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${label} must be non-negative integer kobo`);
}

function requireBps(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${label} must be a non-negative integer`);
}

function validateAbortSplit(policy: AbortSplit): void {
  requireBps(policy.disruptionCompensationBps, "disruptionCompensationBps");
  requireBps(policy.platformFeeBps, "platformFeeBps");
  requireKobo(policy.ambiguousLossCapKobo, "ambiguousLossCapKobo");
  if (policy.disruptionCompensationBps + policy.platformFeeBps > bps) {
    throw new RangeError("disruptionCompensationBps + platformFeeBps must be <= 10000");
  }
}

/** Convert only after exact bigint arithmetic; never emit an unsafe or negative money value. */
function toKobo(value: bigint, label: string): number {
  if (value < 0n || value > maxSafeInteger) throw new RangeError(`${label} must be non-negative safe integer kobo`);
  return Number(value);
}

interface ExactSellerAmount {
  sellerId: string;
  amountKobo: bigint;
  stopCompleted: boolean;
}

function paySellers(sellers: ExactSellerAmount[], commissionBps: bigint, completedOnly = false) {
  let commissionKobo = 0n;
  const payouts = sellers.map(({ sellerId, amountKobo, stopCompleted }) => {
    if (completedOnly && !stopCompleted) return { sellerId, amountKobo: 0n };
    const commission = (amountKobo * commissionBps) / bpsBigInt;
    commissionKobo += commission;
    return { sellerId, amountKobo: amountKobo - commission };
  });
  return { payouts, commissionKobo };
}

function runnerPayout(grossKobo: bigint, configuredMarginKobo: bigint) {
  const marginKobo = configuredMarginKobo < grossKobo ? configuredMarginKobo : grossKobo;
  return { netKobo: grossKobo - marginKobo, marginKobo };
}

function outputSellers(sellers: Array<{ sellerId: string; amountKobo: bigint }>) {
  return sellers.map((seller) => ({ sellerId: seller.sellerId, amountKobo: toKobo(seller.amountKobo, "seller payout") }));
}

export function settle(input: SettlementInput): SettlementOutcome {
  if (!["completed", "aborted", "disputed", "expired"].includes(input.mode)) {
    throw new RangeError("mode must be completed, aborted, disputed, or expired");
  }
  const splitValues = [
    input.runnerDeliveryBasisKobo,
    input.buyerDeliveryChargeKobo,
    input.platformDeliveryFundingKobo,
  ];
  const splitValueCount = splitValues.filter((value) => value !== undefined).length;
  if (input.deliveryPriceKobo !== undefined && splitValueCount > 0) {
    throw new Error("deliveryPriceKobo must not combine with split delivery inputs");
  }
  if (input.deliveryPriceKobo === undefined && splitValueCount !== 3) {
    throw new Error("split delivery input requires exactly three delivery fields");
  }

  let deliveryBasis: bigint;
  let buyerDeliveryCharge: bigint;
  let platformDeliveryFunding: bigint;
  if (input.deliveryPriceKobo !== undefined) {
    requireKobo(input.deliveryPriceKobo, "deliveryPriceKobo");
    deliveryBasis = BigInt(input.deliveryPriceKobo);
    buyerDeliveryCharge = deliveryBasis;
    platformDeliveryFunding = 0n;
  } else {
    requireKobo(input.runnerDeliveryBasisKobo!, "runnerDeliveryBasisKobo");
    requireKobo(input.buyerDeliveryChargeKobo!, "buyerDeliveryChargeKobo");
    requireKobo(input.platformDeliveryFundingKobo!, "platformDeliveryFundingKobo");
    deliveryBasis = BigInt(input.runnerDeliveryBasisKobo!);
    buyerDeliveryCharge = BigInt(input.buyerDeliveryChargeKobo!);
    platformDeliveryFunding = BigInt(input.platformDeliveryFundingKobo!);
    if (deliveryBasis !== buyerDeliveryCharge + platformDeliveryFunding) {
      throw new Error("runner delivery basis must equal buyer charge plus platform funding");
    }
    if (buyerDeliveryCharge > 0n && platformDeliveryFunding > 0n) {
      throw new Error("Settlement accepts only one delivery funding source");
    }
  }

  requireKobo(input.deliveryMarginKobo, "deliveryMarginKobo");
  const policy = input.abortSplit ?? MVP_ABORT_SPLIT;
  validateAbortSplit(policy);
  if (!Number.isSafeInteger(input.goodsCommissionBps) || input.goodsCommissionBps < 0 || input.goodsCommissionBps > bps) {
    throw new RangeError("goodsCommissionBps must be between 0 and 10000");
  }
  const sellers: ExactSellerAmount[] = input.sellers.map((seller) => {
    requireKobo(seller.amountKobo, "seller amount");
    return { ...seller, amountKobo: BigInt(seller.amountKobo) };
  });
  const goodsTotal = sellers.reduce((sum, seller) => sum + seller.amountKobo, 0n);
  const requiredBuyerHold = goodsTotal + buyerDeliveryCharge;
  if (input.buyerHoldKobo !== undefined) requireKobo(input.buyerHoldKobo, "buyerHoldKobo");
  const actualBuyerHold = input.buyerHoldKobo === undefined ? requiredBuyerHold : BigInt(input.buyerHoldKobo);
  if (actualBuyerHold < requiredBuyerHold) {
    throw new Error("buyerHoldKobo is below goods plus buyer delivery charge; buyer top-up required before Settlement");
  }
  const excessHold = actualBuyerHold - requiredBuyerHold;
  const deliveryMargin = BigInt(input.deliveryMarginKobo);
  const commissionBps = BigInt(input.goodsCommissionBps);
  const disclosures = (runnerNet: bigint, retainedFunding: bigint) => ({
    ...(excessHold > 0n ? { excessHoldRefundKobo: toKobo(excessHold, "excessHoldRefundKobo") } : {}),
    ...(platformDeliveryFunding > 0n ? {
      platformDeliveryPayableKobo: toKobo(runnerNet, "platformDeliveryPayableKobo"),
      platformDeliveryRetainedKobo: toKobo(retainedFunding, "platformDeliveryRetainedKobo"),
    } : {}),
  });

  if (input.mode === "expired") {
    return {
      sellers: outputSellers(sellers.map(({ sellerId }) => ({ sellerId, amountKobo: 0n }))),
      runnerKobo: 0,
      platformKobo: 0,
      buyerRefundKobo: toKobo(actualBuyerHold, "buyerRefundKobo"),
      platformLossKobo: 0,
      ...disclosures(0n, platformDeliveryFunding),
    };
  }

  if (input.mode === "completed") {
    const sellerSettlement = paySellers(sellers, commissionBps);
    const runner = runnerPayout(deliveryBasis, deliveryMargin);
    return {
      sellers: outputSellers(sellerSettlement.payouts),
      runnerKobo: toKobo(runner.netKobo, "runnerKobo"),
      platformKobo: toKobo(sellerSettlement.commissionKobo + runner.marginKobo, "platformKobo"),
      buyerRefundKobo: toKobo(excessHold, "buyerRefundKobo"),
      platformLossKobo: 0,
      ...disclosures(runner.netKobo, 0n),
    };
  }

  if (input.mode === "aborted") {
    const completedGoods = sellers.filter((seller) => seller.stopCompleted);
    const failedGoods = sellers.filter((seller) => !seller.stopCompleted);
    const completedTotal = completedGoods.reduce((sum, seller) => sum + seller.amountKobo, 0n);
    const disruption = (deliveryBasis * BigInt(policy.disruptionCompensationBps)) / bpsBigInt;
    const platformFee = (deliveryBasis * BigInt(policy.platformFeeBps)) / bpsBigInt;
    const sellerSettlement = paySellers(completedGoods, commissionBps);
    sellerSettlement.payouts.push(...failedGoods.map(({ sellerId }) => ({ sellerId, amountKobo: 0n })));
    const runner = runnerPayout(disruption, deliveryMargin);
    const buyerDeliveryResidual = platformDeliveryFunding > 0n
      ? buyerDeliveryCharge
      : buyerDeliveryCharge - disruption - platformFee;
    const buyerRefund = goodsTotal - completedTotal + buyerDeliveryResidual + excessHold;
    if (platformDeliveryFunding === 0n && buyerRefund >= actualBuyerHold) {
      throw new Error("aborted settlement must retain friction — a full-capture refund violates ADR-0008");
    }
    return {
      sellers: outputSellers(sellerSettlement.payouts),
      runnerKobo: toKobo(runner.netKobo, "runnerKobo"),
      platformKobo: toKobo(sellerSettlement.commissionKobo + platformFee + runner.marginKobo, "platformKobo"),
      buyerRefundKobo: toKobo(buyerRefund, "buyerRefundKobo"),
      platformLossKobo: 0,
      ...disclosures(runner.netKobo, platformDeliveryFunding - disruption - platformFee),
    };
  }

  const disputed = input.dispute ?? { ambiguous: true };
  const completedGoods = sellers.filter((seller) => seller.stopCompleted);
  const completedTotal = completedGoods.reduce((sum, seller) => sum + seller.amountKobo, 0n);
  const grossRunnerPayout = sellers.length === 0
    ? 0n
    : (deliveryBasis * BigInt(completedGoods.length)) / BigInt(sellers.length);
  const sellerSettlement = paySellers(sellers, commissionBps, true);
  const runner = runnerPayout(grossRunnerPayout, deliveryMargin);
  const buyerDeliveryResidual = platformDeliveryFunding > 0n
    ? buyerDeliveryCharge
    : buyerDeliveryCharge - grossRunnerPayout;
  const buyersPool = goodsTotal - completedTotal + buyerDeliveryResidual;
  const platformRevenue = sellerSettlement.commissionKobo + runner.marginKobo;
  let platformLoss = 0n;
  if (disputed.ambiguous) {
    const requested = disputed.requestedPlatformLossKobo ?? 0;
    requireKobo(requested, "requestedPlatformLossKobo");
    const requestedLoss = BigInt(requested);
    const policyCap = BigInt(policy.ambiguousLossCapKobo);
    platformLoss = [requestedLoss, policyCap, buyersPool, platformRevenue].reduce((min, value) => value < min ? value : min);
  }
  return {
    sellers: outputSellers(sellerSettlement.payouts),
    runnerKobo: toKobo(runner.netKobo, "runnerKobo"),
    platformKobo: toKobo(platformRevenue - platformLoss, "platformKobo"),
    buyerRefundKobo: toKobo(buyersPool + platformLoss + excessHold, "buyerRefundKobo"),
    platformLossKobo: toKobo(platformLoss, "platformLossKobo"),
    ...disclosures(runner.netKobo, platformDeliveryFunding - grossRunnerPayout),
  };
}
