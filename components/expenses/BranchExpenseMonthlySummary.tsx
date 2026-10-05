"use client";
import { useMemo, useState } from "react";
import EntityFilter from "@/components/shared/EntityFilter";
import ExportToolbar from "@/components/shared/ExportToolbar";
import Icon from "@/components/shared/Icon";
import { fmtDate, money, todayInZone } from "@/lib/format";
import { BRANCH_EXPENSE_CATEGORIES, foldBranchExpensesByBranch, branchExpenseGrandTotals, type BranchExpenseRow } from "@/lib/branchExpenses";

type Branch = { id: string; name: string };

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function monthKey(y: number, m: number): string {
  return `${y}-${String(m).padStart(2, "0")}`;
}

// The monthly "how much did each branch report" summary (§8/§9 of the "Branch Expenses must be
// reporting-only" ticket) — folds the SAME `rows` prop BranchExpensesTable reads (no second
// query, no second record). `rows` is every BranchExpense the caller is authorized to see;
// filtering to one month/year/branch/category is done here, client-side, exactly like the record
// table does for its own filters.
export default function BranchExpenseMonthlySummary({ rows, branches, tz }: { rows: BranchExpenseRow[]; branches: Branch[]; tz: string }) {
  // Computed once, not on every render — a fresh `new Date()` reference on each render would
  // otherwise defeat the `years` memoization below.
  // The business month/year (todayInZone), never the viewer's device clock.
  const [currentMonth] = useState(() => Number(todayInZone(tz).slice(5, 7)));
  const [currentYear] = useState(() => Number(todayInZone(tz).slice(0, 4)));
  const [month, setMonth] = useState(currentMonth);
  const [year, setYear] = useState(currentYear);
  const [branchId, setBranchId] = useState("all");
  const [category, setCategory] = useState("all");
  const [viewing, setViewing] = useState<{ branchId: string; branchName: string } | null>(null);

  const years = useMemo(() => {
    const ys = new Set(rows.map((r) => Number(r.date.slice(0, 4))));
    ys.add(currentYear);
    return [...ys].sort((a, b) => b - a);
  }, [rows, currentYear]);

  const monthRows = useMemo(() => rows.filter((r) => {
    if (r.date.slice(0, 7) !== monthKey(year, month)) return false;
    if (branchId !== "all" && r.branchId !== branchId) return false;
    if (category !== "all" && r.category !== category) return false;
    return true;
  }), [rows, year, month, branchId, category]);

  const summary = useMemo(() => foldBranchExpensesByBranch(monthRows), [monthRows]);
  const grandTotal = useMemo(() => branchExpenseGrandTotals(monthRows), [monthRows]);

  const exportColumns = ["Branch", "CDF", "USD"];
  const exportRows = summary.map((r) => [r.branchName, r.totals.find((t) => t.currency === "CDF")?.amount ?? 0, r.totals.find((t) => t.currency === "USD")?.amount ?? 0]);
  exportRows.push(["TOTAL", grandTotal.find((t) => t.currency === "CDF")?.amount ?? 0, grandTotal.find((t) => t.currency === "USD")?.amount ?? 0]);

  const detailRows = useMemo(() => viewing ? monthRows.filter((r) => r.branchId === viewing.branchId) : [], [monthRows, viewing]);
  const detailTotals = useMemo(() => branchExpenseGrandTotals(detailRows), [detailRows]);

  return (
    <div className="card" style={{ padding: 16, marginBottom: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
        <div><h3 style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>Branch Expense Summary — {MONTH_NAMES[month - 1]} {year}</h3><div className="sub" style={{ fontSize: 12.5, color: "var(--muted)" }}>How much each branch reported spending this month — reporting only</div></div>
      </div>

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 14 }}>
        <div className="fg"><label className="field-label">Month</label>
          <select className="field" value={month} onChange={(e) => setMonth(Number(e.target.value))}>{MONTH_NAMES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select>
        </div>
        <div className="fg"><label className="field-label">Year</label>
          <select className="field" value={year} onChange={(e) => setYear(Number(e.target.value))}>{years.map((y) => <option key={y} value={y}>{y}</option>)}</select>
        </div>
        <div className="fg"><label className="field-label">Branch</label><EntityFilter value={branchId} onChange={setBranchId} options={branches.map((b) => ({ value: b.id, label: b.name }))} /></div>
        <div className="fg"><label className="field-label">Category</label><EntityFilter value={category} onChange={setCategory} options={BRANCH_EXPENSE_CATEGORIES.map((c) => ({ value: c, label: c }))} /></div>
        <ExportToolbar filename={`branch-expense-summary-${year}-${String(month).padStart(2, "0")}`} title={`Branch Expense Summary — ${MONTH_NAMES[month - 1]} ${year}`} columns={exportColumns} rows={exportRows} />
      </div>

      {summary.length === 0 ? (
        <div style={{ fontSize: 13, color: "var(--muted)", padding: "12px 0" }}>No branch expenses reported for {MONTH_NAMES[month - 1]} {year}.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Branch</th><th className="num">Expenses</th><th></th></tr></thead>
            <tbody>
              {summary.map((r) => (
                <tr key={r.branchId}>
                  <td className="t-name">{r.branchName}</td>
                  <td className="num">{r.totals.map((t) => money(t.amount, t.currency as "CDF" | "USD")).join(" · ")}</td>
                  <td><button type="button" className="btn" style={{ padding: "4px 10px", fontSize: 12 }} onClick={() => setViewing({ branchId: r.branchId, branchName: r.branchName })}>View Details</button></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="report-totals-row"><td>Total</td><td className="num">{grandTotal.map((t) => money(t.amount, t.currency as "CDF" | "USD")).join(" · ")}</td><td></td></tr></tfoot>
          </table>
        </div>
      )}

      {viewing && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setViewing(null); }}>
          <div className="modal" style={{ maxWidth: 560 }}>
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{viewing.branchName} — {MONTH_NAMES[month - 1]} {year}</h3>
              <button type="button" className="close" onClick={() => setViewing(null)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              {detailRows.length === 0 ? (
                <div style={{ fontSize: 13, color: "var(--muted)" }}>No branch expenses reported this month.</div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Date</th><th>Category</th><th>Description</th><th className="num">Amount</th></tr></thead>
                    <tbody>
                      {detailRows.map((r) => (
                        <tr key={r.id}>
                          <td className="num">{fmtDate(r.date)}</td>
                          <td className="t-sub">{r.category}</td>
                          <td className="t-sub">{r.description}</td>
                          <td className="num">{money(r.amount, r.currency as "CDF" | "USD")}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot><tr className="report-totals-row"><td colSpan={3}>Monthly Total</td><td className="num">{detailTotals.map((t) => money(t.amount, t.currency as "CDF" | "USD")).join(" · ")}</td></tr></tfoot>
                  </table>
                </div>
              )}
            </div>
            <div className="modal-foot"><button type="button" className="btn btn-primary" onClick={() => setViewing(null)}>Close</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
