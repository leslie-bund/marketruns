import { OperatorPointsResponseSchema, type OperatorPoint } from "../lib/operator-points";
import { edgeApiUrl, edgeSharedSecret } from "./env";

export class EdgeRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "EdgeRequestError";
  }
}

export async function fetchOperatorPoints(userId: string, organizationId: string): Promise<OperatorPoint[]> {
  const baseUrl = edgeApiUrl();
  const secret = edgeSharedSecret();
  if (!baseUrl || !secret) {
    throw new EdgeRequestError(503, "The edge operator API connection is not configured. No changes were made.");
  }
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/operator/logistics/organization/points`, {
      headers: {
        accept: "application/json",
        authorization: `Bearer ${secret}`,
        "x-muster-user-id": userId,
        "x-muster-organization-id": organizationId,
      },
      cache: "no-store",
    });
  } catch {
    throw new EdgeRequestError(503, "The edge operator API could not be reached. No changes were made.");
  }
  const body = await response.json().catch(() => null) as unknown;
  if (!response.ok) {
    const message = body && typeof body === "object" && "message" in body
      ? String((body as { message?: unknown }).message ?? "The edge rejected the Muster Point lookup.")
      : "The edge rejected the Muster Point lookup.";
    throw new EdgeRequestError(response.status, message);
  }
  const parsed = OperatorPointsResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new EdgeRequestError(502, "The edge returned data that does not match its logistics contract.");
  }
  return parsed.data.points;
}
