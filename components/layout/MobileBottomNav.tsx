"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutDashboard, ClipboardList, CheckSquare, Target, Menu } from "lucide-react";
import type { PermissionMap, Module } from "@/lib/permissionTypes";
import { matchesRoute } from "./Sidebar";

// Deliberately only 4 primary destinations + "More" — NOT a mirror of the full desktop Sidebar
// (that would just be a cramped, unreadable version of it). These 4 are the highest-frequency
// destinations for a day-to-day user; everything else (Branches, Suppliers, Inventory, Product
// Distribution, Expenses, Users, Settings, ...) lives one tap away behind "More", which opens the
// EXACT SAME mobile drawer as Topbar's hamburger (see the shared #mobile-nav checkbox in
// app/(app)/layout.tsx) — not a second nav list to keep in sync.
const ITEMS: { href: string; label: string; icon: typeof LayoutDashboard; module: Module; badgeKey?: "pending" }[] = [
  { href: "/", label: "Home", icon: LayoutDashboard, module: "dashboard" },
  { href: "/reports-daily", label: "Reports", icon: ClipboardList, module: "daily-reports", badgeKey: "pending" },
  { href: "/tasks-goals/tasks", label: "Tasks", icon: CheckSquare, module: "tasks" },
  { href: "/tasks-goals/goals", label: "Goals", icon: Target, module: "goals" },
];

// Same permission-gating convention as Sidebar (dim + lock-cursor rather than hide) — reused,
// not duplicated: `permissions` is the same PermissionMap prop the layout already resolves once
// and passes to Sidebar, threaded here unchanged. Only rendered/relevant below the 768px mobile
// breakpoint (see .mobile-bottom-nav in globals.css, display:none above that width) — always
// mounted so there's no layout shift crossing the breakpoint, just hidden via CSS on larger
// screens exactly like the mobile nav drawer's own checkbox/backdrop already are.
export default function MobileBottomNav({ permissions, pending }: { permissions: PermissionMap; pending: number }) {
  const path = usePathname();
  return (
    <nav className="mobile-bottom-nav" aria-label="Primary">
      {ITEMS.map((it) => {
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
              {!restricted && it.badgeKey === "pending" && pending > 0 && <span className="mbn-badge">{pending > 9 ? "9+" : pending}</span>}
            </span>
            {it.label}
          </Link>
        );
      })}
      {/* Same #mobile-nav checkbox Topbar's hamburger already toggles — opens the full Sidebar as
          a drawer, listing every remaining module with the exact same permission dimming. */}
      <label htmlFor="mobile-nav" className="mbn-item" aria-label="More">
        <span className="mbn-item-ico"><Menu size={20} strokeWidth={2} /></span>
        More
      </label>
    </nav>
  );
}
