import { Hono, type Context } from "hono";
import {
  PayoutAccountResolveRequestSchema,
  PayoutAccountUpsertRequestSchema,
  RunRecipientSnapshotSchema,
} from "@market-runs/proto";
import { requirePayoutParticipant, requireSameParticipant } from "../http/auth.js";
import { readOptionalJson } from "../http/query.js";
import { collectionsUnavailable } from "../http/responses.js";
import type { PaymentsRouteDeps } from "../http/types.js";
import { payoutAccountView, type PayoutAccountRow } from "../payout-accounts.js";

const BANKS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
let banksCache: { fetchedAt: number; items: Array<{ code: string; name: string }> } | null = null;

export function payoutAccountRoutes({ options }: PaymentsRouteDeps): Hono {
  const app = new Hono();

  app.get("/payments/banks", async () => {
    const gateway = options.payouts?.gateway ?? options.collections?.gateway ?? null;
    if (!gateway) return collectionsUnavailable();
    if (banksCache && Date.now() - banksCache.fetchedAt < BANKS_CACHE_TTL_MS) {
      return Response.json({ items: banksCache.items, cachedAt: banksCache.fetchedAt });
    }
    try {
      const items = await gateway.listBanks();
      banksCache = { fetchedAt: Date.now(), items };
      return Response.json({ items, cachedAt: banksCache.fetchedAt });
    } catch (error) {
      return Response.json({ error: "bank-directory-unavailable", message: String(error) }, { status: 502 });
    }
  });

  app.post("/payments/payout-accounts/resolve", async (c) => {
    const authorization = requirePayoutParticipant(c.req.raw, options);
    if (authorization instanceof Response) return authorization;
    const gateway = options.payouts?.gateway ?? null;
    if (!gateway) return collectionsUnavailable();
    const parsed = PayoutAccountResolveRequestSchema.safeParse(await readOptionalJson(c.req.raw));
    if (!parsed.success) {
      return Response.json(
        { error: "invalid-request", message: "bankCode and accountNumber are required", issues: parsed.error.issues },
        { status: 400 },
      );
    }
    const resolved = await gateway.resolveAccount(parsed.data.bankCode, parsed.data.accountNumber);
    if (!resolved) {
      return Response.json(
        { error: "account-unresolvable", message: "the provider could not resolve this account" },
        { status: 422 },
      );
    }
    return Response.json({ ...parsed.data, accountName: resolved.accountName });
  });

  app.post("/payments/payout-accounts", async (c) => {
    const participant = requirePayoutParticipant(c.req.raw, options);
    if (participant instanceof Response) return participant;
    const payouts = options.payouts;
    if (!payouts || !payouts.gateway) return collectionsUnavailable();
    const parsed = PayoutAccountUpsertRequestSchema.safeParse(await readOptionalJson(c.req.raw));
    if (!parsed.success) {
      return Response.json(
        {
          error: "invalid-request",
          message: "participantId, bankCode and accountNumber are required",
          issues: parsed.error.issues,
        },
        { status: 400 },
      );
    }
    const sameParticipant = requireSameParticipant(participant.id, parsed.data.participantId);
    if (sameParticipant) return sameParticipant;
    const resolved = await payouts.gateway.resolveAccount(parsed.data.bankCode, parsed.data.accountNumber);
    if (!resolved) {
      return Response.json(
        { error: "account-unresolvable", message: "the provider could not resolve this account" },
        { status: 422 },
      );
    }
    const row: PayoutAccountRow = {
      participantId: participant.id,
      bankCode: parsed.data.bankCode,
      accountNumber: parsed.data.accountNumber,
      accountName: resolved.accountName,
      verifiedAt: new Date(),
      revokedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await payouts.accounts.upsert(row);
    console.error(JSON.stringify({ event: "payment.payout_account_saved", participantId: row.participantId }));
    return Response.json(payoutAccountView(row));
  });

  app.get("/payments/payout-accounts/:participantId/recipient", async (c) => {
    if (!options.payouts) return collectionsUnavailable();
    const participantId = c.req.param("participantId") ?? "";
    const row = await options.payouts.accounts.byParticipantId(participantId);
    if (!row) {
      return Response.json({ error: "not-found", message: `no active payout account for ${participantId}` }, { status: 404 });
    }
    return Response.json(RunRecipientSnapshotSchema.parse({
      kind: "participant",
      runnerKind: "gig",
      runnerId: participantId,
      payoutAccount: {
        bankCode: row.bankCode,
        accountNumber: row.accountNumber,
        accountName: row.accountName,
        verifiedAt: row.verifiedAt.getTime(),
      },
    }));
  });

  const ownAccount = async (c: Context) => {
    const participant = requirePayoutParticipant(c.req.raw, options);
    if (participant instanceof Response) return participant;
    if (!options.payouts) return collectionsUnavailable();
    const participantId = c.req.param("participantId") ?? "";
    const sameParticipant = requireSameParticipant(participant.id, participantId);
    if (sameParticipant) return sameParticipant;
    const row = await options.payouts.accounts.byParticipantId(participantId);
    if (!row) {
      return Response.json({ error: "not-found", message: `no active payout account for ${participantId}` }, { status: 404 });
    }
    return Response.json(payoutAccountView(row));
  };
  app.get("/payments/payout-accounts/:participantId", ownAccount);
  app.delete("/payments/payout-accounts/:participantId", async (c) => {
    const participant = requirePayoutParticipant(c.req.raw, options);
    if (participant instanceof Response) return participant;
    if (!options.payouts) return collectionsUnavailable();
    const participantId = c.req.param("participantId") ?? "";
    const sameParticipant = requireSameParticipant(participant.id, participantId);
    if (sameParticipant) return sameParticipant;
    const row = await options.payouts.accounts.byParticipantId(participantId);
    if (!row) {
      return Response.json({ error: "not-found", message: `no active payout account for ${participantId}` }, { status: 404 });
    }
    await options.payouts.accounts.revoke(participantId);
    return Response.json(payoutAccountView({ ...row, revokedAt: new Date() }));
  });

  return app;
}
