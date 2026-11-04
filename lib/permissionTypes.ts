// Pure constants/types for the RBAC system — no "server-only", no Prisma import, so this
// file is safe to import from client components (e.g. the permission matrix UI). Anything
// that touches the database lives in lib/permissions.ts instead.

export const MODULES = [
  "dashboard", "daily-reports", "products", "inventory",
  "branches", "finance", "reports", "suppliers", "settings", "user-management",
  "expense-management", "monthly-branch-profit", "audit-log",
  // Customers (2026-09-12) — its OWN module, not folded into "suppliers": a Customer is the
  // mirror-image financial party (a receivable, not a payable) and its own independent
  // operation per the feature spec ("Customers are NOT branches/stores... its own independent
  // operation"), so a role can be granted Supplier access without automatically seeing Customer
  // financial data, and vice versa.
  "customers",
  // Deliberately its OWN module, not folded into "products" or "inventory" — both of those
  // already grant inventory_officer (the warehouse-side role) create/edit access, and the
  // business rule for this feature is that the Warehouse Manager must never see or touch branch
  // selling prices. A shared module would make that unenforceable; this one lets
  // inventory_officer simply have no grant on it at all (see ROLE_DEFAULTS below).
  "branch-pricing",
  // Tasks & Goals's two sections share the existing 8-action vocabulary rather than gaining
  // dedicated actions of their own (the spec's own "tasks:assign/complete", "goals:manage" are
  // conceptual, not literal — a new action would ripple into every OTHER module's permission-
  // matrix row too, e.g. "assign" showing up as a meaningless column on Products or Suppliers).
  // Mapped as: view/create/edit/delete keep their normal meaning; "approve" is reused for the
  // one terminal positive action each section has (marking a Task complete; achieving/closing a
  // Goal) — see completeTask/achieveGoal/closeGoal in app/actions.ts for the exact gate.
  "tasks", "goals",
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

// Monthly Branch Profit is entered manually by Head Office and treated as the company's
// official branch-profit figure — deliberately restricted to Super Administrator and General
// Administrator ONLY, unlike every other admin-tier privilege in this app (which also includes
// IT Admin via ADMIN_TIER_ROLE_KEYS). A hard rule, independent of the per-user permission
// matrix, same pattern as canExportReports/canManageOpeningBalance above — checked in addition
// to the normal requirePermission("monthly-branch-profit", ...) call at every page/action for
// this module, not instead of it.
export const MONTHLY_PROFIT_ROLE_KEYS: RoleKey[] = ["super_admin", "general_admin"];

// Daily Report approval — and its reverse, unlock (approveReport / unlockReport in app/actions.ts)
// — is NEVER available to the Branch Manager role (2026-09-23), regardless of the effective
// permission map: the role default above carries no "approve", and even an explicit per-user
// UserPermission override is ignored here. Every other role follows its effective permission
// exactly as before. The server actions call this first; the pages use it only to decide what to
// render (never as the security boundary).
export const DAILY_REPORT_APPROVAL_BLOCKED_ROLE_KEYS: RoleKey[] = ["branch_manager"];
export function canApproveDailyReports(roleKey: string | null | undefined, effectiveApprove: boolean): boolean {
  return effectiveApprove && !(DAILY_REPORT_APPROVAL_BLOCKED_ROLE_KEYS as string[]).includes(roleKey ?? "");
}

export function canManageMonthlyProfit(roleKey: string | null | undefined): boolean {
  return !!roleKey && (MONTHLY_PROFIT_ROLE_KEYS as string[]).includes(roleKey);
}

// The company's Opening Cash Balance is a foundational figure feeding every Available Cash
// calculation — restricted to admin-tier roles specifically (a hard rule, independent of the
// per-user finance permission matrix), since an Accountant can have "finance: edit" for normal
// day-to-day entries without being able to redefine the company's starting cash position.
export function canManageOpeningBalance(roleKey: string | null | undefined): boolean {
  return !!roleKey && (ADMIN_TIER_ROLE_KEYS as string[]).includes(roleKey);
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
    // NO "approve" (2026-09-23 "Branch Manager cannot approve Daily Reports"): a Branch Manager
    // submits their own report; an authorized approver (admin tier / a role holding
    // daily-reports:approve) approves it. Enforced again as a hard role rule server-side
    // (canApproveDailyReports below) so a per-user override can never reintroduce it.
    "daily-reports": ["view", "create", "edit"],
    "products": ["view"],
    "inventory": ["view", "edit"],
    // "create" (2026-10-01 "Branch Manager screen redesign"): Make Payment and Goods Settlement on
    // the Branch Manager dashboard ARE the existing createBranchPayment / createBranchGoodsSettlement
    // actions, which gate on branches:create and then on the user's own assigned branch
    // (checkBranchAccess) — never approve/edit/delete, which stay with the admin tier.
    "branches": ["view", "create"],
    "finance": ["view"],
    "reports": ["view"],
    "expense-management": ["view"],
    // "create" covers setting a price for a product that doesn't have one yet at this branch
    // (BranchPrice is upserted) — branch-scoping itself (own branch only) is enforced at the
    // action level via the same UserBranch/allBranches check every other branch-scoped action
    // uses, not by this permission matrix, which only knows "can edit prices," not "which branch."
    "branch-pricing": ["view", "create", "edit"],
    // Branch Managers record day-to-day customer sales/payments at their own branch — same
    // create/edit access as their Supplier grant, minus "approve" (payment approval stays an
    // accountant/admin-tier action, same split as every other financial module here).
    "customers": ["view", "create", "edit"],
    "tasks": ["view", "create", "edit", "approve"],
    "goals": ["view"],
  },
  accountant: {
    "dashboard": ["view"],
    "daily-reports": ["view"],
    "finance": ["view", "create", "edit"],
    "reports": ["view"],
    "products": ["view"],
    "inventory": ["view"],
    "suppliers": ["view", "create", "edit", "approve"],
    "customers": ["view", "create", "edit", "approve"],
    // No "approve"/"export" by default — deliberately permission-driven rather than
    // role-hardcoded: specific users are granted those via the per-user Permission Matrix
    // (User Management) as needed, rather than every accountant getting them automatically.
    "expense-management": ["view", "create", "edit"],
    "branch-pricing": ["view"],
    "tasks": ["view", "create", "edit", "approve"],
    "goals": ["view"],
  },
  inventory_officer: {
    "dashboard": ["view"],
    "products": ["view", "create", "edit"],
    // Central Stock (2026-11-05 "Inventory Officer access"): exactly view / create / edit on Central Stock ("inventory"), Customers and Branches — NO delete, NO approve
    // (those stay with the admin tier / accountant), and nothing else is granted. Branch-level restrictions (checkBranchAccess) and every approval gate are unchanged.
    "inventory": ["view", "create", "edit"],
    "customers": ["view", "create", "edit"],
    "branches": ["view", "create", "edit"],
    "daily-reports": ["view"],
    "reports": ["view"],
    "suppliers": ["view", "create"],
    // Deliberately NO "branch-pricing" grant at all — the Warehouse Manager (this role) must
    // never see or touch branch selling prices. Omitted, not set to [] or ["view"], so there's
    // no ambiguity: this role simply has no entry for this module.
    "tasks": ["view", "create", "edit", "approve"],
    "goals": ["view"],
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
    "customers": ["view"],
    "expense-management": ["view"],
    "branch-pricing": ["view"],
    "tasks": ["view"],
    "goals": ["view"],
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
