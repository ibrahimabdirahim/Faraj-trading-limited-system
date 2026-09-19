"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard, ClipboardList, Boxes, Building2, Handshake, ShoppingBag,
  Wallet, Receipt, BarChart3, FileBarChart, Users, History, Settings as SettingsIcon, Target,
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
const NAV: { group: string; items: { href: string; label: string; icon?: LucideIcon; color?: string; module: Module; badgeKey?: string }[] }[] = [
  { group: "Overview", items: [
    { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, color: "var(--brand)", module: "dashboard" },
    { href: "/reports-daily", label: "Daily Reports", icon: ClipboardList, color: "var(--info)", module: "daily-reports", badgeKey: "pending" },
  ] },
  { group: "Operations", items: [
    // Products deliberately has NO sidebar item (2026-09-10) — it's now an internal Inventory
    // entity, not a standalone top-level feature (see Inventory's own "+ Add Product"/View/Edit,
    // which reuse the exact same Product components/actions this page used to link to). The
    // /products route and every Product component/action still exist and work exactly as
    // before — only this navigation entry is gone.
    { href: "/inventory", label: "Inventory", icon: Boxes, color: "var(--warn)", module: "inventory" },
    { href: "/branches", label: "Branches", icon: Building2, color: "var(--info)", module: "branches" },
    { href: "/suppliers", label: "Suppliers", icon: Handshake, color: "var(--good)", module: "suppliers" },
    // Customers (2026-09-12) — its own independent operation, deliberately never folded into
    // Suppliers/Branches (see Customer's own schema comment: a separate financial party, buyers
    // rather than payables).
    { href: "/customers", label: "Customers", icon: ShoppingBag, color: "var(--brand)", module: "customers" },
  ] },
  { group: "Finance & Insight", items: [
    { href: "/finance", label: "Finance", icon: Wallet, color: "var(--good)", module: "finance" },
    { href: "/finance/expenses", label: "Expenses", icon: Receipt, color: "var(--warn)", module: "expense-management" },
    { href: "/monthly-branch-profit", label: "Branch Performance", icon: BarChart3, color: "var(--cdf)", module: "monthly-branch-profit" },
    { href: "/reports", label: "Reports", icon: FileBarChart, color: "var(--info)", module: "reports" },
    // Tasks & Reminders deliberately has NO sidebar item — the Dashboard's own top-right panel
    // (TasksRemindersColumn, always visible) plus its "View All Tasks" drawer link are the only
    // entry points now; the page itself (/tasks-goals/tasks) still exists and works, just isn't
    // permanently pinned in the nav. Business Goals keeps its own item — a deliberately separate
    // module from Tasks & Reminders (see the Goal model's own schema comment on why the two are
    // never merged), with no dashboard-panel equivalent of its own.
    { href: "/tasks-goals/goals", label: "Business Goals", icon: Target, color: "var(--cdf)", module: "goals" },
  ] },
  { group: "Administration", items: [
    { href: "/users", label: "User Management", icon: Users, color: "var(--brand)", module: "user-management" },
    { href: "/audit-log", label: "Audit Log", icon: History, color: "var(--warn)", module: "audit-log" },
    { href: "/settings", label: "Settings", icon: SettingsIcon, color: "var(--muted)", module: "settings" },
  ] },
];

export default function Sidebar({ userName, role, pending, companyName, companyLogo, permissions }: { userName: string; role: string; pending: number; companyName: string; companyLogo: string; permissions: PermissionMap }) {
  const path = usePathname();
  const initials = userName.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  const active = activeHref(path, NAV.flatMap((g) => g.items.map((it) => it.href)));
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
                >
                  {it.icon && <it.icon className="ico" size={18} strokeWidth={2} style={it.color ? ({ "--nav-icon-color": it.color } as React.CSSProperties) : undefined} />}
                  {it.label}
                  {restricted && <Icon name="lock" size={12} style={{ marginLeft: "auto" }} />}
                  {!restricted && it.badgeKey === "pending" && pending > 0 && <span className="nav-badge">{pending}</span>}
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
