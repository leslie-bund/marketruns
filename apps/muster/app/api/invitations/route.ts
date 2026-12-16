import { z } from "zod";
import { identityResponse } from "../../../src/server/identity";
import { getOperatorSession, identityErrorResponse } from "../../../src/server/session";

const InvitationSchema = z.object({ invitationId: z.string().min(1).max(128) }).strict();

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const parsed = InvitationSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid-request", message: "invitationId is required." }, { status: 400 });
  try {
    const session = await getOperatorSession(request.headers);
    if (!session) return Response.json({ error: "unauthenticated", message: "Sign in with the invited email address first." }, { status: 401 });
    return await identityResponse(request.headers, "/participant-auth/organization/accept-invitation", {
      method: "POST",
      body: parsed.data,
    });
  } catch (cause) {
    return identityErrorResponse(cause);
  }
}
