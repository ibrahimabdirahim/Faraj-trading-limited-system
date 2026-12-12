"use client";
import { useMemo } from "react";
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
import type { ExpenseConversion } from "@/lib/expenseCurrency";

type Category = { id: string; name: string };
type Branch = { id: string; name: string };

export type ExpenseListRow = {
  id: string; seq: number; date: string; categoryName: string; description: string;
  vendorName: string; branchId: string | null; branchName: string | null; currency: string; amount: number;
  paymentMethod: string; status: string; createdByName: string;
  // Stored exchange rate + notes — exports only (the on-screen columns are unchanged).
  exchangeRate?: number | null; notes?: string;
  // True for a branch expense (increases its branch's balance, no cash effect); false/absent = a historical cash expense.
  affectsBranchBalance?: boolean;
  // The branch whose own money paid this General Expense (2026-12-03); absent/null = company cash.
  paidByBranchName?: string | null;
  // The row in each reporting currency, computed on the server (lib/expenseCurrency.ts) — this component never converts anything itself.
  reporting?: Record<"CDF" | "USD", ExpenseConversion>;
};

const SOURCE_WORDS: Record<ExpenseConversion["source"], string> = { "same-currency": "", saved: "Saved Rate", "finance-historical": "Finance Historical Rate", missing: "Missing Rate" };

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };
const STATUS_TONE = { draft: "missing", submitted: "pending", approved: "approved", rejected: "blocked", cancelled: "blocked" } as const;

// Two tables can share the Expenses page (Expense Settlement | General Expense) — each keeps its OWN
// URL filter keys, so a status/date picked on one tab never silently narrows the other. Module-level
// constants: useUrlFilters depends on the defaults object staying stable across renders.
const SETTLEMENT_FILTER_DEFAULTS = { q: "", status: "", branch: "all", category: "all", method: "all", from: "", to: "" };
const GENERAL_FILTER_KEYS = { q: "gq", status: "gstatus", branch: "gbranch", category: "gcategory", method: "gmethod", from: "gfrom", to: "gto" } as const;
const GENERAL_FILTER_KEYS_DEFAULTS = { gq: "", gstatus: "", gbranch: "all", gcategory: "all", gmethod: "all", gfrom: "", gto: "" };
const SHOW_IN_DEFAULTS = { showIn: "" };
// r.date is a "YYYY-MM-DD" string — sorted/compared as a STRING (lexicographic order on
// zero-padded ISO dates is chronological order), never via a Date object (see lib/format.ts's
// fmtDate comment for why that shifts by a day for some browser timezones). Module-level, not
// inline — useSortableRows depends on this staying stable across renders.
const SORTERS = {
  seq: (r: ExpenseListRow) => r.seq, date: (r: ExpenseListRow) => r.date, category: (r: ExpenseListRow) => r.categoryName,
  description: (r: ExpenseListRow) => r.description, vendor: (r: ExpenseListRow) => r.vendorName,
  branch: (r: ExpenseListRow) => r.branchName || "", amount: (r: ExpenseListRow) => r.amount, currency: (r: ExpenseListRow) => r.currency,
  method: (r: ExpenseListRow) => r.paymentMethod, status: (r: ExpenseListRow) => r.status, user: (r: ExpenseListRow) => r.createdByName,
};

// `variant` (2026-09-27 "Separate Expense Settlement and General Expense"): the SAME table for both
// types — only the columns that make sense differ. "settlement": Reference · Date · Category ·
// Branch · Amount · Currency · Method · Status · Recorded By (a branch filter). "general":
// Reference · Date · Category · Description · Amount · Currency · Method · Status · Recorded By (no
// branch column or filter — a General Expense has no branch; a historical branch-tagged cash expense
// is still listed here, and its branch stays in the export). Rows are already split by type by the
// page; this component never mixes them. Every filtered/sorted row is shown (no pagination) and the
// exports carry the complete filtered set.
export default function ExpensesTable({
  rows, categories, branches, canEdit, canApprove, canDelete, canExport, tz, variant = "settlement",
}: {
  rows: ExpenseListRow[]; categories: Category[]; branches: Branch[];
  canEdit: boolean; canApprove: boolean; canDelete: boolean; canExport?: boolean; tz: string; variant?: "settlement" | "general";
}) {
  const general = variant === "general";
  const [settlementFilters, setSettlementFilter] = useUrlFilters(SETTLEMENT_FILTER_DEFAULTS);
  const [generalRaw, setGeneralRaw] = useUrlFilters(GENERAL_FILTER_KEYS_DEFAULTS);
  const generalFilters = { q: generalRaw.gq, status: generalRaw.gstatus, branch: generalRaw.gbranch, category: generalRaw.gcategory, method: generalRaw.gmethod, from: generalRaw.gfrom, to: generalRaw.gto };
  const { q, status, branch, category, method, from, to } = general ? generalFilters : settlementFilters;
  const setFilter = (k: keyof typeof SETTLEMENT_FILTER_DEFAULTS, v: string) => (general ? setGeneralRaw(GENERAL_FILTER_KEYS[k], v) : setSettlementFilter(k, v));

  // Payment types offered in the filter come from what's actually been recorded, not a
  // hand-duplicated copy of NewExpenseForm's own PAYMENT_METHODS list — stays correct on its own
  // if a method is ever added at the data level without a matching code change here.
  const paymentTypes = useMemo(() => [...new Set(rows.map((r) => r.paymentMethod))].sort(), [rows]);

  const filtered = useMemo(() => rows.filter((r) => {
    if (status && r.status !== status) return false;
    if (branch !== "all" && (r.branchId ?? "head-office") !== branch) return false;
    if (category !== "all" && r.categoryName !== category) return false;
    if (method !== "all" && r.paymentMethod !== method) return false;
    if (q && !`${companyExpenseNumber(r.seq)} ${r.description} ${r.vendorName} ${r.categoryName} ${r.branchName ?? ""}`.toLowerCase().includes(q.toLowerCase())) return false;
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
  // "Show amounts in": "" = each expense as recorded; "CDF" / "USD" = every row and the total in that one currency.
  const [shownRaw, setShown] = useUrlFilters(SHOW_IN_DEFAULTS);
  const showIn = shownRaw.showIn === "CDF" || shownRaw.showIn === "USD" ? shownRaw.showIn : null;
  const shownAmount = (r: ExpenseListRow): number | null => (showIn ? r.reporting?.[showIn].value ?? null : r.amount);
  // Cents are added as integers, so the total is exactly the sum of the rows shown.
  const convertedTotal = showIn ? sorted.reduce((a, r) => a + Math.round((shownAmount(r) ?? 0) * 100), 0) / 100 : 0;
  const missingRows = showIn ? sorted.filter((r) => shownAmount(r) === null) : [];
  const missingText = (["CDF", "USD"] as const).flatMap((c) => { const own = missingRows.filter((r) => r.currency === c); return own.length ? [`${fmt(own.reduce((a, r) => a + r.amount, 0), c === "USD" ? 2 : 0)} ${c}`] : []; }).join(" · ");
  const amountCell = (r: ExpenseListRow) => {
    if (!showIn) return fmt(r.amount, r.currency === "USD" ? 2 : 0);
    const v = shownAmount(r), source = r.reporting?.[showIn].source ?? "missing";
    if (v === null) return <span style={{ color: "var(--crit)", fontWeight: 650 }}>Missing exchange rate<span className="t-sub" style={{ display: "block", fontWeight: 400 }}>{fmt(r.amount, r.currency === "USD" ? 2 : 0)} {r.currency} on {fmtDate(r.date)}</span></span>;
    return <>{fmt(v, showIn === "USD" ? 2 : 0)}{source !== "same-currency" && <span className="t-sub" style={{ display: "block", fontWeight: 400 }}>{SOURCE_WORDS[source]} {fmt(r.reporting![showIn].rate ?? 0)}</span>}</>;
  };

  const exportColumns = general
    ? ["Reference", "Date", "Category", "Description", "Vendor", "Branch", "Amount", "Currency", "Exchange Rate", "Method", "Status", "Recorded By", "Notes"]
    : ["Reference", "Date", "Category", "Branch", "Amount", "Currency", "Exchange Rate", "Method", "Status", "Recorded By", "Notes"];
  const exportRows = sorted.map((r) => general
    ? [companyExpenseNumber(r.seq), fmtDate(r.date), r.categoryName, r.description, r.vendorName || "—", r.paidByBranchName ? `Paid by ${r.paidByBranchName}` : r.branchName || "Head Office", r.amount, r.currency, r.exchangeRate ?? "—", r.paymentMethod, STATUS_LABEL[r.status] ?? r.status, r.createdByName, r.notes ?? ""]
    : [companyExpenseNumber(r.seq), fmtDate(r.date), r.categoryName, r.branchName ?? "—", r.amount, r.currency, r.exchangeRate ?? "—", r.paymentMethod, STATUS_LABEL[r.status] ?? r.status, r.createdByName, r.notes ?? ""]);
  // In a reporting currency the files carry exactly the figures on screen, with the original amount beside them.
  const shownColumns = showIn ? [...exportColumns, `Amount (${showIn})`, "Rate Used", "Rate Source"] : exportColumns;
  const shownRows = showIn ? exportRows.map((row, i) => { const c = sorted[i].reporting?.[showIn]; return [...row, c?.value ?? "Missing exchange rate", c?.rate ?? "—", c ? SOURCE_WORDS[c.source] || "Recorded in this currency" : "—"]; }) : exportRows;

  if (rows.length === 0) {
    return general
      ? <EmptyState icon="finance" title="No general expenses yet" description="Once approved, a general expense is deducted from Available Cash. It never affects a branch's balance." />
      : <EmptyState icon="coins" title="No expense settlements yet" description="Once approved, an expense settlement is added to that branch's outstanding balance. It never affects Available Cash." />;
  }

  return (
    // A single wrapping element, not a bare Fragment — this component's filter toolbar and table
    // card are separate top-level pieces; without this wrapper they'd
    // render as separate DOM siblings wherever this component is placed, which breaks badly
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
        <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder={general ? "Search general expenses…" : "Search expense settlements…"} width={220} />
        {!general && <EntityFilter value={branch} onChange={(v) => setFilter("branch", v)} allLabel="All branches" options={branches.map((b) => ({ value: b.id, label: b.name }))} />}
        <EntityFilter value={category} onChange={(v) => setFilter("category", v)} allLabel="All categories" options={categories.map((c) => ({ value: c.name, label: c.name }))} />
        <EntityFilter value={method} onChange={(v) => setFilter("method", v)} allLabel="All payment types" options={paymentTypes.map((m) => ({ value: m, label: m }))} />
        <select className="field" style={{ width: "auto" }} value={showIn ?? ""} onChange={(e) => setShown("showIn", e.target.value)} aria-label="Show amounts in">
          <option value="">Amounts as recorded</option><option value="USD">Show all in USD</option><option value="CDF">Show all in CDF</option>
        </select>
        <input type="date" className="field" style={{ width: "auto" }} value={from} onChange={(e) => setFilter("from", e.target.value)} aria-label="Start date" />
        <span style={{ color: "var(--muted)", fontSize: 12.5 }}>to</span>
        <input type="date" className="field" style={{ width: "auto" }} value={to} onChange={(e) => setFilter("to", e.target.value)} aria-label="End date" />
        {canExport && sorted.length > 0 && <ExportToolbar filename={general ? "general-expenses" : "expense-settlements"} title={general ? "General Expenses" : "Expense Settlements"} columns={shownColumns} rows={shownRows} />}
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
                {h("Category", "category")}{general ? h("Description", "description") : h("Branch", "branch")}
                <SortableHeader label="Amount" sortKey="amount" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
                {h("Currency", "currency")}
                {h("Payment Method", "method")}{h("Status", "status")}{h("Recorded By", "user")}<th></th>
              </tr></thead>
              <tbody>
                {sorted.map((r) => (
                  <tr key={r.id}>
                    <td className="t-name" style={{ fontFamily: "var(--mono)" }}>{companyExpenseNumber(r.seq)}</td>
                    <td className="num">{fmtDate(r.date)}</td>
                    <td><span className="prod-cat">{r.categoryName}</span></td>
                    {general ? <td className="t-sub">{r.description}</td> : <td className="t-sub">{r.branchName || "—"}</td>}
                    <td className="num" style={{ fontWeight: 600 }}>{amountCell(r)}</td>
                    <td className="t-sub">{showIn ?? r.currency}</td>
                    <td className="t-sub">{r.paymentMethod}{general && r.paidByBranchName && <div style={{ fontSize: 11.5 }}>Paid by {r.paidByBranchName} (branch money)</div>}</td>
                    <td><StatusBadge status={r.status} tone={STATUS_TONE[r.status as keyof typeof STATUS_TONE] ?? "missing"} label={STATUS_LABEL[r.status] ?? r.status} /></td>
                    <td className="t-sub">{r.createdByName}</td>
                    <td><ExpenseRowActions row={r} categories={categories} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} tz={tz} /></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr className="report-totals-row">
                <td colSpan={4}>TOTAL — ALL FILTERED RESULTS</td>
                <td className="num" colSpan={2}>{showIn ? <>{fmt(convertedTotal, showIn === "USD" ? 2 : 0)} {showIn}{missingRows.length > 0 && <span style={{ display: "block", color: "var(--crit)", fontSize: 11.5 }} data-testid="list-missing-rate">Not included — missing exchange rate: {missingText}</span>}</> : <>{totalCdf > 0 ? `${fmt(totalCdf)} CDF` : ""}{totalCdf > 0 && totalUsd > 0 ? " · " : ""}{totalUsd > 0 ? `${fmt(totalUsd, 2)} USD` : ""}{totalCdf === 0 && totalUsd === 0 ? "—" : ""}</>}</td>
                <td colSpan={4}></td>
              </tr></tfoot>
            </table>
          </div>
          {/* Mobile card list (§12, .expenses-mobile-list hidden ≥769px) — same rows/fields
              as the table above, including the exact same ExpenseRowActions component for
              edit/approve/delete (never a second copy of that logic). */}
          <div className="expenses-mobile-list">
            {sorted.map((r) => (
              <div key={r.id} className="exp-card">
                <div className="exp-card-top">
                  <div>
                    <div className="exp-card-name">{r.categoryName}</div>
                    <div className="exp-card-sub">{general ? `${r.description}${r.paidByBranchName ? ` · Paid by ${r.paidByBranchName}` : ""}` : (r.branchName || "—")} · {fmtDate(r.date)}</div>
                  </div>
                  <ExpenseRowActions row={r} categories={categories} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} tz={tz} />
                </div>
                <div className="exp-card-bottom">
                  <span className="exp-card-amount">{showIn ? (shownAmount(r) === null ? "Missing exchange rate" : money(shownAmount(r)!, showIn)) : money(r.amount, r.currency as "CDF" | "USD")}</span>
                  <StatusBadge status={r.status} tone={STATUS_TONE[r.status as keyof typeof STATUS_TONE] ?? "missing"} label={STATUS_LABEL[r.status] ?? r.status} />
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
