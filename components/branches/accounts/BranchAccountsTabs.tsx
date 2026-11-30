"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

// Shared by the existing /branches dashboard AND every Branch Accounts page — clicking
// "Branches" in the sidebar lands on /branches, which shows this same bar with "Overview"
// active, so the new sections are reachable in one click rather than hidden behind a
// secondary button. The existing performance dashboard's content is untouched, just now
// framed as this bar's first tab instead of the page's only content.
const TABS = [
  { href: "/branches", label: "Overview" },
  { href: "/branches/accounts", label: "Branch List" },
  { href: "/branches/accounts/dispatch", label: "Goods Dispatched" },
  { href: "/branches/accounts/payments", label: "Cash Collection" },
  { href: "/branches/accounts/goods-settlement", label: "Goods Settlement" },
  { href: "/branches/accounts/report", label: "Settlement Report" },
];

export default function BranchAccountsTabs() {
  const path = usePathname();
  return (
    <div className="supplier-tabs">
      {TABS.map((t) => {
        const active = path === t.href;
        return (
          <Link key={t.href} href={t.href} className={`supplier-tab ${active ? "active" : ""}`}>
            {t.label}
          </Link>
        );
      })}
    </div>
  );
}
