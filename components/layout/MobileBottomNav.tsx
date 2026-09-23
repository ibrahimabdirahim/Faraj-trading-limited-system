"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutDashboard, FileBarChart, Boxes, Menu, Building2, ClipboardList, ArrowLeftRight } from "lucide-react";
import type { PermissionMap, Module } from "@/lib/permissionTypes";
import { matchesRoute } from "./Sidebar";

// Deliberately only 3 primary destinations + "More" (2026-09-19 "Mobile UI Rebuild" — was
// Home/Reports/Tasks/Goals) — NOT a mirror of the full desktop Sidebar (that would just be a
// cramped, unreadable version of it). "Reports" here means the Reports Center (/reports), not
// Daily Reports — Daily Reports still lives one tap away behind "More", same as every other
// module. "Stock" is this app's existing Inventory module, relabeled only for this short nav
// slot. Everything else lives behind "More", which opens the EXACT SAME mobile drawer as
// Topbar's hamburger (see the shared #mobile-nav checkbox in app/(app)/layout.tsx) — not a
// second nav list to keep in sync.
const ITEMS: { href: string; label: string; icon: typeof LayoutDashboard; module: Module }[] = [
  { href: "/dashboard", label: "Home", icon: LayoutDashboard, module: "dashboard" },
  { href: "/reports", label: "Reports", icon: FileBarChart, module: "reports" },
  { href: "/inventory", label: "Stock", icon: Boxes, module: "inventory" },
];

// Same permission-gating convention as Sidebar (dim + lock-cursor rather than hide) — reused,
// not duplicated: `permissions` is the same PermissionMap prop the layout already resolves once
// and passes to Sidebar, threaded here unchanged. Only rendered/relevant below the 768px mobile
// breakpoint (see .mobile-bottom-nav in globals.css, display:none above that width) — always
// mounted so there's no layout shift crossing the breakpoint, just hidden via CSS on larger
// screens exactly like the mobile nav drawer's own checkbox/backdrop already are.
// Branch Manager (2026-09-23): the same four destinations as BRANCH_MANAGER_NAV in Sidebar.tsx —
// "Reports" is Daily Reports here (that role has no Reports Center in its workspace). "More"
// still opens the same drawer, which for this role IS the four-item Branch Manager sidebar with
// Settings/Logout — never the company-wide list.
const BRANCH_MANAGER_ITEMS: typeof ITEMS = [
  { href: "/branch-manager/dashboard", label: "Dashboard", icon: LayoutDashboard, module: "dashboard" },
  { href: "/branch-manager/my-branch", label: "My Branch", icon: Building2, module: "dashboard" },
  { href: "/branch-manager/daily-reports", label: "Reports", icon: ClipboardList, module: "daily-reports" },
  { href: "/branch-manager/transactions", label: "Transactions", icon: ArrowLeftRight, module: "dashboard" },
];

export default function MobileBottomNav({ permissions, pending, roleKey }: { permissions: PermissionMap; pending: number; roleKey?: string | null }) {
  const path = usePathname();
  const items = roleKey === "branch_manager" ? BRANCH_MANAGER_ITEMS : ITEMS;
  return (
    <nav className="mobile-bottom-nav" aria-label="Primary">
      {items.map((it) => {
        const restricted = !permissions[it.module]?.view;
        const active = matchesRoute(path, it.href);
        return (
          <Link
            key={it.href} href={it.href}
            className={`mbn-item ${active ? "active" : ""}`}
            style={restricted ? { opacity: 0.5 } : undefined}
            title={restricted ? "Access restricted — click to see what's needed" : undefined}
          >
            <span className="mbn-item-ico">
              <it.icon size={20} strokeWidth={2} />
            </span>
            {it.label}
          </Link>
        );
      })}
      {/* Same #mobile-nav checkbox Topbar's hamburger already toggles — opens the full Sidebar as
          a drawer, listing every remaining module with the exact same permission dimming. Daily
          Reports' own "N branches still to report today" count (previously shown as a badge on
          this nav's own Reports tab, before that tab pointed at Daily Reports) now surfaces here
          instead, since Daily Reports itself lives inside this drawer. */}
      <label htmlFor="mobile-nav" className="mbn-item" aria-label="More">
        <span className="mbn-item-ico">
          <Menu size={20} strokeWidth={2} />
          {pending > 0 && <span className="mbn-badge">{pending > 9 ? "9+" : pending}</span>}
        </span>
        More
      </label>
    </nav>
  );
}
