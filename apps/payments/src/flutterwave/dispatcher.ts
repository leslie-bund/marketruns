import { z } from "zod";
import type {
  DispatchTransferRequest,
  DispatchTransferResult,
  PaymentDispatcher,
  TransferStatusLookup,
} from "../dispatcher.js";
import { RECIPIENT_UNRESOLVED, resolveRunRecipientSnapshot, type RecipientResolver } from "../recipients.js";
import { providerReferenceFor } from "../provider-reference.js";
import type { FlutterwaveConfig } from "./config.js";

/**
 * Flutterwave Transfers v3 dispatcher (vendor quarantine — ADR-0009).
 *
 * API shape (developer.flutterwave.com, v3 reference, verified against the
 * current docs):
 *   POST {base}/v3/transfers
 *     Authorization: Bearer <secret key>   (test keys hit the same host)
 *     { account_bank, account_number, amount (NAIRA, decimal), currency:
 *       "NGN", narration, reference, callback_url?, debit_currency: "NGN" }
 *   → envelope { status: "success", data: { id, status, reference, … } }
 *   GET {base}/v3/transfers/:id            — poll one transfer
 *   GET {base}/v3/transfers?reference=<r>  — look a transfer up by our reference
 *   POST {base}/v3/transfers/:id/retries   — retry an existing FAILED transfer (ops replay)
 *
 * Status mapping (honest — acceptance is not settlement):
 *   provider NEW        → queued    (accepted, not yet on the rails)
 *   provider PENDING    → sent      (in-flight; completion unconfirmed)
 *   provider SUCCESSFUL → completed (settled at the destination account)
 *   provider FAILED     → failed    (complete_message carries the reason)
 *
 * Idempotency: the local per-leg idempotencyKey remains canonical, but it is
 * longer than the provider's 64-character `reference` cap. The dispatcher
 * sends a deterministic short alias (`mr_` + 192 bits of SHA-256, ADR-0024
 * amendment) and the dispatch row persists the alias. The provider rejects
 * duplicate aliases ("Payout with this ref already exists"), and we then
 * resolve the ORIGINAL transfer by alias and report its real status —
 * provider-level retries collapse instead of double-paying.
 *
 * Test-mode transfer accelerator (LOCAL DEV ONLY, `FLUTTERWAVE_TEST_MODE`):
 * mock transfers sit PENDING ~10 min by default; a reference ending
 * `_PMCKDU_1` forces SUCCESSFUL in ~1 min (provider-documented). Under test
 * mode we append that suffix to the outgoing alias and strip it from every
 * reference that comes BACK (webhook parse, duplicate-collapse lookup) so
 * dispatch rows still match on the bare alias. NEVER enable in production.
 * The provider also documents a failure variant (`_PMCK_ST_FDU_1`) for failure
 * drills — deliberately NOT wired here; drills append it manually.
 *
 * Amounts: kobo → naira happens HERE and nowhere upstream (the provider takes
 * decimal naira). Payout rails limits (Flutterwave support docs, NGN bank
 * payouts): minimum ₦100, maximum ₦1,000,000 per transfer — legs outside the
 * band fail honestly (visible in ops, replayable) instead of being silently
 * clamped, because clamping would be a money decision (ADR-0007 forbids).
 */

const KOBO_PER_NAIRA = 100;
/** ₦100 — Flutterwave's documented minimum NGN bank payout. */
export const MIN_PAYOUT_KOBO = 100 * KOBO_PER_NAIRA;
/** ₦1,000,000 — Flutterwave's documented per-transfer NGN bank payout cap. */
export const MAX_PAYOUT_KOBO = 1_000_000 * KOBO_PER_NAIRA;

/** The provider's mock-mode success accelerator suffix (test mode only — see the module header). */
export const TEST_MODE_SUCCESS_SUFFIX = "_PMCKDU_1";

/** The provider's mock-mode failure suffix — for MANUAL failure drills only; never sent by this dispatcher. */
export const TEST_MODE_FAILURE_SUFFIX = "_PMCK_ST_FDU_1";

/** The reference sent to the provider: the short alias, suffixed only under test mode. */
export function outboundReference(providerReference: string, testMode: boolean): string {
  return testMode ? `${providerReference}${TEST_MODE_SUCCESS_SUFFIX}` : providerReference;
}

/** Map an inbound provider reference back to the bare alias (strips the test-mode suffix, test mode only). */
export function inboundReference(reference: string, testMode: boolean): string {
  return testMode && reference.endsWith(TEST_MODE_SUCCESS_SUFFIX)
    ? reference.slice(0, -TEST_MODE_SUCCESS_SUFFIX.length)
    : reference;
}

/** providerRef prefix: `flw:<numeric transfer id>` (cf. the stub's `stub:<sha>`). */
export const PROVIDER_REF_PREFIX = "flw:";

const TransferDataSchema = z.object({
  id: z.union([z.number(), z.string()]),
  status: z.string().optional(),
  reference: z.string().optional(),
  amount: z.union([z.number(), z.string()]).optional(),
  complete_message: z.string().nullable().optional(),
});

const EnvelopeSchema = z.object({
  status: z.string(),
  message: z.string().optional(),
  data: z.unknown().nullable().optional(),
});

const TransferListEnvelopeSchema = z.object({
  status: z.string(),
  message: z.string().optional(),
  data: z.array(z.unknown()).nullable().optional(),
});

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Map a provider transfer object onto our dispatch status vocabulary. */
export function mapProviderTransfer(data: {
  id: number | string;
  status?: string | undefined;
  complete_message?: string | null | undefined;
}): DispatchTransferResult {
  const providerRef = `${PROVIDER_REF_PREFIX}${String(data.id)}`;
  switch ((data.status ?? "").toUpperCase()) {
    case "SUCCESSFUL":
      return { status: "completed", providerRef };
    case "FAILED":
      return {
        status: "failed",
        providerRef,
        failureReason: data.complete_message?.trim() || "provider reported the transfer failed",
        // A provider-terminal FAILED is not something a queue retry can undo.
        retryable: false,
      };
    case "PENDING":
      return { status: "sent", providerRef };
    case "NEW":
      return { status: "queued", providerRef };
    default:
      // An unrecognized provider state after a successful create means the
      // transfer was accepted but its state is unknown — treat as queued and
      // let webhook/sync converge it rather than guessing terminal.
      return { status: "queued", providerRef };
  }
}

export class FlutterwaveDispatcher implements PaymentDispatcher, TransferStatusLookup {
  private readonly fetchImpl: FetchLike;

  constructor(
    private readonly config: FlutterwaveConfig,
    private readonly recipients: RecipientResolver,
    fetchImpl?: FetchLike,
  ) {
    this.fetchImpl = fetchImpl ?? ((input, init) => fetch(input, init));
  }

  async dispatchTransfer(request: DispatchTransferRequest): Promise<DispatchTransferResult> {
    // The alias is deterministic; rows created by the consumer carry it from
    // insert, while legacy rows derive the same value here on replay.
    const providerReference = request.providerReference ?? (await providerReferenceFor(request.idempotencyKey));
    const existingProviderRef = request.existingProviderRef;
    const result =
      existingProviderRef !== undefined && existingProviderRef.startsWith(PROVIDER_REF_PREFIX)
        ? await this.retryExistingTransfer(request, existingProviderRef, providerReference)
        : await this.dispatchWithReference(request, providerReference);
    // Always echo the alias so recordResult can persist it even for legacy
    // rows (and even when the provider rejected the transfer before creating
    // anything).
    return { ...result, providerReference };
  }

  /**
   * Operator replay of a provider-terminal failed transfer: check its current
   * state first (never retry something that already succeeded), then ask the
   * provider to retry that SAME transfer id. No new transfer/charge is created.
   */
  private async retryExistingTransfer(
    request: DispatchTransferRequest,
    existingProviderRef: string,
    providerReference: string,
  ): Promise<DispatchTransferResult> {
    const id = existingProviderRef.slice(PROVIDER_REF_PREFIX.length);
    if (id === "") return this.dispatchWithReference(request, providerReference);

    let currentResponse: Response;
    try {
      currentResponse = await this.fetchImpl(`${this.config.baseUrl}/v3/transfers/${encodeURIComponent(id)}`, {
        headers: { authorization: `Bearer ${this.config.secretKey}` },
      });
    } catch (error) {
      return { status: "failed", failureReason: `provider-unreachable: ${String(error)}`, retryable: true };
    }
    const currentEnvelope = EnvelopeSchema.safeParse(await readJson(currentResponse));
    const currentTransfer = currentEnvelope.success && currentEnvelope.data.status === "success"
      ? TransferDataSchema.safeParse(currentEnvelope.data.data)
      : null;
    if (!currentTransfer?.success) {
      // The persisted provider id could not be resolved; fall back to the
      // idempotent create/reference-collapse path so the provider alias still
      // prevents a second payout.
      return this.dispatchWithReference(request, providerReference);
    }
    const mappedCurrent = mapProviderTransfer(currentTransfer.data);
    if (mappedCurrent.status !== "failed") return mappedCurrent;
    if (currentTransfer.data.amount !== undefined) {
      const existingKobo = Math.round(Number(currentTransfer.data.amount) * KOBO_PER_NAIRA);
      if (!Number.isFinite(existingKobo) || existingKobo !== request.amountKobo) {
        return {
          status: "failed",
          failureReason: `provider-transfer-amount-mismatch: ${existingProviderRef} is ${existingKobo} kobo, dispatch is ${request.amountKobo}`,
          retryable: false,
        };
      }
    }

    let retryResponse: Response;
    try {
      retryResponse = await this.fetchImpl(
        `${this.config.baseUrl}/v3/transfers/${encodeURIComponent(id)}/retries`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${this.config.secretKey}`,
            "content-type": "application/json",
          },
        },
      );
    } catch (error) {
      return { status: "failed", failureReason: `provider-unreachable: ${String(error)}`, retryable: true };
    }
    const retryEnvelope = EnvelopeSchema.safeParse(await readJson(retryResponse));
    if (!retryEnvelope.success) {
      return {
        status: "failed",
        failureReason: `provider-response-unparseable: HTTP ${retryResponse.status}`,
        retryable: retryResponse.status < 400 || retryableHttpStatus(retryResponse.status),
      };
    }
    if (retryEnvelope.data.status !== "success") {
      const message = retryEnvelope.data.message ?? `HTTP ${retryResponse.status}`;
      return { status: "failed", failureReason: message, retryable: retryableHttpStatus(retryResponse.status) };
    }
    const retried = TransferDataSchema.safeParse(retryEnvelope.data.data);
    if (!retried.success) {
      return { status: "failed", failureReason: "provider-response-missing-transfer", retryable: true };
    }
    return mapProviderTransfer(retried.data);
  }

  private async dispatchWithReference(
    request: DispatchTransferRequest,
    providerReference: string,
  ): Promise<DispatchTransferResult> {
    const recipient = request.recipient.account === "runner" && request.recipientSnapshot
      ? resolveRunRecipientSnapshot(request.recipientSnapshot, request.recipient.partyId)
      : await this.recipients.resolve(request.recipient.partyId, request.recipient.account);
    if (!recipient) {
      // A missing payout target is a configuration gap, not a transient error.
      return { status: "failed", failureReason: RECIPIENT_UNRESOLVED, retryable: false };
    }
    if (request.amountKobo < MIN_PAYOUT_KOBO) {
      return {
        status: "failed",
        failureReason: `below-provider-minimum: NGN bank payouts start at ₦${MIN_PAYOUT_KOBO / KOBO_PER_NAIRA}`,
        retryable: false,
      };
    }
    if (request.amountKobo > MAX_PAYOUT_KOBO) {
      return {
        status: "failed",
        failureReason: `above-provider-maximum: single NGN bank payouts cap at ₦${MAX_PAYOUT_KOBO / KOBO_PER_NAIRA}`,
        retryable: false,
      };
    }

    // The provider-side reference: the short alias, or the alias suffixed with
    // the mock success accelerator under FLUTTERWAVE_TEST_MODE (never production).
    const reference = outboundReference(providerReference, this.config.testMode);

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.config.baseUrl}/v3/transfers`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.config.secretKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          account_bank: recipient.accountBank,
          account_number: recipient.accountNumber,
          // Kobo → naira at the vendor boundary ONLY; kobo is integer, so the
          // division is exact to 2dp for every value the settlement emits.
          amount: request.amountKobo / KOBO_PER_NAIRA,
          currency: "NGN",
          debit_currency: "NGN",
          narration: request.memo,
          reference,
          ...(recipient.accountName !== undefined ? { beneficiary_name: recipient.accountName } : {}),
          ...(this.config.callbackUrl !== null ? { callback_url: this.config.callbackUrl } : {}),
        }),
      });
    } catch (error) {
      // Network failure: the transfer MAY have been created. Safe to report
      // failed and retry — the duplicate-reference path below collapses the
      // retry onto the original transfer.
      return { status: "failed", failureReason: `provider-unreachable: ${String(error)}`, retryable: true };
    }

    const envelope = await readJson(response);
    const parsed = EnvelopeSchema.safeParse(envelope);
    if (!parsed.success) {
      // A 2xx with an unreadable body may still have created the transfer;
      // retrying is safe because the duplicate-reference path collapses it.
      return {
        status: "failed",
        failureReason: `provider-response-unparseable: HTTP ${response.status}`,
        retryable: response.status < 400 || retryableHttpStatus(response.status),
      };
    }

    if (parsed.data.status !== "success") {
      const message = parsed.data.message ?? `HTTP ${response.status}`;
      if (isDuplicateReference(message)) {
        // Our provider alias already lives at the provider: resolve the
        // original transfer and report ITS status — never a second payout.
        // Provider-side lookups use the same (possibly suffixed) alias the
        // original transfer was created with.
        const original = await this.lookupByReference(reference);
        if (original) return original;
        // The original may not be visible yet (eventual consistency); retry
        // so the next duplicate response can collapse onto it.
        return {
          status: "failed",
          failureReason: `duplicate-reference-unresolved: ${message}`,
          retryable: true,
        };
      }
      // 4xx validation is deterministic; 429/5xx can recover. A 2xx error
      // envelope is a provider-side rejection, so do not spin the queue.
      return { status: "failed", failureReason: message, retryable: retryableHttpStatus(response.status) };
    }

    const transfer = TransferDataSchema.safeParse(parsed.data.data);
    if (!transfer.success) {
      // The create succeeded but the body is incomplete; a retry is safe
      // (duplicate-collapse) and may return the original transfer.
      return { status: "failed", failureReason: "provider-response-missing-transfer", retryable: true };
    }
    return mapProviderTransfer(transfer.data);
  }

  /** Poll one accepted transfer by providerRef (`flw:<id>`); null = unknown to the provider. */
  async fetchTransferStatus(providerRef: string): Promise<DispatchTransferResult | null> {
    if (!providerRef.startsWith(PROVIDER_REF_PREFIX)) return null;
    const id = providerRef.slice(PROVIDER_REF_PREFIX.length);
    if (id === "") return null;
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.config.baseUrl}/v3/transfers/${encodeURIComponent(id)}`, {
        headers: { authorization: `Bearer ${this.config.secretKey}` },
      });
    } catch {
      return null;
    }
    const parsed = EnvelopeSchema.safeParse(await readJson(response));
    if (!parsed.success || parsed.data.status !== "success") return null;
    const transfer = TransferDataSchema.safeParse(parsed.data.data);
    return transfer.success ? mapProviderTransfer(transfer.data) : null;
  }

  /** Find the original transfer carrying our reference (duplicate-collapse path). */
  private async lookupByReference(reference: string): Promise<DispatchTransferResult | null> {
    let response: Response;
    try {
      response = await this.fetchImpl(
        `${this.config.baseUrl}/v3/transfers?reference=${encodeURIComponent(reference)}`,
        { headers: { authorization: `Bearer ${this.config.secretKey}` } },
      );
    } catch {
      return null;
    }
    const parsed = TransferListEnvelopeSchema.safeParse(await readJson(response));
    if (!parsed.success || parsed.data.status !== "success") return null;
    const first = parsed.data.data?.[0];
    const transfer = TransferDataSchema.safeParse(first);
    return transfer.success ? mapProviderTransfer(transfer.data) : null;
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function isDuplicateReference(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes("already exists") || lower.includes("duplicate");
}

/** Provider throttling and server faults may clear on retry; 4xx validation cannot. */
function retryableHttpStatus(status: number): boolean {
  return status === 429 || status >= 500;
}
