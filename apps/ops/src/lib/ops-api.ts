import type { CalibratedScale, CapabilityKind, InternalRunnerApplication, MarketConfig, MarketMusterPolicy, MobilityVerification, OpsMarket, OpsStore, PickupLocation, PlatformDeliveryPayable, PoolAccountResolution, PoolSettlementAccount, RecoveryAction, RiderAssociation, RunnerPool, ShopItem, StoreRevision, TransportMode, TransportVerificationPolicy } from "./types";

export type { OpsMarket, ShopItemDictionaryEntry } from "./types";

export interface OpsUser {
  id: string;
  email: string;
  name: string;
  role: "viewer" | "operator" | "finance" | "admin";
  mustChangePassword: boolean;
}

export class OpsApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "OpsApiError";
    this.status = status;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: {
      accept: "application/json",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
  });
  const data = await response.json().catch(() => null) as { message?: string; error?: string } | null;
  if (!response.ok) {
    throw new OpsApiError(response.status, data?.message ?? data?.error ?? `Request failed (${response.status})`);
  }
  return data as T;
}

function post<T>(path: string, body: unknown = {}): Promise<T> {
  return request<T>(path, { method: "POST", body: JSON.stringify(body) });
}

function put<T>(path: string, body: unknown = {}): Promise<T> {
  return request<T>(path, { method: "PUT", body: JSON.stringify(body) });
}

function patch<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: "PATCH", body: JSON.stringify(body) });
}

function remove<T>(path: string): Promise<T> {
  return request<T>(path, { method: "DELETE" });
}

const id = (value: string) => encodeURIComponent(value);

export async function getSession(): Promise<OpsUser | null> {
  const data = await request<{ user?: OpsUser } | null>("/ops/auth/get-session");
  return data?.user ?? null;
}

export async function signIn(email: string, password: string): Promise<void> {
  await request("/ops/auth/sign-in/email", { method: "POST", body: JSON.stringify({ email, password }) });
}

export async function sendMagicLink(email: string): Promise<void> {
  await request("/ops/auth/sign-in/magic-link", { method: "POST", body: JSON.stringify({ email, callbackURL: "/" }) });
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  await request("/ops/auth/change-password", {
    method: "POST",
    body: JSON.stringify({ currentPassword, newPassword, revokeOtherSessions: true }),
  });
}

export async function signOut(): Promise<void> {
  await request("/ops/auth/sign-out", { method: "POST", body: JSON.stringify({}) });
}

export interface OpsAccount extends OpsUser {
  emailVerified: boolean;
  createdAt: string;
}

export async function listOpsUsers(): Promise<{ users: OpsAccount[]; total: number }> {
  return request("/ops/auth/admin/list-users?limit=200&sortBy=createdAt&sortDirection=asc");
}

export async function inviteOpsUser(input: { email: string; name: string; role: OpsUser["role"] }): Promise<void> {
  await post("/ops/auth/admin/create-user", input);
  await sendMagicLink(input.email);
}

export async function setOpsUserRole(userId: string, role: OpsUser["role"]): Promise<void> {
  await post("/ops/auth/admin/set-role", { userId, role });
}

export async function revokeOpsUserSessions(userId: string): Promise<void> {
  await post("/ops/auth/admin/revoke-user-sessions", { userId });
}

export async function listMarkets(): Promise<OpsMarket[]> {
  const data = await request<{ markets: OpsMarket[] }>("/ops/api/markets");
  return data.markets;
}

export interface CreateMarketInput {
  name: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
}

export async function createMarket(input: CreateMarketInput): Promise<void> {
  await post("/ops/api/markets", {
    name: input.name,
    closeAt: Date.now() + 8 * 60 * 60 * 1000,
    estTripMs: 20 * 60 * 1000,
    bufferMs: 5 * 60 * 1000,
    floorRate: {
      distanceMeters: 3_000,
      estimatedDurationMs: 20 * 60 * 1000,
      baseKobo: 100_000,
      perKilometerKobo: 20_000,
      perMinuteKobo: 500,
    },
    settlement: { goodsCommissionBps: 1_000, deliveryMarginKobo: 10_000 },
    geo: {
      center: { latitude: input.latitude, longitude: input.longitude },
      radiusMeters: input.radiusMeters,
      exchangePoints: [],
      musterPoints: [],
    },
  });
}

export async function updateMarket(market: string, input: { name?: string; active?: boolean }): Promise<void> {
  await patch(`/ops/api/markets/${id(market)}`, input);
}

export async function updateMarketConfig(market: string, config: MarketConfig): Promise<void> {
  await post(`/ops/api/markets/${id(market)}/config`, { ...config, opsConfigured: true });
}

export async function createShopItemDictionaryEntry(name: string): Promise<void> {
  await post("/ops/api/admin/shop-item-dictionary", { name });
}

export async function updateShopItemDictionaryEntry(entryId: string, input: { name?: string; active?: boolean; reviewed?: boolean }): Promise<void> {
  await patch(`/ops/api/admin/shop-item-dictionary/${id(entryId)}`, input);
}

export async function mergeShopItemDictionaryEntries(entryId: string, targetId: string): Promise<void> {
  await post(`/ops/api/admin/shop-item-dictionary/${id(entryId)}/merge`, { targetId });
}

export interface SettleRunInput {
  mode: "completed" | "aborted" | "disputed";
  ambiguous?: boolean;
  requestedPlatformLossKobo?: number;
  reason?: string;
}

export async function settleRun(runId: string, input: SettleRunInput): Promise<void> {
  await post(`/ops/api/runs/${id(runId)}/settle`, input);
}

export async function redriveSettlement(settlementId: string): Promise<void> {
  await post(`/ops/api/admin/settlements/${id(settlementId)}/redrive`);
}

export async function replayDispatch(dispatchId: string): Promise<void> {
  await post(`/ops/api/admin/payments/${id(dispatchId)}/replay`);
}

export async function syncDispatch(dispatchId: string): Promise<void> {
  await post(`/ops/api/admin/payments/${id(dispatchId)}/sync`);
}

export interface ResolveRefundInput {
  action: "accept-provider" | "complete-manual" | "allow-retry";
  status?: "processing" | "completed";
  providerRef?: string;
  evidenceRef: string;
  note: string;
}

export async function resolveRefund(refundId: string, input: ResolveRefundInput): Promise<void> {
  await post(`/ops/api/admin/refunds/${id(refundId)}/resolution`, input);
}

export async function executeRecoveryAction(action: RecoveryAction): Promise<void> {
  if (action.type === "replay-dispatch") return replayDispatch(action.targetId);
  if (action.type === "sync-dispatch") return syncDispatch(action.targetId);
  if (action.type === "redrive-settlement") return redriveSettlement(action.targetId);
  throw new Error("Refund resolution requires evidence and a note.");
}

export interface CreateStoreInput {
  marketId: string;
  sellerId: string;
  name: string;
  exchangePoint: string;
  pickupLocation?: PickupLocation;
}

export async function createStore(input: CreateStoreInput): Promise<void> {
  await post("/ops/api/stores", input);
}

export async function updateStore(store: string, input: Partial<CreateStoreInput>): Promise<OpsStore> {
  const data = await patch<{ store: OpsStore }>(`/ops/api/stores/${id(store)}`, input);
  return data.store;
}

export async function deleteStore(store: string): Promise<void> {
  await remove(`/ops/api/stores/${id(store)}`);
}

export async function createShopItem(store: string, input: { dictionaryId: string; active: boolean }): Promise<void> {
  await post(`/ops/api/stores/${id(store)}/items`, input);
}

export async function updateShopItem(store: string, item: string, input: Partial<Pick<ShopItem, "dictionaryId" | "active">>): Promise<void> {
  await patch(`/ops/api/stores/${id(store)}/items/${id(item)}`, input);
}

export async function deleteShopItem(store: string, item: string): Promise<void> {
  await remove(`/ops/api/stores/${id(store)}/items/${id(item)}`);
}

export interface CreateRunnerPoolInput {
  marketId: string;
  name: string;
  active: boolean;
  riderAssociationId: string;
  approvalEvidenceRef: string;
  approvalNote: string;
}

export async function createRunnerPool(input: CreateRunnerPoolInput): Promise<void> {
  await post("/ops/api/runner-pools", input);
}

export async function updateRunnerPool(pool: string, input: Partial<{ marketId: string; name: string; active: boolean }>): Promise<RunnerPool> {
  const data = await patch<{ pool: RunnerPool }>(`/ops/api/runner-pools/${id(pool)}`, input);
  return data.pool;
}

export async function deleteRunnerPool(pool: string): Promise<void> {
  await remove(`/ops/api/runner-pools/${id(pool)}`);
}

export async function addRunner(pool: string, runner: string): Promise<void> {
  await request(`/ops/api/runner-pools/${id(pool)}/members/${id(runner)}`, { method: "PUT", body: JSON.stringify({}) });
}

export async function removeRunner(pool: string, runner: string): Promise<void> {
  await remove(`/ops/api/runner-pools/${id(pool)}/members/${id(runner)}`);
}

export async function decideDeviceReset(resetId: string, decision: "approved" | "rejected", revokeSessions: boolean): Promise<void> {
  await post(`/ops/api/device-resets/${id(resetId)}/decision`, { decision, revokeSessions });
}

export interface RiderAssociationInput {
  legalName: string;
  contractRef: string;
  contactName: string;
  contactPhone: string;
  contactEmail?: string;
  status: RiderAssociation["status"];
}

export async function createRiderAssociation(input: RiderAssociationInput): Promise<RiderAssociation> {
  const data = await post<{ association: RiderAssociation }>("/ops/api/rider-associations", input);
  return data.association;
}

export async function updateRiderAssociation(associationId: string, input: Partial<RiderAssociationInput>): Promise<RiderAssociation> {
  const data = await patch<{ association: RiderAssociation }>(`/ops/api/rider-associations/${id(associationId)}`, input);
  return data.association;
}

export async function endRiderAssociation(associationId: string): Promise<void> {
  await remove(`/ops/api/rider-associations/${id(associationId)}`);
}

export async function reviewInternalRunnerApplication(applicationId: string, input: { status: "approved" | "rejected"; reviewNote?: string }): Promise<InternalRunnerApplication> {
  const data = await post<{ application: InternalRunnerApplication }>(`/ops/api/internal-runner-applications/${id(applicationId)}/review`, input);
  return data.application;
}

export async function reviewCapabilityAdmission(participantId: string, capability: CapabilityKind, input: { admission: "admitted" | "rejected"; marketId?: string; reason?: string }): Promise<void> {
  await post(`/ops/api/participant-capabilities/${id(participantId)}/capabilities/${capability}/admission`, input);
}

export async function updateTransportVerificationPolicy(marketId: string, transportMode: TransportMode, requiresMobilityVerification: boolean): Promise<TransportVerificationPolicy> {
  const data = await put<{ policy: TransportVerificationPolicy }>(`/ops/api/transport-verification-policies/${id(marketId)}/${transportMode}`, { requiresMobilityVerification });
  return data.policy;
}

export async function resolvePoolSettlementAccount(poolId: string, input: { bankCode: string; accountNumber: string }): Promise<PoolAccountResolution> {
  const data = await post<{ resolution: PoolAccountResolution }>(`/ops/api/runner-pools/${id(poolId)}/settlement-account/resolve`, input);
  return data.resolution;
}

export async function savePoolSettlementAccount(poolId: string, input: { bankCode: string; accountNumber: string }): Promise<PoolSettlementAccount> {
  const data = await put<{ account: PoolSettlementAccount }>(`/ops/api/runner-pools/${id(poolId)}/settlement-account`, input);
  return data.account;
}

export async function setCapabilitySuspension(participantId: string, capability: CapabilityKind, reason?: string): Promise<void> {
  await post(`/ops/api/participant-capabilities/${id(participantId)}/capabilities/${capability}/${reason === undefined ? "restoration" : "suspension"}`, reason === undefined ? {} : { reason });
}

export interface MobilityReviewInput {
  transportMode: MobilityVerification["transportMode"];
  status: "approved" | "rejected" | "revoked";
  evidenceRefs: string[];
  revalidationDueAt?: number;
}

export async function reviewMobility(participantId: string, input: MobilityReviewInput): Promise<void> {
  await post(`/ops/api/participant-capabilities/${id(participantId)}/mobility-verification`, input);
}

export async function setSellerSuspension(participantId: string, reason?: string): Promise<void> {
  const path = `/ops/api/admin/sellers/${id(participantId)}/suspension`;
  if (reason === undefined) await remove(path);
  else await post(path, { reason });
}

export async function reviewStoreRevision(revisionId: string, decision: "approved" | "rejected", note?: string): Promise<void> {
  await post(`/ops/api/admin/store-revisions/${id(revisionId)}/${decision === "approved" ? "approve" : "reject"}`, note ? { note } : {});
}

export interface ReservedGoodsInput {
  name: string;
  description: string;
  evidenceRequirements: string[];
}

export async function createReservedGoods(input: ReservedGoodsInput): Promise<void> {
  await post("/ops/api/admin/reserved-goods", input);
}

export async function updateReservedGoods(goodsId: string, input: Partial<ReservedGoodsInput & { active: boolean }>): Promise<void> {
  await patch(`/ops/api/admin/reserved-goods/${id(goodsId)}`, input);
}

export async function createReservedGoodsMapping(input: { reservedGoodsId: string; name: string }): Promise<void> {
  await post("/ops/api/admin/reserved-goods-mappings", input);
}

export async function updateReservedGoodsMapping(mappingId: string, input: { reservedGoodsId?: string; name?: string }): Promise<void> {
  await patch(`/ops/api/admin/reserved-goods-mappings/${id(mappingId)}`, input);
}

export async function deleteReservedGoodsMapping(mappingId: string): Promise<void> {
  await remove(`/ops/api/admin/reserved-goods-mappings/${id(mappingId)}`);
}

export async function reviewReservedGoodsClearance(clearanceId: string, input: { status: "approved" | "rejected"; revalidationDueAt?: number; note?: string }): Promise<void> {
  await post(`/ops/api/admin/reserved-goods-clearances/${id(clearanceId)}/review`, input);
}

export async function revalidateReservedGoodsClearance(clearanceId: string, revalidationDueAt: number): Promise<void> {
  await post(`/ops/api/admin/reserved-goods-clearances/${id(clearanceId)}/revalidation`, { revalidationDueAt });
}

export async function revokeReservedGoodsClearance(clearanceId: string, reason: string): Promise<void> {
  await post(`/ops/api/admin/reserved-goods-clearances/${id(clearanceId)}/revoke`, { reason });
}

export async function updateMusterPolicy(marketId: string, input: Pick<MarketMusterPolicy, "defaultChargePolicy" | "gigRunnersEligible">): Promise<void> {
  await put(`/ops/api/admin/muster/markets/${id(marketId)}/policy`, input);
}

export interface MusterPointInput {
  marketId: string;
  name: string;
  location: { latitude: number; longitude: number };
  partnerName: string;
  partnerContactName: string;
  partnerContactPhone: string;
  partnerContactEmail?: string;
  collectionInstructions: string;
  chargePolicyOverride?: "buyer" | "platform" | null;
}

export async function createMusterPoint(input: MusterPointInput): Promise<void> {
  await post("/ops/api/admin/muster/points", input);
}

export async function updateMusterPoint(pointId: string, input: Partial<Omit<MusterPointInput, "marketId"> & { active: boolean }>): Promise<void> {
  await patch(`/ops/api/admin/muster/points/${id(pointId)}`, input);
}

export async function deactivateMusterPoint(pointId: string): Promise<void> {
  await remove(`/ops/api/admin/muster/points/${id(pointId)}`);
}

export async function setMusterPointStaff(pointId: string, operatorId: string, active: boolean): Promise<void> {
  const path = `/ops/api/admin/muster/points/${id(pointId)}/staff/${id(operatorId)}`;
  if (active) await put(path);
  else await remove(path);
}

export async function createCalibratedScale(pointId: string, input: { assetTag: string; evidenceRefs: string[]; validUntil: number }): Promise<void> {
  await post(`/ops/api/admin/muster/points/${id(pointId)}/scales`, input);
}

export async function revalidateScale(scaleId: string, input: { evidenceRefs: string[]; validUntil: number }): Promise<void> {
  await post(`/ops/api/admin/muster/scales/${id(scaleId)}/calibrations`, input);
}

export async function setScaleActive(scaleId: string, active: boolean): Promise<CalibratedScale> {
  const data = await patch<{ scale: CalibratedScale }>(`/ops/api/admin/muster/scales/${id(scaleId)}`, { active });
  return data.scale;
}

export interface MeasurementInput {
  measurementId: string;
  packages: Array<{ packageId: string; actualWeightKg: number; dimensions?: { lengthCm: number; widthCm: number; heightCm: number }; notes?: string }>;
  totalActualWeightKg: number;
  scaleId: string;
  scaleDisplayCaptureRefs: string[];
  notes?: string;
}

export async function recordMeasurement(runId: string, input: MeasurementInput): Promise<void> {
  await post(`/ops/api/admin/muster/runs/${id(runId)}/measurements`, input);
}

export interface CustodyExceptionInput {
  event: "receipt" | "collection";
  pointId: string;
  challengeId: string;
  challenge: string;
  photoCaptureRef: string;
  reason: string;
  collectedByParticipantId?: string;
  designatedReceiverName?: string;
}

export async function recordCustodyException(runId: string, input: CustodyExceptionInput): Promise<void> {
  await post(`/ops/api/admin/muster/runs/${id(runId)}/custody-exception`, input);
}

export async function resolvePlatformDeliveryPayable(payableId: string, input: { externalReference: string; evidenceRef: string; note: string }): Promise<PlatformDeliveryPayable> {
  const data = await post<{ payable: PlatformDeliveryPayable }>(`/ops/api/admin/platform-delivery-payables/${id(payableId)}/resolution`, input);
  return data.payable;
}

export type { StoreRevision };

export interface BiometricDiagnosticScore {
  score: number;
  threshold: number;
  scoreMinusThreshold: number;
  outcome: "pass" | "fail";
}
export interface BiometricDiagnosticSession {
  id: string;
  participantId: string;
  requestedBy: string;
  status: "awaiting" | "processing" | "complete" | "failed" | "expired";
  operation: "sign-in" | "recovery" | null;
  outcome: "face-passed" | "face-mismatch" | "liveness-failed" | "diagnostic-error" | null;
  requestId: string | null;
  modelVersion: string | null;
  liveness: (BiometricDiagnosticScore & { reason: string | null }) | null;
  faceMatch: (BiometricDiagnosticScore & { similarityBucket: "low" | "medium" | "high" }) | null;
  error: string | null;
  imagesAvailable: boolean;
  imagesExpireAt: number | null;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  completedAt: number | null;
  metadataExpiresAt: number;
}

export async function listBiometricDiagnostics(): Promise<BiometricDiagnosticSession[]> {
  const data = await request<{ sessions: BiometricDiagnosticSession[] }>("/ops/api/admin/biometric-diagnostics");
  return data.sessions;
}
export async function createBiometricDiagnostic(participantId: string): Promise<BiometricDiagnosticSession> {
  const data = await post<{ session: BiometricDiagnosticSession }>("/ops/api/admin/biometric-diagnostics", { participantId, consentConfirmed: true });
  return data.session;
}
export async function deleteBiometricDiagnosticImages(sessionId: string): Promise<void> {
  await remove(`/ops/api/admin/biometric-diagnostics/${id(sessionId)}/artifacts`);
}
export function biometricDiagnosticArtifactUrl(sessionId: string, artifact: "enrollment-source" | "authentication-source" | "enrollment-arcface" | "authentication-arcface" | "authentication-liveness"): string {
  return `/ops/api/admin/biometric-diagnostics/${id(sessionId)}/artifacts/${artifact}`;
}
