export const OPERATOR_ROLES = ["owner", "manager", "receiver", "dispatcher", "viewer"] as const;
export type OperatorRole = (typeof OPERATOR_ROLES)[number];

export type OperatorPermission =
  | "point:manage"
  | "custody:confirm"
  | "dispatch:manage"
  | "association:manage"
  | "inventory:manage"
  | "member:manage";

const writePermissions: Record<OperatorRole, readonly OperatorPermission[]> = {
  owner: ["point:manage", "custody:confirm", "dispatch:manage", "association:manage", "inventory:manage", "member:manage"],
  manager: ["point:manage", "custody:confirm", "dispatch:manage", "association:manage", "inventory:manage", "member:manage"],
  receiver: ["custody:confirm", "inventory:manage"],
  dispatcher: ["dispatch:manage", "association:manage"],
  viewer: [],
};

export function permissionsForRole(role: OperatorRole): readonly OperatorPermission[] {
  return writePermissions[role];
}

export function roleCan(role: OperatorRole, permission: OperatorPermission): boolean {
  return writePermissions[role].includes(permission);
}

export function isOperatorRole(value: unknown): value is OperatorRole {
  return typeof value === "string" && (OPERATOR_ROLES as readonly string[]).includes(value);
}
