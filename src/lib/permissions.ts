export const ROLES = ["owner", "manager", "staff"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  manager: "Manager",
  staff: "Staff",
};

/**
 * Who may do what. Pricing, margins, policies, supplier keys and auto-reply switches are
 * owner-only, matching the rule that nothing (AI included) changes them without an owner.
 */
export const PERMISSIONS = {
  "team.manage": ["owner"],
  "secrets.manage": ["owner"],
  "margins.manage": ["owner"],
  "autoreply.manage": ["owner"],
  "ai.manage": ["owner", "manager"],
  "suppliers.view": ["owner", "manager"],
  "logs.view": ["owner", "manager"],
  "errors.resolve": ["owner", "manager"],
  "settings.view": ["owner", "manager"],
  "inbox.work": ["owner", "manager", "staff"],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}
