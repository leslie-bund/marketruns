export type BuyerFulfillmentStatus =
  | "confirmed"
  | "being-prepared"
  | "ready-for-collection"
  | "out-for-delivery"
  | "delayed"
  | "completed";

export interface BuyerFulfillmentProjection {
  deliveryGroupId: string;
  status: BuyerFulfillmentStatus;
  destination: {
    kind: "collection" | "home";
    label: string;
    instructions: string;
  };
  charges: {
    goodsKobo: number;
    deliveryKobo: number;
    totalKobo: number;
    outstandingDemurrageKobo: number;
  };
  etaRange: { earliestAt: number; latestAt: number } | null;
  collectionAvailableFrom: number | null;
  prepaidStorageEndsAt: number | null;
  actionRequired: "none" | "collect" | "pay-demurrage" | "await-triage";
  updatedAt: number;
}

export function projectBuyerFulfillment(input: {
  id: string;
  status: BuyerFulfillmentStatus;
  destination: BuyerFulfillmentProjection["destination"];
  goodsKobo: number;
  deliveryKobo: number;
  outstandingDemurrageKobo?: number;
  etaRange?: { earliestAt: number; latestAt: number } | null;
  collectionAvailableFrom?: number | null;
  prepaidStorageEndsAt?: number | null;
  actionRequired?: BuyerFulfillmentProjection["actionRequired"];
  updatedAt: number;
}): BuyerFulfillmentProjection {
  const outstandingDemurrageKobo = input.outstandingDemurrageKobo ?? 0;
  return {
    deliveryGroupId: input.id,
    status: input.status,
    destination: {
      kind: input.destination.kind,
      label: input.destination.label,
      instructions: input.destination.instructions,
    },
    charges: {
      goodsKobo: input.goodsKobo,
      deliveryKobo: input.deliveryKobo,
      totalKobo: input.goodsKobo + input.deliveryKobo,
      outstandingDemurrageKobo,
    },
    etaRange: input.etaRange ?? null,
    collectionAvailableFrom: input.collectionAvailableFrom ?? null,
    prepaidStorageEndsAt: input.prepaidStorageEndsAt ?? null,
    actionRequired: input.actionRequired ?? (outstandingDemurrageKobo > 0 ? "pay-demurrage" : "none"),
    updatedAt: input.updatedAt,
  };
}
