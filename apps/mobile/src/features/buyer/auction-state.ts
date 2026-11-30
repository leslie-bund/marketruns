import type { AuctionFundingRequirement, TripAuctionOffer } from "@market-runs/proto";

export interface PendingAuctionSelection {
  offerId: string;
  funding: AuctionFundingRequirement;
}

export function auctionTopUpKobo(selectedPriceKobo: number, proposedOrHeldDeliveryKobo: number): number {
  return Math.max(0, selectedPriceKobo - proposedOrHeldDeliveryKobo);
}

export function recoverPendingAuctionSelection(view: {
  pendingSelection?: PendingAuctionSelection | null;
  offers: ReadonlyArray<Pick<TripAuctionOffer, "id" | "deliveryPriceKobo">>;
} | null | undefined): PendingAuctionSelection | null {
  const candidate = view?.pendingSelection;
  if (!candidate || typeof candidate.offerId !== "string" || !candidate.funding || typeof candidate.funding !== "object") return null;
  const funding = candidate.funding;
  const offer = view?.offers.find((offer) => offer.id === candidate.offerId);
  const amounts = [funding.selectedPriceKobo, funding.heldDeliveryKobo, funding.requiredTopUpKobo, funding.overHoldKobo];
  if (!offer || !amounts.every((amount) => Number.isSafeInteger(amount) && amount >= 0) ||
    funding.requiredTopUpKobo !== Math.max(0, funding.selectedPriceKobo - funding.heldDeliveryKobo) ||
    funding.overHoldKobo !== Math.max(0, funding.heldDeliveryKobo - funding.selectedPriceKobo) ||
    funding.selectedPriceKobo !== offer.deliveryPriceKobo) return null;
  return { offerId: candidate.offerId, funding };
}
