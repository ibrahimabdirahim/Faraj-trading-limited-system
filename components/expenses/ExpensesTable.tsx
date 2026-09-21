"use client";
import { useMemo, useState } from "react";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import EntityFilter from "@/components/shared/EntityFilter";
import StatusBadge from "@/components/shared/StatusBadge";
import SortableHeader, { makeSortableHeader } from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import { fmt, fmtDate, money, companyExpenseNumber } from "@/lib/format";
import ExpenseRowActions from "./ExpenseRowActions";
import { presetRange } from "@/components/reports/ReportToolbar";

type Category = { id: string; name: string };
type Branch = { id: string; name: string };

export type ExpenseListRow = {
  id: string; seq: number; date: string; categoryName: string; description: string;
  vendorName: string; branchId: string | null; branchName: string | null; currency: string; amount: number;
  paymentMethod: string; status: string; createdByName: string;
};

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };
const STATUS_TONE = { draft: "missing", submitted: "pending", approved: "approved", rejected: "blocked", cancelled: "blocked" } as const;

const FILTER_DEFAULTS = { q: "", status: "", branch: "all", category: "all", method: "all", from: "", to: "" };
// r.date is a "YYYY-MM-DD" string — sorted/compared as a STRING (lexicographic order on
// zero-padded ISO dates is chronological order), never via a Date object (see lib/format.ts's
// fmtDate comment for why that shifts by a day for some browser timezones). Module-level, not
// inline — useSortableRows depends on this staying stable across renders.
const SORTERS = {
  seq: (r: ExpenseListRow) => r.seq, date: (r: ExpenseListRow) => r.date, category: (r: ExpenseListRow) => r.categoryName,
  description: (r: ExpenseListRow) => r.description, vendor: (r: ExpenseListRow) => r.vendorName,
  branch: (r: ExpenseListRow) => r.branchName || "Head Office", amount: (r: ExpenseListRow) => r.amount,
  method: (r: ExpenseListRow) => r.paymentMethod, status: (r: ExpenseListRow) => r.status, user: (r: ExpenseListRow) => r.createdByName,
};
const PAGE_SIZE_OPTIONS = [15, 30, 50];

export default function ExpensesTable({
  rows, categories, branches, canEdit, canApprove, canDelete, canExport, tz,
}: {
  rows: ExpenseListRow[]; categories: Category[]; branches: Branch[];
  canEdit: boolean; canApprove: boolean; canDelete: boolean; canExport?: boolean; tz: string;
}) {
  const [{ q, status, branch, category, method, from, to }, setFilter] = useUrlFilters(FILTER_DEFAULTS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE_OPTIONS[0]);

  // Payment types offered in the filter come from what's actually been recorded, not a
  // hand-duplicated copy of NewExpenseForm's own PAYMENT_METHODS list — stays correct on its own
  // if a method is ever added at the data level without a matching code change here.
  const paymentTypes = useMemo(() => [...new Set(rows.map((r) => r.paymentMethod))].sort(), [rows]);

  const filtered = useMemo(() => rows.filter((r) => {
    if (status && r.status !== status) return false;
    if (branch !== "all" && (r.branchId ?? "head-office") !== branch) return false;
    if (category !== "all" && r.categoryName !== category) return false;
    if (method !== "all" && r.paymentMethod !== method) return false;
    if (q && !`${r.description} ${r.vendorName} ${r.categoryName}`.toLowerCase().includes(q.toLowerCase())) return false;
    // Plain string comparison — never round-tripped through Date (see SORTERS' comment above).
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  }), [rows, status, branch, category, method, q, from, to]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS, { key: "date", dir: "desc" });

  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  // Totals over the currently visible (filtered/sorted) rows, CDF/USD summed independently — an
  // expense is single-currency per row, so this is just a per-currency bucket sum.
  const totalCdf = useMemo(() => sorted.filter((r) => r.currency === "CDF").reduce((a, r) => a + r.amount, 0), [sorted]);
  const totalUsd = useMemo(() => sorted.filter((r) => r.currency === "USD").reduce((a, r) => a + r.amount, 0), [sorted]);

  // Clamped, not effect-reset — narrowing a filter or changing page size never strands the user
  // on a now-empty page N; the displayed page silently steps back to the last valid one instead
  // of needing a render-triggering effect to "fix" the stored page number after the fact.
  const pageCount = Math.max(1, Math.ceil(sorted.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageRows = sorted.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const exportColumns = ["Reference", "Date", "Category", "Description", "Vendor", "Branch", "Amount", "Currency", "Method", "Status", "Recorded By"];
  const exportRows = sorted.map((r) => [companyExpenseNumber(r.seq), fmtDate(r.date), r.categoryName, r.description, r.vendorName || "—", r.branchName || "Head Office", r.amount, r.currency, r.paymentMethod, STATUS_LABEL[r.status] ?? r.status, r.createdByName]);

  if (rows.length === 0) {
    return <EmptyState icon="coins" title="No expenses yet" description="Record a Head Office expense — rent, salaries, utilities — to track it separately from branch Daily Reports." />;
  }

  return (
    // A single wrapping element, not a bare Fragment — this component's filter toolbar, table
    // card, and pagination bar are three separate top-level pieces; without this wrapper they'd
    // render as three separate DOM siblings wherever this component is placed, which breaks badly
    // if a parent ever lays this out as a multi-column grid/flex row (each piece would land in
    // its own column instead of staying together as one block).
    <div className="expenses-table-block">
      {/* Mobile-only quick date filter (§12) — sets the SAME from/to URL filter state the desktop
          date-range inputs below already own (never a second date concept), computed via
          ReportToolbar.tsx's own presetRange (the exact function the Reports Center's period
          filter already uses) rather than a new date calculation. */}
      <div className="exp-mobile-quickdate">
        {(["", "today", "week", "month"] as const).map((p) => {
          const active = p === "" ? !from && !to : (() => { const r = presetRange(p, tz); return from === r.from && to === r.to; })();
          return (
            <button
              key={p || "all"} type="button" className={`btn ${active ? "btn-primary" : ""}`}
              onClick={() => { if (p === "") { setFilter("from", ""); setFilter("to", ""); } else { const r = presetRange(p, tz); setFilter("from", r.from); setFilter("to", r.to); } }}
            >
              {p === "" ? "All" : p === "today" ? "Today" : p === "week" ? "This Week" : "This Month"}
            </button>
          );
        })}
      </div>
      <div style={{ display: "flex", gap: 10, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        {["", "draft", "submitted", "approved", "rejected", "cancelled"].map((s) => (
          <button key={s || "all"} className={`btn ${status === s ? "btn-primary" : ""}`} style={{ padding: "6px 12px", fontSize: 12.5 }} onClick={() => setFilter("status", s)}>
            {s ? STATUS_LABEL[s] : "All"}
          </button>
        ))}
        <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search expenses…" width={220} />
        <EntityFilter value={branch} onChange={(v) => setFilter("branch", v)} allLabel="All branches" options={[{ value: "head-office", label: "Head Office" }, ...branches.map((b) => ({ value: b.id, label: b.name }))]} />
        <EntityFilter value={category} onChange={(v) => setFilter("category", v)} allLabel="All categories" options={categories.map((c) => ({ value: c.name, label: c.name }))} />
        <EntityFilter value={method} onChange={(v) => setFilter("method", v)} allLabel="All payment types" options={paymentTypes.map((m) => ({ value: m, label: m }))} />
        <input type="date" className="field" style={{ width: "auto" }} value={from} onChange={(e) => setFilter("from", e.target.value)} aria-label="Start date" />
        <span style={{ color: "var(--muted)", fontSize: 12.5 }}>to</span>
        <input type="date" className="field" style={{ width: "auto" }} value={to} onChange={(e) => setFilter("to", e.target.value)} aria-label="End date" />
        {canExport && sorted.length > 0 && <ExportToolbar filename="company-expenses" title="Company Expenses" columns={exportColumns} rows={exportRows} />}
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="search" title="No expenses match these filters" />
      ) : (
        <>
          <div className="card table-wrap expenses-table-desktop">
            <table>
              <thead><tr>
                {h("Reference", "seq")}
                <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
                {h("Category", "category")}{h("Description", "description")}{h("Vendor", "vendor")}{h("Branch", "branch")}
                <SortableHeader label="Amount" sortKey="amount" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
                {h("Method", "method")}{h("Status", "status")}{h("Recorded By", "user")}<th></th>
              </tr></thead>
              <tbody>
                {pageRows.map((r) => (
                  <tr key={r.id}>
                    <td className="t-name" style={{ fontFamily: "var(--mono)" }}>{companyExpenseNumber(r.seq)}</td>
                    <td className="num">{fmtDate(r.date)}</td>
                    <td><span className="prod-cat">{r.categoryName}</span></td>
                    <td className="t-sub">{r.description}</td>
                    <td className="t-sub">{r.vendorName || "—"}</td>
                    <td className="t-sub">{r.branchName || "Head Office"}</td>
                    <td className="num" style={{ fontWeight: 600 }}>{money(r.amount, r.currency as "CDF" | "USD")}</td>
                    <td className="t-sub">{r.paymentMethod}</td>
                    <td><StatusBadge status={r.status} tone={STATUS_TONE[r.status as keyof typeof STATUS_TONE] ?? "missing"} label={STATUS_LABEL[r.status] ?? r.status} /></td>
                    <td className="t-sub">{r.createdByName}</td>
                    <td><ExpenseRowActions row={r} categories={categories} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} tz={tz} /></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr className="report-totals-row">
                <td colSpan={6}>TOTAL — ALL FILTERED RESULTS</td>
                <td className="num">{totalCdf > 0 ? `${fmt(totalCdf)} FC` : ""}{totalCdf > 0 && totalUsd > 0 ? " · " : ""}{totalUsd > 0 ? `$${fmt(totalUsd)}` : ""}{totalCdf === 0 && totalUsd === 0 ? "—" : ""}</td>
                <td colSpan={4}></td>
              </tr></tfoot>
            </table>
          </div>
          {/* Mobile card list (§12, .expenses-mobile-list hidden ≥769px) — same pageRows/fields
              as the table above, including the exact same ExpenseRowActions component for
              edit/approve/delete (never a second copy of that logic). */}
          <div className="expenses-mobile-list">
            {pageRows.map((r) => (
              <div key={r.id} className="exp-card">
                <div className="exp-card-top">
                  <div>
                    <div className="exp-card-name">{r.categoryName}</div>
                    <div className="exp-card-sub">{r.description}</div>
                    <div className="exp-card-sub">{r.branchName || "Head Office"} · {fmtDate(r.date)}</div>
                  </div>
                  <ExpenseRowActions row={r} categories={categories} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} tz={tz} />
                </div>
                <div className="exp-card-bottom">
                  <span className="exp-card-amount">{money(r.amount, r.currency as "CDF" | "USD")}</span>
                  <StatusBadge status={r.status} tone={STATUS_TONE[r.status as keyof typeof STATUS_TONE] ?? "missing"} label={STATUS_LABEL[r.status] ?? r.status} />
                </div>
              </div>
            ))}
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12, flexWrap: "wrap", gap: 10 }}>
            <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
              Showing {(currentPage - 1) * pageSize + 1} to {Math.min(currentPage * pageSize, sorted.length)} of {sorted.length} expense{sorted.length === 1 ? "" : "s"}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <select className="field" style={{ width: "auto" }} value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))} aria-label="Rows per page">
                {PAGE_SIZE_OPTIONS.map((n) => <option key={n} value={n}>{n} / page</option>)}
              </select>
              <div style={{ display: "flex", gap: 4 }}>
                <button className="btn" style={{ padding: "5px 10px" }} disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)} aria-label="Previous page">‹</button>
                <span style={{ fontSize: 12.5, padding: "5px 10px", color: "var(--muted)" }}>{currentPage} / {pageCount}</span>
                <button className="btn" style={{ padding: "5px 10px" }} disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)} aria-label="Next page">›</button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
