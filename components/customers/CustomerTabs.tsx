"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/customers", label: "Customers" },
  { href: "/customers/sales", label: "Sales" },
  { href: "/customers/payments", label: "Payments" },
  { href: "/customers/statements", label: "Statements" },
];

// Mirrors SupplierTabs exactly — the same grouped-operation tab-bar pattern (§2/§29 of the
// Customers feature spec: "[ Customers ] [ Sales ] [ Payments ] [ Statements ]"). The "Reports"
// tab was removed from this bar on 2026-10-07 (owner request); the /customers/reports page itself
// is untouched and still reachable from the Reports Center / its own URL.
export default function CustomerTabs() {
  const path = usePathname();
  return (
    <div className="supplier-tabs">
      {TABS.map((t) => {
        const active = t.href === "/customers" ? path === "/customers" : path.startsWith(t.href);
        return (
          <Link key={t.href} href={t.href} className={`supplier-tab ${active ? "active" : ""}`}>
            {t.label}
          </Link>
        );
      })}
    </div>
  );
}
