// Pure constants/types for the RBAC system — no "server-only", no Prisma import, so this
// file is safe to import from client components (e.g. the permission matrix UI). Anything
// that touches the database lives in lib/permissions.ts instead.

export const MODULES = [
  "dashboard", "daily-reports", "products", "inventory",
  "branches", "finance", "reports", "suppliers", "settings", "user-management",
] as const;
export type Module = (typeof MODULES)[number];

export const ACTIONS = ["view", "create", "edit", "delete", "approve", "export", "print"] as const;
export type Action = (typeof ACTIONS)[number];

export type RoleKey = "super_admin" | "general_admin" | "it_admin" | "branch_manager" | "accountant" | "inventory_officer" | "auditor" | "viewer";

// Roles allowed to manage other users, delete the last one of their own tier, etc.
export const ADMIN_TIER_ROLE_KEYS: RoleKey[] = ["super_admin", "general_admin", "it_admin"];

// Roles allowed to download/export/print reports (Excel, PDF, print) in any report module
// (Daily, Weekly, Monthly, Branch, Inventory, Finance, Expense, Profit, Supplier, etc.). This
// is a hard business rule, not a per-user permission — it is checked directly wherever a
// report file is generated (the excel/pdf API routes, the print page) and is NOT overridable
// via the per-user permission matrix, unlike every other action in this file. Every other role
// keeps whatever "view" access its role/overrides grant, so reports remain visible on-screen —
// they simply can't be downloaded, exported, or printed.
export const REPORT_EXPORT_ROLE_KEYS: RoleKey[] = ["super_admin", "general_admin"];

export function canExportReports(roleKey: string | null | undefined): boolean {
  return !!roleKey && (REPORT_EXPORT_ROLE_KEYS as string[]).includes(roleKey);
}

// Same two roles as REPORT_EXPORT_ROLE_KEYS today, kept as its own export since it gates a
// different capability — who may toggle another user's dashboard financial-visibility flags
// (showTotalCashCollected / showAvailableCash / showSensitiveFinancials on the User model).
// Super Administrator's own dashboard always renders as fully visible regardless of these
// flags (enforced where the dashboard reads them, not here).
export const DASHBOARD_VISIBILITY_ADMIN_ROLE_KEYS: RoleKey[] = ["super_admin", "general_admin"];

export function canManageDashboardVisibility(roleKey: string | null | undefined): boolean {
  return !!roleKey && (DASHBOARD_VISIBILITY_ADMIN_ROLE_KEYS as string[]).includes(roleKey);
}

const ALL_MODULES = [...MODULES];
const ALL_ACTIONS = [...ACTIONS];

// Hardcoded role defaults — nothing in this phase edits a role's defaults at runtime,
// so a DB-seeded mirror of this constant would just be dead weight.
export const ROLE_DEFAULTS: Record<RoleKey, Partial<Record<Module, readonly Action[]>>> = {
  super_admin: Object.fromEntries(ALL_MODULES.map((m) => [m, ALL_ACTIONS])),
  general_admin: Object.fromEntries(ALL_MODULES.map((m) => [m, ALL_ACTIONS])),
  it_admin: Object.fromEntries(ALL_MODULES.map((m) => [m, ALL_ACTIONS])),
  branch_manager: {
    "dashboard": ["view"],
    "daily-reports": ["view", "create", "edit", "approve"],
    "products": ["view"],
    "inventory": ["view", "edit"],
    "branches": ["view"],
    "finance": ["view"],
    "reports": ["view"],
  },
  accountant: {
    "dashboard": ["view"],
    "daily-reports": ["view"],
    "finance": ["view", "create", "edit"],
    "reports": ["view"],
    "products": ["view"],
    "inventory": ["view"],
    "suppliers": ["view", "create", "edit", "approve"],
  },
  inventory_officer: {
    "dashboard": ["view"],
    "products": ["view", "create", "edit"],
    "inventory": ["view", "create", "edit"],
    "branches": ["view"],
    "daily-reports": ["view"],
    "reports": ["view"],
    "suppliers": ["view", "create"],
  },
  auditor: Object.fromEntries(ALL_MODULES.map((m) => [m, ["view"] as const])),
  viewer: {
    "dashboard": ["view"],
    "daily-reports": ["view"],
    "products": ["view"],
    "inventory": ["view"],
    "branches": ["view"],
    "finance": ["view"],
    "reports": ["view"],
    "suppliers": ["view"],
  },
};

export type PermissionMap = Record<Module, Record<Action, boolean>>;

export function emptyPermissionMap(): PermissionMap {
  return Object.fromEntries(
    MODULES.map((m) => [m, Object.fromEntries(ACTIONS.map((a) => [a, false])) as Record<Action, boolean>])
  ) as PermissionMap;
}

export function roleDefaultMap(roleKey: RoleKey): PermissionMap {
  const map = emptyPermissionMap();
  const grants = ROLE_DEFAULTS[roleKey] ?? {};
  for (const m of MODULES) for (const a of grants[m] ?? []) map[m][a] = true;
  return map;
}
