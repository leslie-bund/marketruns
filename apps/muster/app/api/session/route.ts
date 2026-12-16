import { getOperatorSession, identityErrorResponse } from "../../../src/server/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  try {
    const session = await getOperatorSession(request.headers, organizationId);
    return Response.json({ session }, { headers: { "cache-control": "no-store" } });
  } catch (cause) {
    return identityErrorResponse(cause);
  }
}
