"use client";
import { useMemo } from "react";
import Link from "next/link";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import EntityFilter from "@/components/shared/EntityFilter";
import StatusBadge from "@/components/shared/StatusBadge";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import Icon from "@/components/shared/Icon";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import { fmtDate, money } from "@/lib/format";
import { BRANCH_EXPENSE_CATEGORIES, type BranchExpenseRow } from "@/lib/branchExpenses";

type Branch = { id: string; name: string };

const FILTER_DEFAULTS = { q: "", branch: "all", category: "all", currency: "all", from: "", to: "" };
const SORTERS = {
  number: (r: BranchExpenseRow) => r.seq, date: (r: BranchExpenseRow) => r.date, branch: (r: BranchExpenseRow) => r.branchName,
  report: (r: BranchExpenseRow) => r.dailyReportNumber, category: (r: BranchExpenseRow) => r.category,
  description: (r: BranchExpenseRow) => r.description, amount: (r: BranchExpenseRow) => r.amount,
  status: (r: BranchExpenseRow) => r.reportStatus, reportedBy: (r: BranchExpenseRow) => r.reportedByName,
};

// Deep link to the Daily Reports page filtered to exactly this branch + day — the same URL
// filter keys DailyReportsTable's own useUrlFilters reads (branchId/from/to).
function dailyReportHref(r: BranchExpenseRow): string {
  return `/reports-daily?${new URLSearchParams({ branchId: r.branchId, from: r.date, to: r.date }).toString()}`;
}

// The "Branch Expenses" tab of the Expenses page (2026-09-22 "Branch Expenses must be
// reporting-only") — a pure READ view over BranchExpense rows the Daily Report wizard already
// saved (see BranchExpense's own schema comment: this table never creates, edits, or deletes a
// record, only lib/branchExpenses.ts's getBranchExpenseRows). Reporting data only — no balance,
// no cash effect, nothing here is summed into any accounting figure. "Status" is the parent Daily
// Report's own status (a Branch Expense has no lifecycle of its own); "Actions" opens that report.
export default function BranchExpensesTable({ rows, branches, canExport }: { rows: BranchExpenseRow[]; branches: Branch[]; canExport?: boolean }) {
  const [{ q, branch, category, currency, from, to }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);

  const filtered = useMemo(() => rows.filter((r) => {
    if (branch !== "all" && r.branchId !== branch) return false;
    if (category !== "all" && r.category !== category) return false;
    if (currency !== "all" && r.currency !== currency) return false;
    if (q && !`${r.number} ${r.description} ${r.branchName} ${r.category} ${r.dailyReportNumber}`.toLowerCase().includes(q.toLowerCase())) return false;
    // Plain string comparison — r.date is "YYYY-MM-DD", never round-tripped through Date (see
    // lib/format.ts's fmtDate comment for why that shifts by a day for some browser timezones).
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  }), [rows, branch, category, currency, q, from, to]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS, { key: "date", dir: "desc" });
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  const totalCdf = useMemo(() => sorted.filter((r) => r.currency === "CDF").reduce((a, r) => a + r.amount, 0), [sorted]);
  const totalUsd = useMemo(() => sorted.filter((r) => r.currency === "USD").reduce((a, r) => a + r.amount, 0), [sorted]);
  const active = !!(q || branch !== "all" || category !== "all" || currency !== "all" || from || to);

  const exportColumns = ["Reference", "Date", "Branch", "Expense Description", "Category", "Amount CDF", "Amount USD", "Daily Report", "Status", "Reported By"];
  const exportRows = sorted.map((r) => [r.number, fmtDate(r.date), r.branchName, r.description, r.category, r.currency === "CDF" ? r.amount : 0, r.currency === "USD" ? r.amount : 0, r.dailyReportNumber, r.reportStatus === "approved" ? "Approved" : "Reported", r.reportedByName]);

  return (
    <div className="card" style={{ padding: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
        <div><h3 style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>Branch Expenses</h3><div className="sub" style={{ fontSize: 12.5, color: "var(--muted)" }}>Expenses reported by branches through Daily Reports — reporting only, no accounting effect</div></div>
      </div>

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 14 }}>
        <div className="fg" style={{ minWidth: 220 }}>
          <label className="field-label">Search</label>
          <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search description, branch, category, report…" />
        </div>
        <div className="fg"><label className="field-label">Branch</label><EntityFilter value={branch} onChange={(v) => setFilter("branch", v)} options={branches.map((b) => ({ value: b.id, label: b.name }))} /></div>
        <div className="fg"><label className="field-label">Category</label><EntityFilter value={category} onChange={(v) => setFilter("category", v)} options={BRANCH_EXPENSE_CATEGORIES.map((c) => ({ value: c, label: c }))} /></div>
        <div className="fg"><label className="field-label">Currency</label><EntityFilter value={currency} onChange={(v) => setFilter("currency", v)} options={[{ value: "CDF", label: "CDF" }, { value: "USD", label: "USD" }]} /></div>
        <div className="fg" style={{ minWidth: 140 }}><label className="field-label">Start date</label><input type="date" className="field" value={from} onChange={(e) => setFilter("from", e.target.value)} /></div>
        <div className="fg" style={{ minWidth: 140 }}><label className="field-label">End date</label><input type="date" className="field" value={to} onChange={(e) => setFilter("to", e.target.value)} /></div>
        {active && <button type="button" className="btn" onClick={resetFilters}><Icon name="x" size={14} className="ico" />Reset filters</button>}
        {canExport && <ExportToolbar filename="branch-expenses" title="Branch Expenses (reporting only)" columns={exportColumns} rows={exportRows} />}
      </div>

      <div className="review-block" style={{ marginBottom: 14 }}>
        <div className="review-line"><span className="rl">Total (this view)</span><span className="rv num">{money(totalCdf, "CDF")}{totalUsd ? ` · ${money(totalUsd, "USD")}` : ""}</span></div>
      </div>

      {rows.length === 0 ? (
        <EmptyState icon="coins" title="No branch expenses yet" description="Branch expenses reported through the Daily Report's Expenses step will appear here." />
      ) : sorted.length === 0 ? (
        <EmptyState icon="coins" title="No branch expenses match this search" action={<button type="button" className="btn" onClick={resetFilters}>Reset filters</button>} />
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr>
              {h("Ref", "number")}{h("Date", "date")}{h("Branch", "branch")}{h("Expense Description", "description")}{h("Category", "category")}
              {h("Amount CDF", "amount", "num")}<th className="num">Amount USD</th>{h("Daily Report", "report")}{h("Status", "status")}<th>Actions</th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.id}>
                  <td className="t-sub" style={{ fontFamily: "var(--mono)" }}>{r.number}</td>
                  <td className="num">{fmtDate(r.date)}</td>
                  <td className="t-name">{r.branchName}</td>
                  <td className="t-sub">{r.description}</td>
                  <td className="t-sub">{r.category}</td>
                  <td className="num">{r.currency === "CDF" ? money(r.amount, "CDF") : "—"}</td>
                  <td className="num">{r.currency === "USD" ? money(r.amount, "USD") : "—"}</td>
                  <td className="t-sub" style={{ fontFamily: "var(--mono)" }}><Link href={dailyReportHref(r)} title={`Reported by ${r.reportedByName} — open this Daily Report`}>{r.dailyReportNumber}</Link></td>
                  <td><StatusBadge status={r.reportStatus} tone={r.reportStatus === "approved" ? "approved" : "pending"} label={r.reportStatus === "approved" ? "Approved" : "Reported"} /></td>
                  <td><Link href={dailyReportHref(r)} className="icon-btn" title="Open the Daily Report this expense came from" aria-label="Open Daily Report"><Icon name="eye" size={15} /></Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
