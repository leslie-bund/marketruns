import { getOperatorSession, identityErrorResponse } from "../../../../src/server/session";
import { EdgeRequestError, fetchOperatorPoints } from "../../../../src/server/operator-points";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  try {
    const session = await getOperatorSession(request.headers, organizationId);
    if (!session) {
      return Response.json(
        { error: "unauthenticated", message: "Sign in to load Muster Points." },
        { status: 401, headers: { "cache-control": "no-store" } },
      );
    }
    if (!session.organization) {
      return Response.json({ points: [] }, { headers: { "cache-control": "no-store" } });
    }
    const points = await fetchOperatorPoints(session.user.id, session.organization.id);
    return Response.json({ points }, { headers: { "cache-control": "no-store" } });
  } catch (cause) {
    if (cause instanceof EdgeRequestError) {
      return Response.json(
        { error: cause.status === 403 ? "forbidden" : cause.status === 503 ? "edge-unavailable" : "edge-error", message: cause.message },
        { status: cause.status, headers: { "cache-control": "no-store" } },
      );
    }
    return identityErrorResponse(cause);
  }
}
