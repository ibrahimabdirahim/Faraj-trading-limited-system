import Link from "next/link";
import Icon from "@/components/shared/Icon";

// Mobile-only Quick Actions row (§9, 2026-09-19 "Mobile UI Rebuild") — hidden on desktop via CSS
// (.dash-quick-actions, app/globals.css), same "additive markup, CSS-gated" pattern as
// .mobile-branch-list elsewhere on this page. Every tile links to the EXISTING page that already
// has its own "+ New"/record action — this never adds a new server action, form, or route; it's
// one tap closer to a destination the Sidebar/desktop nav already reaches. Gated per-tile on the
// same module:view permission (customers/expense-management/suppliers) DashboardPage already
// resolves for its own KPI row (canSuppliers/canCustomers) — canExpense is the one addition,
// mirroring how those two are already fetched, never a new permission concept.
export default function DashboardQuickActions({ canCustomers, canExpense, canSuppliers }: { canCustomers: boolean; canExpense: boolean; canSuppliers: boolean }) {
  const ACTIONS = [
    { href: "/customers/sales", label: "New Sale", icon: "plus", color: "var(--brand)", show: canCustomers },
    { href: "/finance/expenses", label: "New Expense", icon: "plus", color: "var(--crit)", show: canExpense },
    { href: "/customers/payments", label: "Receive Payment", icon: "coins", color: "var(--good)", show: canCustomers },
    { href: "/suppliers/goods-received", label: "Goods Received", icon: "inventory", color: "var(--info)", show: canSuppliers },
  ];
  const visible = ACTIONS.filter((a) => a.show);
  if (visible.length === 0) return null;
  return (
    <div className="dash-quick-actions">
      <div className="dash-quick-actions-head">
        <span className="report-section-title" style={{ margin: 0 }}>Quick Actions</span>
      </div>
      <div className="dash-quick-actions-grid">
        {visible.map((a) => (
          <Link key={a.href} href={a.href} className="dash-quick-action">
            <span className="dash-quick-action-ico" style={{ background: `color-mix(in srgb, ${a.color} 16%, transparent)`, color: a.color }}>
              <Icon name={a.icon} size={16} />
            </span>
            {a.label}
          </Link>
        ))}
      </div>
    </div>
  );
}
