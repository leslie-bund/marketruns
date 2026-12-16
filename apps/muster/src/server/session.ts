import type { OperatorMember, OperatorOrganization, OperatorSession, OperatorUser } from "../lib/types";
import { isOperatorRole, permissionsForRole } from "../lib/permissions";
import { identityJson, IdentityRequestError } from "./identity";

interface BetterAuthSession {
  user: OperatorUser;
  session: { activeOrganizationId?: string | null };
}

type FullOrganization = OperatorOrganization & { members?: Array<Omit<OperatorMember, "role"> & { role: string }> };

export async function getOperatorSession(headers: Headers, requestedOrganizationId?: string | null): Promise<OperatorSession | null> {
  let credential: BetterAuthSession | null;
  try {
    credential = await identityJson<BetterAuthSession | null>(headers, "/participant-auth/get-session");
  } catch (cause) {
    if (cause instanceof IdentityRequestError && cause.status === 401) return null;
    throw cause;
  }
  if (!credential?.user) return null;
  const organizations = await identityJson<OperatorOrganization[]>(headers, "/participant-auth/organization/list");
  const organizationId = requestedOrganizationId ?? credential.session.activeOrganizationId ?? organizations[0]?.id;
  if (!organizationId) {
    return { user: credential.user, organizations, organization: null, membership: null, permissions: [] };
  }
  if (!organizations.some((organization) => organization.id === organizationId)) {
    throw new IdentityRequestError(403, "You are not a member of this operator business.");
  }
  const organization = await identityJson<FullOrganization>(
    headers,
    `/participant-auth/organization/get-full-organization?organizationId=${encodeURIComponent(organizationId)}`,
  );
  const rawMember = organization.members?.find((member) => member.userId === credential.user.id);
  const role = rawMember?.role.split(",").find(isOperatorRole);
  const membership: OperatorMember | null = rawMember && role ? { ...rawMember, role } : null;
  if (!membership) throw new IdentityRequestError(403, "Your operator membership role is not recognized.");
  const { members: rawMembers, ...organizationBase } = organization;
  return {
    user: credential.user,
    organizations,
    organization: {
      ...organizationBase,
      ...(rawMembers ? { members: rawMembers.map((member) => ({
        ...member,
        role: isOperatorRole(member.role) ? member.role : "viewer",
      })) } : {}),
    },
    membership,
    permissions: permissionsForRole(membership.role),
  };
}

export function identityErrorResponse(cause: unknown): Response {
  if (cause instanceof IdentityRequestError) {
    return Response.json({ error: cause.status === 403 ? "forbidden" : "identity-unavailable", message: cause.message }, { status: cause.status });
  }
  return Response.json({ error: "identity-unavailable", message: "Credential authentication is temporarily unavailable." }, { status: 503 });
}
