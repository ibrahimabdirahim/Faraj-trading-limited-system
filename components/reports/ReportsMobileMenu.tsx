import Link from "next/link";
import Icon from "@/components/shared/Icon";

// Mobile-only Reports menu (§14, 2026-09-19 "Mobile UI Rebuild") — hidden on desktop via CSS
// (.reports-mobile-menu, app/globals.css), which already has ReportsTabs + the full worksheet.
// Every link below is the SAME real route/slug the desktop report picker (ReportToolbar's own
// dropdown) already reaches — `auto=1` is the existing "auto-generate on arrival" convention the
// Dashboard's own KPI links already use throughout this app, never a new report or route.
// "Management Summary" and "General Report" both point at the one real overview report
// (/reports) — this app has no second, separate "management summary" report to link to instead.
const ITEMS: { label: string; desc: string; href: string; module: "reports" | "suppliers" | "branches" | "customers" | "inventory" | "expense-management" }[] = [
  { label: "General Report", desc: "Full business overview", href: "/reports", module: "reports" },
  { label: "Cash Flow Report", desc: "Inflows and outflows", href: "/reports/operations?slug=cash&auto=1", module: "reports" },
  { label: "Branch Statement", desc: "Branch financial statement", href: "/reports/statements?kind=branch&auto=1", module: "branches" },
  { label: "Supplier Statement", desc: "Supplier balances and payments", href: "/reports/statements?kind=supplier&auto=1", module: "suppliers" },
  { label: "Customer Statement", desc: "Customer balances and payments", href: "/reports/statements?kind=customer&auto=1", module: "customers" },
  { label: "Declarer Statement", desc: "Declarer balances and payments", href: "/reports/statements?kind=declarer&auto=1", module: "suppliers" },
  { label: "Inventory Report", desc: "Stock and products", href: "/reports/inventory?slug=inventory&auto=1", module: "inventory" },
  { label: "Expense Report", desc: "All expenses", href: "/reports/operations?slug=company-expense&auto=1", module: "expense-management" },
  { label: "Daily Report", desc: "Daily operations summary", href: "/reports/operations?slug=daily&auto=1", module: "reports" },
  { label: "Management Summary", desc: "High-level overview", href: "/reports", module: "reports" },
];

export default function ReportsMobileMenu({ canSuppliers, canBranches, canCustomers, canInventory, canExpense }: {
  canSuppliers: boolean; canBranches: boolean; canCustomers: boolean; canInventory: boolean; canExpense: boolean;
}) {
  const gate: Record<string, boolean> = { reports: true, suppliers: canSuppliers, branches: canBranches, customers: canCustomers, inventory: canInventory, "expense-management": canExpense };
  const visible = ITEMS.filter((i) => gate[i.module]);
  return (
    <div className="reports-mobile-menu">
      {visible.map((i) => (
        <Link key={i.label} href={i.href} className="rmm-item">
          <span className="rmm-item-ico"><Icon name="file" size={16} /></span>
          <span className="rmm-item-text">
            <span className="rmm-item-title">{i.label}</span>
            <span className="rmm-item-desc">{i.desc}</span>
          </span>
          <Icon name="chevronDown" size={14} className="rmm-item-chevron" style={{ transform: "rotate(-90deg)" }} />
        </Link>
      ))}
    </div>
  );
}
