import type { OperatorPermission, OperatorRole } from "./permissions";

export interface OperatorUser {
  id: string;
  name: string;
  email: string;
  image?: string | null;
}

export interface OperatorOrganization {
  id: string;
  name: string;
  slug: string;
  logo?: string | null;
}

export interface OperatorMember {
  id: string;
  userId: string;
  role: OperatorRole;
  user: OperatorUser;
  createdAt?: string;
}

export interface OperatorSession {
  user: OperatorUser;
  organizations: OperatorOrganization[];
  organization: (OperatorOrganization & { members?: OperatorMember[] }) | null;
  membership: OperatorMember | null;
  permissions: readonly OperatorPermission[];
}

export interface ApiErrorBody {
  error?: string;
  message?: string;
}
