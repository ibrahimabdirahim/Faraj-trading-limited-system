"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard, ClipboardList, Boxes, Building2, Handshake, ShoppingBag,
  Wallet, Receipt, BarChart3, FileBarChart, Users, History, Settings as SettingsIcon, Target,
  Truck, Coins, CheckSquare, ArrowLeftRight, LogOut,
  type LucideIcon,
} from "lucide-react";
import Icon from "@/components/shared/Icon";
import { logout } from "@/app/actions";
import type { PermissionMap, Module } from "@/lib/permissionTypes";

// Segment-aware match — `path === href` or `path` starts with `href + "/"` (a plain
// `path.startsWith(href)` would be a bare string-prefix test and wrongly match unrelated
// sibling routes purely because their names overlap, e.g. "/reports-daily".startsWith("/reports")
// is true even though Daily Reports and Reports are unrelated top-level pages).
// Exported — MobileBottomNav reuses this exact matcher for its own active-item highlighting
// rather than re-implementing route matching a second time.
export function matchesRoute(path: string, href: string): boolean {
  return href === "/" ? path === "/" : path === href || path.startsWith(href + "/");
}

// Some nav hrefs are themselves sub-paths of another nav href (e.g. "/finance/expenses" sits
// under "/finance" from a pure URL standpoint, even though Finance and Expense Management are
// two separate sibling sidebar items) — every matching href is a candidate, and the LONGEST one
// wins, so a route like "/finance/expenses/categories" highlights only Expense Management, never
// both it and Finance. Computed once against the whole flat list of hrefs so the "only one
// active item, ever" rule holds globally, not just within one nav group.
function activeHref(path: string, hrefs: string[]): string | null {
  const matches = hrefs.filter((href) => matchesRoute(path, href));
  if (matches.length === 0) return null;
  return matches.reduce((longest, h) => (h.length > longest.length ? h : longest));
}

// The mobile drawer's open/closed state is a plain checkbox (see .mobile-nav-check in
// app/globals.css), not React state — deliberately, since Sidebar and Topbar are separate
// components under a Server Component layout that can't hold shared state itself. Next.js
// preserves this layout's DOM across client-side navigations (only `children` swaps), so the
// checkbox would otherwise stay checked after tapping a nav link on mobile — this is the one
// bit of JS needed to close the drawer on navigate.
function closeMobileNav() {
  const el = document.getElementById("mobile-nav") as HTMLInputElement | null;
  if (el) el.checked = false;
}

// Each item's `color` is one of this app's existing semantic tokens (app/globals.css) — never a
// new one-off hex value — so the sidebar's accent palette stays the same one used for KPI icons,
// status badges, etc. elsewhere. `--crit` (red) is deliberately never used decoratively here: it
// means "blocked/danger" everywhere else in the app, and none of these modules is that.
// `desc` (2026-09-19 "Mobile UI Rebuild") — a short one-line description, rendered ONLY inside
// the mobile drawer's richer "More" list (`.nav-item-desc`, hidden on the desktop rail via CSS —
// see app/globals.css), never on desktop, so desktop's existing compact rows stay pixel-identical.
// `mobileOnly` marks a small number of items that appear ONLY in that same mobile "More" list,
// never on the desktop rail — real, already-working destinations that desktop's own compact nav
// deliberately leaves out for information density (see each one's own inline comment for why),
// but which the mobile "More" screen has room to surface directly instead of making the user
// find them another way. Both flags are additive to the ONE shared NAV array every render path
// below reads — still not a second nav list to keep in sync; a page added here is automatically
// correct on desktop, the mobile bottom-nav-adjacent drawer, AND the mobile "More" list.
const NAV: { group: string; items: { href: string; label: string; icon?: LucideIcon; color?: string; module: Module; badgeKey?: string; desc?: string; mobileOnly?: boolean }[] }[] = [
  { group: "Overview", items: [
    { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, color: "var(--brand)", module: "dashboard", desc: "Business overview" },
    { href: "/reports-daily", label: "Daily Reports", icon: ClipboardList, color: "var(--info)", module: "daily-reports", badgeKey: "pending", desc: "Daily operations summary" },
  ] },
  { group: "Operations", items: [
    // Products deliberately has NO sidebar item (2026-09-10) — it's now an internal Inventory
    // entity, not a standalone top-level feature (see Inventory's own "+ Add Product"/View/Edit,
    // which reuse the exact same Product components/actions this page used to link to). The
    // /products route and every Product component/action still exist and work exactly as
    // before — only this navigation entry is gone.
    { href: "/inventory", label: "Inventory", icon: Boxes, color: "var(--warn)", module: "inventory", desc: "Stock and products" },
    { href: "/branches", label: "Branches", icon: Building2, color: "var(--info)", module: "branches", desc: "Manage all branches" },
    { href: "/suppliers", label: "Suppliers", icon: Handshake, color: "var(--good)", module: "suppliers", desc: "Manage suppliers" },
    // Customers (2026-09-12) — its own independent operation, deliberately never folded into
    // Suppliers/Branches (see Customer's own schema comment: a separate financial party, buyers
    // rather than payables).
    { href: "/customers", label: "Customers", icon: ShoppingBag, color: "var(--brand)", module: "customers", desc: "Manage customers" },
    // Mobile "More" only — Declarers already has its own full module (customs/import declaration
    // agents — see SupplierPurchase.declarerId's own schema comment), reached today via a tab
    // inside /suppliers/declarers; desktop's compact rail leaves it nested there rather than
    // adding a 5th Operations row, but the mobile "More" list has room to surface it directly.
    { href: "/suppliers/declarers", label: "Declarers", icon: Truck, color: "var(--cdf)", module: "suppliers", desc: "Manage declarers", mobileOnly: true },
  ] },
  { group: "Finance & Insight", items: [
    { href: "/finance", label: "Finance", icon: Wallet, color: "var(--good)", module: "finance", desc: "Cash & profit summaries" },
    // Mobile "More" only — the closest single real "payments" ledger (Supplier Payments); no one
    // page lists supplier/customer/declarer payments together, so this points at the most
    // frequently used one rather than a fabricated combined view.
    { href: "/suppliers/payments", label: "Payments", icon: Coins, color: "var(--info)", module: "suppliers", desc: "Supplier payments", mobileOnly: true },
    { href: "/finance/expenses", label: "Expenses", icon: Receipt, color: "var(--warn)", module: "expense-management", desc: "Manage expenses" },
    { href: "/monthly-branch-profit", label: "Branch Performance", icon: BarChart3, color: "var(--cdf)", module: "monthly-branch-profit", desc: "Branch performance trends" },
    { href: "/reports", label: "Reports", icon: FileBarChart, color: "var(--info)", module: "reports", desc: "All reports" },
    // Mobile "More" only — Tasks & Reminders' only entry point on desktop is the Dashboard's own
    // top-right panel (TasksRemindersColumn) plus its "View All Tasks" link; the page itself
    // (/tasks-goals/tasks) already exists and works. The mobile "More" list surfaces it directly
    // since there's no equivalent always-visible panel in the mobile layout to reach it from.
    { href: "/tasks-goals/tasks", label: "Tasks", icon: CheckSquare, color: "var(--info)", module: "tasks", desc: "Reminders and tasks", mobileOnly: true },
    // Business Goals keeps its own item — a deliberately separate module from Tasks & Reminders
    // (see the Goal model's own schema comment on why the two are never merged), with no
    // dashboard-panel equivalent of its own.
    { href: "/tasks-goals/goals", label: "Business Goals", icon: Target, color: "var(--cdf)", module: "goals", desc: "Track business goals" },
  ] },
  { group: "Administration", items: [
    { href: "/users", label: "User Management", icon: Users, color: "var(--brand)", module: "user-management", desc: "Manage users" },
    { href: "/audit-log", label: "Audit Log", icon: History, color: "var(--warn)", module: "audit-log", desc: "System activity" },
    { href: "/settings", label: "Settings", icon: SettingsIcon, color: "var(--muted)", module: "settings", desc: "App settings" },
  ] },
];

// Branch Manager workspace nav (2026-09-23 "Branch Manager Dashboard") — deliberately FOUR items,
// nothing company-wide: "Manage MY branch", not "manage the entire company". This is a separate,
// role-selected list (chosen server-side from the authenticated user's stored role in
// app/(app)/layout.tsx and rendered INSTEAD of NAV — not NAV with items hidden by CSS). Every
// destination is one of the /branch-manager/* pages, each of which re-derives the user's own
// branch server-side (lib/branchManagerAccess.ts). Direct URL access to any other module stays
// exactly as protected as before by that module's own checkPageAccess — this list changes what
// is offered, never what is authorized. Settings (self-service "My Account") and Logout live in
// the footer, per the design. `module` here is only the restricted-dim indicator and mirrors each
// page's own guard: My Branch and Transactions show the assigned branch's data under
// dashboard:view (2026-09-23 "My Branch access audit"), never the Admin Branches module's grant.
export const BRANCH_MANAGER_NAV: { href: string; label: string; icon: LucideIcon; color: string; module: Module; badgeKey?: string }[] = [
  { href: "/branch-manager/dashboard", label: "Dashboard", icon: LayoutDashboard, color: "var(--brand)", module: "dashboard" },
  { href: "/branch-manager/my-branch", label: "My Branch", icon: Building2, color: "var(--info)", module: "dashboard" },
  { href: "/branch-manager/daily-reports", label: "Daily Reports", icon: ClipboardList, color: "var(--info)", module: "daily-reports", badgeKey: "pending" },
  { href: "/branch-manager/transactions", label: "Transactions", icon: ArrowLeftRight, color: "var(--good)", module: "dashboard" },
];

function BranchManagerSidebar({ userName, role, pending, companyName, companyLogo, permissions }: { userName: string; role: string; pending: number; companyName: string; companyLogo: string; permissions: PermissionMap }) {
  const path = usePathname();
  const initials = userName.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  const active = activeHref(path, BRANCH_MANAGER_NAV.map((it) => it.href));
  return (
    <aside className="sidebar sidebar-bm">
      {/* Mobile drawer close (≤1080px only, see .bm-drawer-close) — toggles the same #mobile-nav
          checkbox the hamburger and backdrop already use. */}
      <label htmlFor="mobile-nav" className="bm-drawer-close" aria-label="Close navigation menu"><Icon name="x" size={20} /></label>
      <Link href="/branch-manager/dashboard" className="brand" title="Go to Dashboard">
        <div className="brand-mark" style={companyLogo ? { padding: 0, overflow: "hidden", background: "var(--surface-2)" } : undefined}>
          {companyLogo ? <img src={companyLogo} alt={companyName} style={{ width: "100%", height: "100%", objectFit: "contain" }} /> : "F"}
        </div>
        <div><div className="brand-name">Faraj&nbsp;OS</div><div className="brand-sub">Simple. Focused. Growth.</div></div>
      </Link>
      <nav>
        {BRANCH_MANAGER_NAV.map((it) => {
          const restricted = !permissions[it.module]?.view;
          return (
            <Link key={it.href} href={it.href} className={`nav-item ${it.href === active ? "active" : ""}`} style={restricted ? { opacity: 0.5 } : undefined} title={restricted ? "Access restricted — click to see what's needed" : undefined} onClick={closeMobileNav}>
              <it.icon className="ico" size={18} strokeWidth={2} style={{ "--nav-icon-color": it.color } as React.CSSProperties} />
              <span className="nav-item-text">{it.label}</span>
              {restricted && <Icon name="lock" size={12} style={{ marginLeft: "auto" }} />}
              {!restricted && it.badgeKey === "pending" && pending > 0 && <span className="nav-badge">{pending}</span>}
            </Link>
          );
        })}
      </nav>
      <div className="sidebar-foot bm-foot">
        {/* /settings renders "My Account" (own password) for every authenticated user; the
            company-wide sections inside it stay behind settings:view exactly as before. */}
        <Link href="/settings" className={`nav-item ${matchesRoute(path, "/settings") ? "active" : ""}`} onClick={closeMobileNav}>
          <SettingsIcon className="ico" size={18} strokeWidth={2} style={{ "--nav-icon-color": "var(--muted)" } as React.CSSProperties} />
          <span className="nav-item-text">Settings</span>
        </Link>
        {/* User Profile — the authenticated user's own name/role (from the session), opening the
            same self-service My Account section. */}
        <Link href="/settings#account" className="admin" onClick={closeMobileNav} title="My account">
          <div className="avatar">{initials}</div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="admin-name">{userName}</div>
            <div className="admin-role">{role}</div>
          </div>
          <Icon name="chevronDown" size={14} style={{ transform: "rotate(-90deg)", opacity: 0.7 }} />
        </Link>
        <form action={logout}>
          <button className="nav-item" type="submit" title="Sign out" aria-label="Sign out">
            <LogOut className="ico" size={18} strokeWidth={2} style={{ "--nav-icon-color": "var(--crit)" } as React.CSSProperties} />
            <span className="nav-item-text">Logout</span>
          </button>
        </form>
      </div>
    </aside>
  );
}

export default function Sidebar({ userName, role, roleKey, pending, companyName, companyLogo, permissions }: { userName: string; role: string; roleKey?: string | null; pending: number; companyName: string; companyLogo: string; permissions: PermissionMap }) {
  const path = usePathname();
  const initials = userName.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  const active = activeHref(path, NAV.flatMap((g) => g.items.map((it) => it.href)));
  // Role-selected on the server (the layout passes the authenticated user's stored role key):
  // Branch Managers get the four-item branch workspace nav; every other role keeps the full NAV
  // below, byte-for-byte unchanged.
  if (roleKey === "branch_manager") return <BranchManagerSidebar userName={userName} role={role} pending={pending} companyName={companyName} companyLogo={companyLogo} permissions={permissions} />;
  return (
    <aside className="sidebar">
      <Link href="/dashboard" className="brand" title="Go to Dashboard">
        <div className="brand-mark" style={companyLogo ? { padding: 0, overflow: "hidden", background: "var(--surface-2)" } : undefined}>
          {companyLogo ? <img src={companyLogo} alt={companyName} style={{ width: "100%", height: "100%", objectFit: "contain" }} /> : "F"}
        </div>
        <div><div className="brand-name">Faraj&nbsp;OS</div><div className="brand-sub">Business Operating System</div></div>
      </Link>
      <nav>
        {NAV.map((g) => (
          <div key={g.group}>
            <div className="nav-label">{g.group}</div>
            {g.items.map((it) => {
              const restricted = !permissions[it.module]?.view;
              return (
                <Link
                  key={it.href} href={it.href}
                  className={`nav-item ${it.href === active ? "active" : ""}`}
                  style={restricted ? { opacity: 0.5 } : undefined}
                  title={restricted ? "Access restricted — click to see what's needed" : undefined}
                  onClick={closeMobileNav}
                  data-mobile-only={it.mobileOnly ? "" : undefined}
                >
                  {it.icon && <it.icon className="ico" size={18} strokeWidth={2} style={it.color ? ({ "--nav-icon-color": it.color } as React.CSSProperties) : undefined} />}
                  {/* .nav-item-text/.nav-item-desc only render visibly inside the mobile "More"
                      list (app/globals.css) — on desktop this is just the same single-line label
                      as before, .nav-item-desc collapsed to display:none. */}
                  <span className="nav-item-text">
                    {it.label}
                    {it.desc && <span className="nav-item-desc">{it.desc}</span>}
                  </span>
                  {restricted && <Icon name="lock" size={12} style={{ marginLeft: "auto" }} />}
                  {!restricted && it.badgeKey === "pending" && pending > 0 && <span className="nav-badge">{pending}</span>}
                  {!restricted && <Icon name="chevronDown" size={14} className="nav-item-chevron" style={{ transform: "rotate(-90deg)" }} />}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="sidebar-foot">
        <div className="admin">
          <div className="avatar">{initials}</div>
          <div style={{ minWidth: 0 }}>
            <div className="admin-name">{userName}</div>
            <div className="admin-role">{role}</div>
          </div>
        </div>
        <form action={logout}>
          <button className="icon-btn" title="Sign out" aria-label="Sign out" type="submit"><Icon name="logout" size={17} /></button>
        </form>
      </div>
    </aside>
  );
}
