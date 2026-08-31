import { fmt } from "@/lib/format";
import Icon from "@/components/shared/Icon";
import ExpenseBreakdownChart from "@/components/dashboard/ExpenseBreakdownChart";
import ExpensePaymentTypeChart from "./ExpensePaymentTypeChart";

type CategoryRow = { categoryName: string; color: string | null; cdf: number; usd: number };
type PaymentTypeRow = { paymentMethod: string; cdf: number; usd: number };

// The Analytics row BELOW the Expenses table (never a narrow sidebar beside it — that's what
// squeezed the table into a 320px column, see ExpensesTable.tsx's own note) — every figure here
// comes from the exact same getCompanyExpenseBreakdown/getCompanyExpensePaymentTypeBreakdown calls
// the page itself made for this same [monthStart, monthEnd) window (see
// app/(app)/finance/expenses/page.tsx), never a second, independently-derived total — so this
// panel can never disagree with the KPI cards above the table, which read the same approved-only,
// same-month boundary from getExpenseManagementDashboardSummary.
export default function ExpenseSummaryPanel({ monthCdf, monthUsd, byCategory, byPaymentType }: {
  monthCdf: number; monthUsd: number; byCategory: CategoryRow[]; byPaymentType: PaymentTypeRow[];
}) {
  return (
    <div className="expenses-summary-grid">
      <div className="card" style={{ padding: 16 }}>
        <div className="report-section-title" style={{ marginBottom: 10 }}><Icon name="coins" size={13} />Summary This Month</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div>
            <div style={{ fontSize: 10.5, color: "var(--muted)", textTransform: "uppercase", letterSpacing: ".04em" }}>Total (CDF)</div>
            <div className="num" style={{ fontSize: 20, fontWeight: 700 }}>{fmt(monthCdf)}</div>
          </div>
          <div>
            <div style={{ fontSize: 10.5, color: "var(--muted)", textTransform: "uppercase", letterSpacing: ".04em" }}>Total (USD)</div>
            <div className="num" style={{ fontSize: 20, fontWeight: 700 }}>${fmt(monthUsd, 2)}</div>
          </div>
        </div>
      </div>

      <div className="card" style={{ padding: 16 }}>
        <div className="report-section-title" style={{ marginBottom: 10 }}><Icon name="bars" size={13} />Top Categories (CDF)</div>
        {byCategory.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--muted)" }}>No approved expenses this month.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {byCategory.slice(0, 6).map((c) => {
              const top = byCategory[0]?.cdf || 1;
              return (
                <div key={c.categoryName}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 3 }}>
                    <span>{c.categoryName}</span>
                    <span className="num" style={{ fontWeight: 600 }}>{fmt(c.cdf)}</span>
                  </div>
                  <div style={{ height: 4, borderRadius: 2, background: "var(--border)", overflow: "hidden" }}>
                    <div style={{ height: "100%", width: `${Math.max(4, (c.cdf / top) * 100)}%`, background: c.color || "var(--brand)", borderRadius: 2 }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ExpenseBreakdownChart byCategory={byCategory} totalCdf={monthCdf} totalUsd={monthUsd} masked={false} />
      <ExpensePaymentTypeChart byPaymentType={byPaymentType} totalCdf={monthCdf} totalUsd={monthUsd} />
    </div>
  );
}
