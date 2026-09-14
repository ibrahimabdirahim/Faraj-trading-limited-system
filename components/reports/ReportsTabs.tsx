"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

// Top-level Reports Center tab bar (2026-09-15 Reports UI/UX redesign) — copies
// SupplierTabs/BranchAccountsTabs' own pattern verbatim (same "supplier-tabs"/"supplier-tab"
// classes, same usePathname exact-match-on-root rule), purely a navigation shell: every tab links
// to an existing or newly-relocated PAGE that does its own permission gating and data fetching —
// this component never reads permissions or data itself. "/reports" (Management Reports) is the
// only exact-match root; every other tab uses startsWith so a sub-route (e.g. a future
// /reports/inventory/[x]) still highlights its own tab.
const TABS = [
  { href: "/reports", label: "Management Reports" },
  { href: "/reports/statements", label: "Financial Statements" },
  { href: "/reports/inventory", label: "Inventory Reports" },
  { href: "/reports/operations", label: "Operational Reports" },
  { href: "/reports/history", label: "Saved Reports" },
];

export default function ReportsTabs() {
  const path = usePathname();
  return (
    <div className="reports-pill-tabs">
      {TABS.map((t) => {
        // "/reports/statement-history" (Saved Statements) is conceptually part of the same
        // "Saved Reports" tab as "/reports/history" (Saved Reports) — two separate existing
        // routes/models (GeneratedReport vs SavedStatement, see each page's own comment), kept
        // as two pages rather than merged, but both should read as "still on Saved Reports."
        const active = t.href === "/reports"
          ? path === "/reports"
          : t.href === "/reports/history"
            ? path.startsWith("/reports/history") || path.startsWith("/reports/statement-history")
            : path.startsWith(t.href);
        return (
          <Link key={t.href} href={t.href} className={`reports-pill-tab ${active ? "active" : ""}`}>
            {t.label}
          </Link>
        );
      })}
    </div>
  );
}
