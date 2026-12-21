import type {
  AuctionFundingRequirement,
  BuyerCollection,
  CapabilityAdmission,
  LocationFix,
  MobilityVerification,
  MusterPointMeasurement,
  MusterPointReceipt,
  ParticipantCapability,
  ParticipantCapabilityHistory,
  ParticipantSelf,
  PickupLocation,
  ReservedGoodsClearance,
  Run,
  RunnerReferralCode,
  RunnerRiskAlert,
  RunnerTelemetry,
  ShopItemDictionaryEntry,
  ShopItemRecord,
  Store,
  StoreRevision,
  TransportMode,
  TripAuctionOffer,
} from "@market-runs/proto";
import { EDGE_URL, newId } from "./config";
import { ApiError, assertAuthenticatedWrite } from "./client";
import { clearSession, sessionHeaders, type AuthSession } from "./auth";
import { getActiveParticipant, participantHeaders } from "./participant";

async function adrRequest<T>(path: string, init?: RequestInit): Promise<T> {
  assertAuthenticatedWrite(init?.method);
  const authorization = sessionHeaders();
  const response = await fetch(`${EDGE_URL}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...authorization, ...participantHeaders(), ...(init?.headers ?? {}) },
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    if (response.status === 401 && authorization.authorization) void clearSession();
    throw new ApiError(response.status, String(body.error ?? "unknown"), String(body.message ?? response.statusText), body);
  }
  return body as T;
}

function callerId(): string {
  const participant = getActiveParticipant();
  if (!participant) throw new ApiError(401, "participant-required", "Sign in before continuing.");
  return participant.id;
}

export interface CapabilitySelection {
  participant: ParticipantSelf;
  session?: AuthSession;
}

export interface CapabilityHistory {
  capabilities: ParticipantCapability[];
  history: ParticipantCapabilityHistory[];
  mobility?: Pick<MobilityVerification, "transportMode" | "status" | "updatedAt"> & { revalidationDueAt: number | null };
}

export type ParticipantMobilityVerification = Pick<MobilityVerification, "participantId" | "transportMode" | "status" | "updatedAt"> & {
  submittedAt: number | null;
  revalidationDueAt: number | null;
};

export interface MobilitySubmissionInput {
  marketId: string;
  transportMode: TransportMode;
  evidenceRefs: string[];
}

async function submitMobility(input: MobilitySubmissionInput, kind: "evidence" | "revalidation"): Promise<ParticipantMobilityVerification> {
  const body = await adrRequest<{ mobilityVerification: ParticipantMobilityVerification }>(
    `/command/capabilities/${encodeURIComponent(callerId())}/mobility-verification/${kind}`,
    { method: "POST", body: JSON.stringify(input) },
  );
  const mobility = body.mobilityVerification;
  return {
    participantId: mobility.participantId,
    transportMode: mobility.transportMode,
    status: mobility.status,
    submittedAt: mobility.submittedAt ?? null,
    revalidationDueAt: mobility.revalidationDueAt ?? null,
    updatedAt: mobility.updatedAt,
  };
}

export function submitMobilityEvidence(input: MobilitySubmissionInput): Promise<ParticipantMobilityVerification> {
  return submitMobility(input, "evidence");
}

export function submitMobilityRevalidation(input: MobilitySubmissionInput): Promise<ParticipantMobilityVerification> {
  return submitMobility(input, "revalidation");
}

export function activateCapability(input: {
  capability: "buyer" | "seller" | "runner";
  marketId: string;
  runnerKind?: "internal" | "gig";
  transportMode?: TransportMode;
  internalRunnerPoolId?: string;
  referralCode?: string;
  referrerRunnerId?: string;
}): Promise<CapabilitySelection> {
  return adrRequest("/command/capabilities/activate", {
    method: "POST",
    body: JSON.stringify({ participantId: callerId(), ...input }),
  });
}

export function switchCapability(input: {
  from: "seller" | "runner";
  to: "seller" | "runner";
  marketId: string;
  internalRunnerPoolId: string;
}): Promise<CapabilitySelection> {
  return adrRequest("/command/capabilities/switch", {
    method: "POST",
    body: JSON.stringify({ participantId: callerId(), ...input }),
  });
}

export function getCapabilityHistory(participantId = callerId()): Promise<CapabilityHistory> {
  return adrRequest(`/command/capabilities/${encodeURIComponent(participantId)}/history`);
}

export async function issueRunnerReferralCode(marketId: string, participantId = callerId()): Promise<RunnerReferralCode> {
  const body = await adrRequest<{ referralCode: RunnerReferralCode }>(`/command/capabilities/${encodeURIComponent(participantId)}/referral-code`, {
    method: "POST", body: JSON.stringify({ marketId }),
  });
  return body.referralCode;
}

export async function getRunnerReferralCode(marketId: string, participantId = callerId()): Promise<RunnerReferralCode> {
  const body = await adrRequest<{ referralCode: RunnerReferralCode }>(`/command/capabilities/${encodeURIComponent(participantId)}/referral-code?marketId=${encodeURIComponent(marketId)}`);
  return body.referralCode;
}

export function registerGovernedStore(input: {
  storeId: string;
  market: string;
  name: string;
  pickupLocation: PickupLocation;
  shopItemDictionaryIds: string[];
}): Promise<{ store: Store }> {
  return adrRequest("/command", {
    method: "POST",
    body: JSON.stringify({
      type: "store.registered",
      ...input,
      exchangePoint: input.pickupLocation.address,
      sellerParticipantId: callerId(),
    }),
  });
}

export async function listShopItems(market: string): Promise<ShopItemRecord[]> {
  const body = await adrRequest<{ items: ShopItemRecord[] }>(`/markets/${encodeURIComponent(market)}/store/items`);
  return body.items;
}

export async function listShopItemDictionary(market: string, search = ""): Promise<ShopItemDictionaryEntry[]> {
  const query = new URLSearchParams(search ? { search } : {});
  const body = await adrRequest<{ items: ShopItemDictionaryEntry[] }>(`/markets/${encodeURIComponent(market)}/store/dictionary?${query}`);
  return body.items;
}

export async function ensureShopItemDictionaryEntry(market: string, name: string): Promise<ShopItemDictionaryEntry> {
  const body = await adrRequest<{ entry: ShopItemDictionaryEntry }>(`/markets/${encodeURIComponent(market)}/store/dictionary`, {
    method: "POST",
    body: JSON.stringify({ name }),
  });
  return body.entry;
}

export async function addShopItem(market: string, dictionaryId: string): Promise<ShopItemRecord> {
  const body = await adrRequest<{ item: ShopItemRecord }>(`/markets/${encodeURIComponent(market)}/store/items`, {
    method: "POST",
    body: JSON.stringify({ dictionaryId }),
  });
  return body.item;
}

export async function deactivateShopItem(market: string, itemId: string): Promise<ShopItemRecord> {
  const body = await adrRequest<{ item: ShopItemRecord }>(`/markets/${encodeURIComponent(market)}/store/items/${encodeURIComponent(itemId)}`, {
    method: "DELETE",
    body: "{}",
  });
  return body.item;
}

export async function listStoreRevisions(market: string): Promise<StoreRevision[]> {
  const body = await adrRequest<{ items: StoreRevision[] }>(`/markets/${encodeURIComponent(market)}/store/revisions`);
  return body.items;
}

export async function submitStoreRevision(market: string, input: { name: string; pickupLocation: PickupLocation }): Promise<StoreRevision> {
  const body = await adrRequest<{ revision: StoreRevision }>(`/markets/${encodeURIComponent(market)}/store/revisions`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return body.revision;
}

export async function listReservedGoodsClearances(market: string): Promise<ReservedGoodsClearance[]> {
  const body = await adrRequest<{ items: ReservedGoodsClearance[] }>(`/markets/${encodeURIComponent(market)}/store/clearances`);
  return body.items;
}

export async function submitClearanceEvidence(market: string, reservedGoodsId: string, evidenceRefs: string[]): Promise<ReservedGoodsClearance> {
  const body = await adrRequest<{ clearance: ReservedGoodsClearance }>(`/markets/${encodeURIComponent(market)}/store/clearances/${encodeURIComponent(reservedGoodsId)}/evidence`, {
    method: "POST",
    body: JSON.stringify({ evidenceRefs }),
  });
  return body.clearance;
}

export interface TripAuctionView {
  runId: string;
  auctionExpiresAt: number | null;
  proposedPriceKobo?: number;
  pendingSelection?: { offerId: string; funding: AuctionFundingRequirement } | null;
  standingInternalOption?: { deliveryPriceKobo: number; requiresBuyerSelection: true };
  offers: TripAuctionOffer[];
}

export function getTripAuction(runId: string): Promise<TripAuctionView> {
  return adrRequest(`/runs/${encodeURIComponent(runId)}/auction`);
}

export async function offerTripAuction(runId: string, deliveryPriceKobo: number): Promise<TripAuctionOffer> {
  const body = await adrRequest<{ offer: TripAuctionOffer }>(`/runs/${encodeURIComponent(runId)}/auction/offer`, {
    method: "POST",
    body: JSON.stringify({ offerId: newId("auction-offer"), runnerId: callerId(), deliveryPriceKobo }),
  });
  return body.offer;
}

export function selectTripAuctionOffer(runId: string, offerId: string, paymentRefs: string[]): Promise<{ selected: true; offerId: string; run: Run }> {
  return adrRequest(`/runs/${encodeURIComponent(runId)}/auction/select`, {
    method: "POST",
    body: JSON.stringify({ offerId, buyerId: callerId(), paymentRefs }),
  });
}

export function acceptMusterRun(runId: string): Promise<{ accepted: true; run: Run }> {
  return adrRequest(`/runs/${encodeURIComponent(runId)}/muster/accept`, {
    method: "POST",
    body: JSON.stringify({ runnerId: callerId() }),
  });
}

export function reportRunnerTelemetry(input: Omit<RunnerTelemetry, "runnerId" | "marketId"> & { marketId: string; runnerId?: string }): Promise<{ recorded: boolean; alerts: RunnerRiskAlert[] }> {
  return adrRequest(`/markets/${encodeURIComponent(input.marketId)}/runner/telemetry`, {
    method: "POST",
    body: JSON.stringify({ ...input, runnerId: input.runnerId ?? callerId() }),
  });
}

export interface MusterRunView {
  run?: Run;
  runId?: string;
  receipt: MusterPointReceipt;
  collection: BuyerCollection | null;
  measurements: MusterPointMeasurement[];
  measurementStatus: "recorded" | "measurement-pending";
}

export function getMusterRun(runId: string): Promise<MusterRunView> {
  return adrRequest(`/runs/${encodeURIComponent(runId)}/muster`);
}

export async function getRunnerRiskAlerts(runId: string): Promise<RunnerRiskAlert[]> {
  const body = await adrRequest<{ alerts: RunnerRiskAlert[] }>(`/runs/${encodeURIComponent(runId)}/risks`);
  return body.alerts;
}

export function capabilityState(capability: ParticipantCapability | undefined): { admission: CapabilityAdmission; suspended: boolean } {
  return { admission: capability?.admission ?? "not-requested", suspended: capability?.suspendedAt != null };
}

export function locationFromFix(location: LocationFix): PickupLocation["location"] {
  return { latitude: location.latitude, longitude: location.longitude };
}

export async function getRunnerMarketGeofence(market: string): Promise<{ latitude: number; longitude: number; radius: number } | null> {
  const body = await adrRequest<{ geo?: { center: { latitude: number; longitude: number }; radiusMeters: number } }>(`/markets/${encodeURIComponent(market)}/config`);
  return body.geo ? { ...body.geo.center, radius: body.geo.radiusMeters } : null;
}
