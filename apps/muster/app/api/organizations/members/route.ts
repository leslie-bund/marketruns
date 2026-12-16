import { z } from "zod";
import { identityResponse } from "../../../../src/server/identity";
import { getOperatorSession, identityErrorResponse } from "../../../../src/server/session";
import { roleCan } from "../../../../src/lib/permissions";

const RoleSchema = z.enum(["owner", "manager", "receiver", "dispatcher", "viewer"]);
const InviteSchema = z.object({
  organizationId: z.string().min(1),
  email: z.string().email(),
  role: RoleSchema,
}).strict();
const UpdateRoleSchema = z.object({
  organizationId: z.string().min(1),
  memberId: z.string().min(1),
  role: RoleSchema,
}).strict();
const RemoveSchema = z.object({ organizationId: z.string().min(1), memberId: z.string().min(1) }).strict();

export const runtime = "nodejs";

async function managerSession(request: Request, organizationId: string) {
  const session = await getOperatorSession(request.headers, organizationId);
  if (!session) return { response: Response.json({ error: "unauthenticated" }, { status: 401 }) };
  if (!session.membership || !roleCan(session.membership.role, "member:manage")) {
    return { response: Response.json({ error: "forbidden", message: "An owner or manager is required." }, { status: 403 }) };
  }
  return { session };
}

export async function GET(request: Request): Promise<Response> {
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  if (!organizationId) return Response.json({ error: "invalid-request", message: "organizationId is required." }, { status: 400 });
  try {
    const session = await getOperatorSession(request.headers, organizationId);
    if (!session) return Response.json({ error: "unauthenticated" }, { status: 401 });
    return Response.json({ organization: session.organization, membership: session.membership });
  } catch (cause) {
    return identityErrorResponse(cause);
  }
}

export async function POST(request: Request): Promise<Response> {
  const parsed = InviteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid-request", message: "A valid email, organization, and role are required." }, { status: 400 });
  try {
    const { response } = await managerSession(request, parsed.data.organizationId);
    if (response) return response;
    return await identityResponse(request.headers, "/participant-auth/organization/invite-member", { method: "POST", body: parsed.data });
  } catch (cause) {
    return identityErrorResponse(cause);
  }
}

export async function PATCH(request: Request): Promise<Response> {
  const parsed = UpdateRoleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid-request", message: "memberId, organizationId, and role are required." }, { status: 400 });
  try {
    const { response } = await managerSession(request, parsed.data.organizationId);
    if (response) return response;
    return await identityResponse(request.headers, "/participant-auth/organization/update-member-role", { method: "POST", body: parsed.data });
  } catch (cause) {
    return identityErrorResponse(cause);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const parsed = RemoveSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid-request", message: "memberId and organizationId are required." }, { status: 400 });
  try {
    const { response } = await managerSession(request, parsed.data.organizationId);
    if (response) return response;
    return await identityResponse(request.headers, "/participant-auth/organization/remove-member", { method: "POST", body: parsed.data });
  } catch (cause) {
    return identityErrorResponse(cause);
  }
}
