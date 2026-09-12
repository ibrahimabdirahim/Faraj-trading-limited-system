"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/customers", label: "Customers" },
  { href: "/customers/sales", label: "Sales" },
  { href: "/customers/payments", label: "Payments" },
  { href: "/customers/statements", label: "Statements" },
  { href: "/customers/reports", label: "Reports" },
];

// Mirrors SupplierTabs exactly — the same grouped-operation tab-bar pattern (§2/§29 of the
// Customers feature spec: "[ Customers ] [ Sales ] [ Payments ] [ Statements ]").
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
