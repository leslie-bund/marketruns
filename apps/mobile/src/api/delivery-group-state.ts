import AsyncStorage from "@react-native-async-storage/async-storage";

export interface DeliveryGroupContinuation {
  deliveryGroupId: string;
  marketId: string;
}

const key = (buyerId: string) => `market-runs:latest-delivery-group:${buyerId}`;

export async function recordDeliveryGroupContinuation(buyerId: string, value: DeliveryGroupContinuation): Promise<void> {
  await AsyncStorage.setItem(key(buyerId), JSON.stringify(value)).catch(() => undefined);
}

export async function readDeliveryGroupContinuation(buyerId: string): Promise<DeliveryGroupContinuation | null> {
  const raw = await AsyncStorage.getItem(key(buyerId)).catch(() => null);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<DeliveryGroupContinuation>;
    return typeof value.deliveryGroupId === "string" && value.deliveryGroupId.length > 0 &&
      typeof value.marketId === "string" && value.marketId.length > 0
      ? { deliveryGroupId: value.deliveryGroupId, marketId: value.marketId }
      : null;
  } catch {
    return null;
  }
}
