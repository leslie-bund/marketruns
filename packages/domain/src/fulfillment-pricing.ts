import { floorRate, type FloorRateInputs } from "./floor-rate.js";
import type { BagCategory, SecondMileRunnerContract } from "./fulfillment.js";

export interface Rational {
  numerator: bigint;
  denominator: bigint;
}

const maxSafeInteger = BigInt(Number.MAX_SAFE_INTEGER);
const minSafeInteger = -maxSafeInteger;
const bpsDenominator = 10_000n;

function requireKobo(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be non-negative safe integer kobo`);
  }
}

function requirePositiveInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive safe integer`);
  }
}

function requireNonnegativeFinite(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`${label} must be non-negative and finite`);
}

function requirePositiveFinite(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${label} must be positive and finite`);
}

function requireBps(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > 10_000) {
    throw new RangeError(`${label} must be an integer between 0 and 10000`);
  }
}

function toKobo(value: bigint, label: string): number {
  if (value < 0n || value > maxSafeInteger) throw new RangeError(`${label} exceeds non-negative safe integer kobo`);
  return Number(value);
}

function toSignedKobo(value: bigint, label: string): number {
  if (value < minSafeInteger || value > maxSafeInteger) throw new RangeError(`${label} exceeds safe integer kobo`);
  return Number(value);
}

function gcd(left: bigint, right: bigint): bigint {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) {
    const next = a % b;
    a = b;
    b = next;
  }
  return a === 0n ? 1n : a;
}

function rational(numerator: bigint, denominator: bigint): Rational {
  if (denominator === 0n) throw new RangeError("rational denominator cannot be zero");
  const sign = denominator < 0n ? -1n : 1n;
  const divisor = gcd(numerator, denominator);
  return { numerator: sign * numerator / divisor, denominator: sign * denominator / divisor };
}

export function decimalRational(value: number, label = "value"): Rational {
  if (!Number.isFinite(value)) throw new RangeError(`${label} must be finite`);
  const match = value.toString().match(/^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i);
  if (match === null) throw new RangeError(`${label} cannot be represented exactly`);
  const [, sign = "", whole = "", fraction = "", exponent = "0"] = match;
  const digits = `${whole}${fraction}`.replace(/^0+(?=\d)/, "");
  const scale = fraction.length - Number(exponent);
  const signedDigits = BigInt(`${sign}${digits}`);
  if (scale >= 0) return rational(signedDigits, 10n ** BigInt(scale));
  return rational(signedDigits * 10n ** BigInt(-scale), 1n);
}

function add(left: Rational, right: Rational): Rational {
  return rational(left.numerator * right.denominator + right.numerator * left.denominator, left.denominator * right.denominator);
}

function multiply(left: Rational, right: Rational): Rational {
  return rational(left.numerator * right.numerator, left.denominator * right.denominator);
}

function divide(left: Rational, right: Rational): Rational {
  return rational(left.numerator * right.denominator, left.denominator * right.numerator);
}

function scale(value: Rational, factor: bigint): Rational {
  return rational(value.numerator * factor, value.denominator);
}

function ceilRational(value: Rational): bigint {
  if (value.numerator < 0n) throw new RangeError("cannot ceiling a negative kobo amount");
  return (value.numerator + value.denominator - 1n) / value.denominator;
}

export function normalizeRunnerRate(rate: SecondMileRunnerContract["rate"]): Rational {
  requireKobo(rate.amountKobo, "Runner rate amount");
  requirePositiveFinite(rate.weightAmount, "Runner rate weight amount");
  requirePositiveFinite(rate.weightUnitKg, "Runner rate weight unit");
  requirePositiveFinite(rate.distanceKm, "Runner rate distance");
  const weightKg = multiply(decimalRational(rate.weightAmount, "Runner rate weight amount"), decimalRational(rate.weightUnitKg, "Runner rate weight unit"));
  const kilogramKilometers = multiply(weightKg, decimalRational(rate.distanceKm, "Runner rate distance"));
  return divide(rational(BigInt(rate.amountKobo), 1n), kilogramKilometers);
}

export interface DeclaredBag {
  category: BagCategory;
  quantity: number;
}

export interface SecondMileEstimateInput {
  bags: DeclaredBag[];
  routeKm: number;
  contracts: SecondMileRunnerContract[];
}

export interface SecondMileEstimate {
  declaredWeightKg: number;
  normalizedAverageRate: Rational;
  amountKobo: number;
  eligibleContractIds: string[];
}

function declaredWeight(bags: DeclaredBag[]): Rational {
  if (bags.length === 0) throw new RangeError("at least one declared Bag is required");
  let total = rational(0n, 1n);
  for (const bag of bags) {
    requirePositiveInteger(bag.quantity, "declared Bag quantity");
    requirePositiveFinite(bag.category.referenceWeightKg, "Bag reference weight");
    total = add(total, scale(decimalRational(bag.category.referenceWeightKg, "Bag reference weight"), BigInt(bag.quantity)));
  }
  return total;
}

export function estimateSecondMile(input: SecondMileEstimateInput): SecondMileEstimate {
  requirePositiveFinite(input.routeKm, "second-mile route distance");
  const eligible = input.contracts.filter((contract) => contract.active && contract.leg === "second-mile");
  if (eligible.length === 0) throw new RangeError("second-mile estimate requires an eligible Runner contract");
  let rateTotal = rational(0n, 1n);
  for (const contract of eligible) rateTotal = add(rateTotal, normalizeRunnerRate(contract.rate));
  const normalizedAverageRate = divide(rateTotal, rational(BigInt(eligible.length), 1n));
  const weight = declaredWeight(input.bags);
  const exactKobo = multiply(multiply(weight, decimalRational(input.routeKm, "second-mile route distance")), normalizedAverageRate);
  return {
    declaredWeightKg: Number(weight.numerator) / Number(weight.denominator),
    normalizedAverageRate,
    amountKobo: toKobo(ceilRational(exactKobo), "second-mile estimate"),
    eligibleContractIds: eligible.map((contract) => contract.id),
  };
}

export interface SecondMileWorksheetInput {
  verifiedWeightKg: number;
  actualDistanceKm: number;
  assignedContract: SecondMileRunnerContract;
}

export interface SecondMileWorksheet {
  runnerId: string;
  contractId: string;
  verifiedWeightKg: number;
  actualDistanceKm: number;
  normalizedRate: Rational;
  amountKobo: number;
}

export function actualSecondMileWorksheet(input: SecondMileWorksheetInput): SecondMileWorksheet {
  requirePositiveFinite(input.verifiedWeightKg, "verified weight");
  requirePositiveFinite(input.actualDistanceKm, "actual second-mile distance");
  const normalizedRate = normalizeRunnerRate(input.assignedContract.rate);
  const exactKobo = multiply(
    multiply(decimalRational(input.verifiedWeightKg, "verified weight"), decimalRational(input.actualDistanceKm, "actual second-mile distance")),
    normalizedRate,
  );
  return {
    runnerId: input.assignedContract.runnerId,
    contractId: input.assignedContract.id,
    verifiedWeightKg: input.verifiedWeightKg,
    actualDistanceKm: input.actualDistanceKm,
    normalizedRate,
    amountKobo: toKobo(ceilRational(exactKobo), "actual second-mile payout"),
  };
}

export interface MarginConfiguration {
  fixedKobo: number;
  bps: number;
}

export interface MarginAmount {
  fixedKobo: number;
  bpsKobo: number;
  totalKobo: number;
}

function margin(baseKobo: number, configuration: MarginConfiguration, label: string): MarginAmount {
  requireKobo(baseKobo, `${label} base`);
  requireKobo(configuration.fixedKobo, `${label} fixed margin`);
  requireBps(configuration.bps, `${label} margin bps`);
  const bpsKobo = ceilRational(rational(BigInt(baseKobo) * BigInt(configuration.bps), bpsDenominator));
  return {
    fixedKobo: configuration.fixedKobo,
    bpsKobo: toKobo(bpsKobo, `${label} bps margin`),
    totalKobo: toKobo(BigInt(configuration.fixedKobo) + bpsKobo, `${label} margin`),
  };
}

export interface StorageQuoteInput {
  bags: DeclaredBag[];
  dailyRentKobo: number;
  minimumKobo: number;
  usableVolumeCm3: number;
  margin: MarginConfiguration;
}

export interface StorageQuote {
  declaredBagVolumeCm3: number;
  baseKobo: number;
  marginKobo: number;
  totalKobo: number;
}

export const STORAGE_OVERSTAY_PERIOD_MS = 24 * 60 * 60 * 1000;

export interface StorageOverstayAssessmentInput extends StorageQuoteInput {
  periodStart: number;
  periodEnd: number;
}

export interface StorageOverstayAssessment extends StorageQuote {
  periodStart: number;
  periodEnd: number;
  amountKobo: number;
}

export function assessStorageOverstay(input: StorageOverstayAssessmentInput): StorageOverstayAssessment {
  if (!Number.isSafeInteger(input.periodStart) || !Number.isSafeInteger(input.periodEnd) || input.periodStart < 0) {
    throw new RangeError("overstay period timestamps must be non-negative safe integers");
  }
  if (input.periodEnd - input.periodStart !== STORAGE_OVERSTAY_PERIOD_MS) {
    throw new RangeError("each overstay assessment must cover exactly 24 hours");
  }
  const quote = quoteFirst24HoursStorage(input);
  return { ...quote, periodStart: input.periodStart, periodEnd: input.periodEnd, amountKobo: quote.totalKobo };
}

export function quoteFirst24HoursStorage(input: StorageQuoteInput): StorageQuote {
  if (input.bags.length === 0) throw new RangeError("storage quote requires at least one declared Bag");
  requireKobo(input.dailyRentKobo, "daily storage rent");
  requireKobo(input.minimumKobo, "minimum storage charge");
  requirePositiveFinite(input.usableVolumeCm3, "usable storage volume");
  let volume = rational(0n, 1n);
  for (const bag of input.bags) {
    requirePositiveInteger(bag.quantity, "declared Bag quantity");
    requirePositiveFinite(bag.category.lengthCm, "Bag length");
    requirePositiveFinite(bag.category.widthCm, "Bag width");
    requirePositiveFinite(bag.category.heightCm, "Bag height");
    const bagVolume = multiply(
      multiply(decimalRational(bag.category.lengthCm, "Bag length"), decimalRational(bag.category.widthCm, "Bag width")),
      decimalRational(bag.category.heightCm, "Bag height"),
    );
    volume = add(volume, scale(bagVolume, BigInt(bag.quantity)));
  }
  const proportionalRent = multiply(
    rational(BigInt(input.dailyRentKobo), 1n),
    divide(volume, decimalRational(input.usableVolumeCm3, "usable storage volume")),
  );
  const baseKobo = Math.max(input.minimumKobo, toKobo(ceilRational(proportionalRent), "proportional storage charge"));
  const appliedMargin = margin(baseKobo, input.margin, "storage");
  return {
    declaredBagVolumeCm3: Number(volume.numerator) / Number(volume.denominator),
    baseKobo,
    marginKobo: appliedMargin.totalKobo,
    totalKobo: toKobo(BigInt(baseKobo) + BigInt(appliedMargin.totalKobo), "storage total"),
  };
}

function validatedFloorRate(input: FloorRateInputs): number {
  requireNonnegativeFinite(input.distanceMeters, "route distance");
  requireNonnegativeFinite(input.estimatedDurationMs, "route duration");
  requireKobo(input.baseKobo, "Floor Rate base");
  requireKobo(input.perKilometerKobo, "Floor Rate per-kilometer rate");
  requireKobo(input.perMinuteKobo, "Floor Rate per-minute rate");
  const result = floorRate(input);
  requireKobo(result, "Floor Rate result");
  return result;
}

export interface CartFulfillmentQuoteInput {
  bags: DeclaredBag[];
  firstMile: { consignmentCount: number; fixedFeePerConsignmentKobo: number };
  sortationPerBagKobo: number;
  secondMile: Omit<SecondMileEstimateInput, "bags">;
  storage: Omit<StorageQuoteInput, "bags">;
  lastMileStandalone: FloorRateInputs;
  deliveryMargin: MarginConfiguration;
}

export interface CartFulfillmentChargeItemization {
  firstMileKobo: number;
  sortationKobo: number;
  secondMileKobo: number;
  storageKobo: number;
  lastMileStandaloneKobo: number;
  deliveryMarginKobo: number;
}

export interface CartFulfillmentQuote {
  charges: CartFulfillmentChargeItemization;
  totalKobo: number;
  secondMile: SecondMileEstimate;
  storage: StorageQuote;
}

export function quoteCartFulfillment(input: CartFulfillmentQuoteInput): CartFulfillmentQuote {
  if (!Number.isSafeInteger(input.firstMile.consignmentCount) || input.firstMile.consignmentCount < 0) {
    throw new RangeError("first-mile consignment count must be a non-negative safe integer");
  }
  requireKobo(input.firstMile.fixedFeePerConsignmentKobo, "first-mile consignment fee");
  requireKobo(input.sortationPerBagKobo, "sortation per-Bag charge");
  const bagCount = input.bags.reduce((sum, bag) => {
    requirePositiveInteger(bag.quantity, "declared Bag quantity");
    return sum + BigInt(bag.quantity);
  }, 0n);
  const secondMile = estimateSecondMile({ ...input.secondMile, bags: input.bags });
  const storage = quoteFirst24HoursStorage({ ...input.storage, bags: input.bags });
  const firstMileKobo = toKobo(BigInt(input.firstMile.consignmentCount) * BigInt(input.firstMile.fixedFeePerConsignmentKobo), "first-mile charges");
  const sortationKobo = toKobo(bagCount * BigInt(input.sortationPerBagKobo), "sortation charges");
  const lastMileStandaloneKobo = validatedFloorRate(input.lastMileStandalone);
  const subtotal = BigInt(firstMileKobo) + BigInt(sortationKobo) + BigInt(secondMile.amountKobo) +
    BigInt(storage.totalKobo) + BigInt(lastMileStandaloneKobo);
  const subtotalKobo = toKobo(subtotal, "fulfillment subtotal");
  const deliveryMarginKobo = margin(subtotalKobo, input.deliveryMargin, "delivery").totalKobo;
  return {
    charges: {
      firstMileKobo,
      sortationKobo,
      secondMileKobo: secondMile.amountKobo,
      storageKobo: storage.totalKobo,
      lastMileStandaloneKobo,
      deliveryMarginKobo,
    },
    totalKobo: toKobo(subtotal + BigInt(deliveryMarginKobo), "Cart fulfillment quote"),
    secondMile,
    storage,
  };
}

export interface CartQuoteSnapshot {
  cartId: string;
  quotedAt: number;
  charges: CartFulfillmentChargeItemization;
  totalKobo: number;
}

export function snapshotCartQuote(cartId: string, quote: CartFulfillmentQuote, quotedAt: number): CartQuoteSnapshot {
  if (cartId.length === 0) throw new Error("Cart Quote snapshot requires a Cart id");
  if (!Number.isSafeInteger(quotedAt) || quotedAt < 0) throw new RangeError("quotedAt must be a non-negative safe integer timestamp");
  return { cartId, quotedAt, charges: { ...quote.charges }, totalKobo: quote.totalKobo };
}

export interface LastMileRouteEconomicsInput {
  optimizedRoute: FloorRateInputs;
  groups: Array<{ deliveryGroupId: string; standaloneRoute: FloorRateInputs }>;
}

export interface LastMileRouteEconomics {
  runnerPayableKobo: number;
  customerChargesKobo: number;
  platformGainLossKobo: number;
  groupCharges: Array<{ deliveryGroupId: string; standaloneFloorRateKobo: number }>;
}

export function lastMileRouteEconomics(input: LastMileRouteEconomicsInput): LastMileRouteEconomics {
  if (input.groups.length === 0) throw new RangeError("last-mile route requires at least one Delivery Group");
  if (new Set(input.groups.map((group) => group.deliveryGroupId)).size !== input.groups.length) {
    throw new Error("last-mile route cannot contain a duplicate Delivery Group");
  }
  const groupCharges = input.groups.map((group) => ({
    deliveryGroupId: group.deliveryGroupId,
    standaloneFloorRateKobo: validatedFloorRate(group.standaloneRoute),
  }));
  const runnerPayableKobo = validatedFloorRate(input.optimizedRoute);
  const customerChargesKobo = toKobo(
    groupCharges.reduce((sum, group) => sum + BigInt(group.standaloneFloorRateKobo), 0n),
    "last-mile customer charges",
  );
  return {
    runnerPayableKobo,
    customerChargesKobo,
    platformGainLossKobo: toSignedKobo(BigInt(customerChargesKobo) - BigInt(runnerPayableKobo), "platform last-mile gain/loss"),
    groupCharges,
  };
}
