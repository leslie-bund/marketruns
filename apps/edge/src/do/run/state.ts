/**
 * RunDO state shapes. Live trip state only; at close the settlement and the
 * final snapshot leave through the archive queue, then DO storage is deleted
 * (ADR-0010).
 */

import type {
  HandoffType,
  LocationFix,
  Run,
  RunRecipientSnapshot,
  RunnerKind,
  RunnerRiskAlert,
} from "@market-runs/proto";

export interface InternalHandoff {
  id: string;
  type: HandoffType;
  /** Canonical pickup Store identity; legacy handoffs fall back to exchangePointId. */
  storeId?: string;
  exchangePointId: string;
  counterparty: string;
  status: "pending" | "confirmed";
  requestedAt: number;
  photoCaptureRef?: string;
  photoCapturedAt?: number;
  scannedAt?: number;
  codeVerifiedAt?: number;
  failedCodeAttempts?: number;
  autoConfirmed?: boolean;
  confirmedAt?: number;
  confirmedBy?: string;
}

export interface SettlementConfig {
  goodsCommissionBps: number;
  deliveryMarginKobo: number;
}

export interface RunState {
  run?: Run;
  /** Per-seller/store goods totals for the settlement function. */
  legs: Array<{ sellerId: string; amountKobo: number; storeId?: string }>;
  settlementConfig?: SettlementConfig;
  /** Durable identities carried to settlement.released and run.retired. */
  buyerId?: string;
  runnerId?: string | null;
  startedAt?: number;
  storeIds?: string[];
  /** Seller participants resolved from accepted products; legacy store-only runs omit it. */
  sellerParticipantIds?: string[];
  handoffs: InternalHandoff[];
  /** Only keyed digests and issuance metadata are persisted; plaintext codes never enter DO storage. */
  deliveryCodeHash?: string;
  deliveryCodeIssuedAt?: number;
  deliveryCodeExpiresAt?: number;
  finalDeliveryAt?: number;
  settlementReleased: boolean;
  disputed: boolean;
  /** Who raised the dispute (header-resolved at the edge, ADR-0015), when known. */
  disputeRaisedByParticipantId?: string;
  /**
   * Correlation id of the checkout request that seeded this run (x-request-id,
   * forwarded by the CartDO). Carried onto the settlement/dispatch queue
   * messages so a timer-driven close still joins the checkout's trace.
   */
  requestId?: string;
  /** The dispute's stated reason, kept for the retirement snapshot's dispute context. */
  disputeReason?: string;
  /**
   * Evidence gathered at dispute time (ADR-0007): every handoff photo ref on
   * the run plus any refs the raiser attached. Carried to the archive on
   * run.retired so the disputes table's evidence_refs can be written from it.
   */
  disputeEvidenceRefs?: string[];
  /** Session-claimed runs keep enforcing a fresh fix during timer-driven auto-confirm. */
  locationRequired?: boolean;
  /** Actual confirmed hold across initial checkout and any auction top-ups. */
  buyerHoldKobo?: number;
  proposedDeliveryPriceKobo?: number;
  initialPaymentRefs?: string[];
  auctionTopUps?: Record<string, number>;
  pendingAuctionOfferId?: string;
  platformDeliveryPayableCreatedAt?: number;
  recipient?: RunRecipientSnapshot;
  runnerKind?: RunnerKind;
  runnerPoolId?: string;
  runnerTelemetry?: {
    location?: LocationFix;
    heartbeatAt: number;
    batteryLevel: number;
    batteryObservedAt: number;
  };
  runnerRiskSnapshot?: { present: boolean; batteryPercent?: number | null };
  riskAlerts?: RunnerRiskAlert[];
  musterReceiptChallengeIssuedAt?: number;
  /** Deterministic-time seam: epoch offset added to Date.now(). 0 in production. */
  timeOffsetMs?: number;
}
