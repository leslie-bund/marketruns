import { getOperatorSession, identityErrorResponse } from "../../../src/server/session";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await getOperatorSession(request.headers);
    if (!session) return Response.json({ error: "unauthenticated" }, { status: 401 });
    return Response.json({ organizations: session.organizations });
  } catch (cause) {
    return identityErrorResponse(cause);
  }
}
