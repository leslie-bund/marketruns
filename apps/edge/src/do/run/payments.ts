import { PaymentHoldViewSchema, RunRecipientSnapshotSchema } from "@market-runs/proto";
import type { PaymentHoldView, RunRecipientSnapshot } from "@market-runs/proto";
import type { Env } from "../../config/env.js";
import { paymentsAuthConfigured, paymentsServiceHeaders } from "../../config/payments-auth.js";
import { errorResponse } from "../runtime/index.js";

const PAYMENTS_URL_DEFAULT = "http://localhost:8790";

async function paymentsFetch(env: Env, path: string, init: RequestInit = {}, participantId?: string): Promise<Response> {
  if (!paymentsAuthConfigured(env)) throw new Error("PAYMENTS_INTERNAL_TOKEN is required");
  const headers = paymentsServiceHeaders(env, init.headers);
  if (participantId) {
    headers.set("x-participant-id", participantId);
    headers.set("x-participant-role", "runner");
  }
  if (init.body !== undefined) headers.set("content-type", "application/json");
  if (env.PAYMENTS_SERVICE) return env.PAYMENTS_SERVICE.fetch(new Request(`http://payments${path}`, { ...init, headers }));
  return fetch(`${(env.PAYMENTS_URL ?? PAYMENTS_URL_DEFAULT).replace(/\/+$/, "")}${path}`, { ...init, headers });
}

export async function readAuctionHold(env: Env, paymentRef: string): Promise<PaymentHoldView | Response> {
  let response: Response;
  try {
    response = await paymentsFetch(env, `/payments/holds/${encodeURIComponent(paymentRef)}`);
  } catch (error) {
    return errorResponse(502, "payments-unavailable", error instanceof Error ? error.message : "payments service did not respond");
  }
  if (response.status === 404) return errorResponse(409, "payment-hold-not-found", "the additional payment hold does not exist");
  if (!response.ok) return errorResponse(502, "payments-unavailable", `the payments service answered ${response.status}`);
  const parsed = PaymentHoldViewSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) return errorResponse(502, "bad-payments-response", "the payment hold failed validation");
  if (parsed.data.status !== "held") return errorResponse(409, "payment-hold-not-held", "the additional payment hold is not held");
  return parsed.data;
}

export async function readBoundHolds(env: Env, runId: string): Promise<PaymentHoldView[] | Response> {
  const holds: PaymentHoldView[] = [];
  let offset = 0;
  let total = 0;
  do {
    let response: Response;
    try {
      response = await paymentsFetch(env, `/payments/holds?runId=${encodeURIComponent(runId)}&limit=200&offset=${offset}`);
    } catch (error) {
      return errorResponse(502, "payments-unavailable", error instanceof Error ? error.message : "payments service did not respond");
    }
    if (!response.ok) return errorResponse(502, "payments-unavailable", `the payments service answered ${response.status}`);
    const raw = await response.json().catch(() => null) as { items?: unknown; total?: unknown } | null;
    const parsed = PaymentHoldViewSchema.array().safeParse(raw?.items);
    if (!parsed.success || typeof raw?.total !== "number" || !Number.isSafeInteger(raw.total) || raw.total < 0 ||
        parsed.data.some((hold) => hold.runId !== runId)) {
      return errorResponse(502, "bad-payments-response", "the bound payment holds failed validation");
    }
    holds.push(...parsed.data);
    total = raw.total;
    offset += parsed.data.length;
    if (parsed.data.length === 0 && offset < total) {
      return errorResponse(502, "bad-payments-response", "the bound payment hold page was unexpectedly empty");
    }
  } while (offset < total);
  if (holds.length !== total) return errorResponse(502, "bad-payments-response", "the bound payment hold count changed during reconciliation");
  return holds;
}

export async function bindAuctionHold(env: Env, paymentRef: string, runId: string): Promise<Response | null> {
  try {
    const response = await paymentsFetch(env, `/payments/holds/${encodeURIComponent(paymentRef)}/bind`, {
      method: "POST",
      body: JSON.stringify({ runId }),
    });
    return response.ok ? null : errorResponse(409, "payment-hold-bind-failed", "the additional hold could not be bound to this Run");
  } catch (error) {
    return errorResponse(502, "payments-unavailable", error instanceof Error ? error.message : "payments service did not respond");
  }
}

export async function gigRunnerRecipient(env: Env, runnerId: string): Promise<RunRecipientSnapshot | Response> {
  let response: Response;
  try {
    response = await paymentsFetch(env, `/payments/payout-accounts/${encodeURIComponent(runnerId)}/recipient`);
  } catch (error) {
    return errorResponse(502, "payments-unavailable", error instanceof Error ? error.message : "payments service did not respond");
  }
  if (response.status === 404) return errorResponse(409, "payout-account-required", "a Gig Runner needs an active resolved Payout Account before new work");
  if (!response.ok) return errorResponse(502, "payments-unavailable", `the payments service answered ${response.status}`);
  const parsed = RunRecipientSnapshotSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success || parsed.data.kind !== "participant" || parsed.data.runnerId !== runnerId) {
    return errorResponse(502, "bad-payments-response", "the trusted Runner recipient snapshot failed validation");
  }
  if (parsed.data.payoutAccount.accountNumber.includes("*")) {
    return errorResponse(502, "payout-recipient-unresolved", "the payments read returned a masked account; a trusted full recipient snapshot is required");
  }
  return parsed.data;
}
