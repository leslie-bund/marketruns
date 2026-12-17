import type { z } from "zod";
import { PaymentDispatchStatusSchema, type PaymentDispatchStatus } from "@market-runs/proto";

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;
export const DEFAULT_SYNC_STALE_MINUTES = 15;
export const MAX_SYNC_BATCH = 200;

export function parseListParams(url: URL): { limit: number; offset: number } | Response {
  const limitRaw = url.searchParams.get("limit");
  const offsetRaw = url.searchParams.get("offset");
  const limit = limitRaw === null ? DEFAULT_LIMIT : Number(limitRaw);
  const offset = offsetRaw === null ? 0 : Number(offsetRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return Response.json(
      { error: "invalid-query", message: `limit must be an integer between 1 and ${MAX_LIMIT}` },
      { status: 400 },
    );
  }
  if (!Number.isInteger(offset) || offset < 0) {
    return Response.json({ error: "invalid-query", message: "offset must be a non-negative integer" }, { status: 400 });
  }
  return { limit, offset };
}

export function parseStatusFilter(url: URL): PaymentDispatchStatus | null | Response {
  const raw = url.searchParams.get("status");
  if (raw === null || raw === "") return null;
  const parsed = PaymentDispatchStatusSchema.safeParse(raw);
  if (!parsed.success) {
    return Response.json(
      { error: "invalid-query", message: "status must be pending, sent, queued, failed, or completed" },
      { status: 400 },
    );
  }
  return parsed.data;
}

export function parseEnumFilter<S extends z.ZodTypeAny>(url: URL, name: string, schema: S): z.infer<S> | null | Response {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === "") return null;
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return Response.json({ error: "invalid-query", message: `invalid ${name} filter` }, { status: 400 });
  }
  return parsed.data as z.infer<S>;
}

export function optionalFilter(url: URL, name: string): string | null {
  const value = url.searchParams.get(name);
  return value === null || value === "" ? null : value;
}

export async function readOptionalJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}
