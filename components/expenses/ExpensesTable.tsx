"use client";
import { useMemo } from "react";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import StatusBadge from "@/components/shared/StatusBadge";
import SortableHeader from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import { fmtDate, money, companyExpenseNumber } from "@/lib/format";
import ExpenseRowActions from "./ExpenseRowActions";

type Category = { id: string; name: string };
type Branch = { id: string; name: string };

export type ExpenseListRow = {
  id: string; seq: number; date: Date; categoryName: string; description: string;
  vendorName: string; branchName: string | null; currency: string; amount: number;
  paymentMethod: string; status: string; createdByName: string;
};

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };
const STATUS_TONE = { draft: "missing", submitted: "pending", approved: "approved", rejected: "blocked", cancelled: "blocked" } as const;

const FILTER_DEFAULTS = { q: "", status: "" };
// Module-level, not inline — useSortableRows depends on this staying stable across renders.
const SORTERS = { date: (r: ExpenseListRow) => r.date.getTime(), amount: (r: ExpenseListRow) => r.amount };

export default function ExpensesTable({
  rows, categories, branches, canEdit, canApprove, canDelete, canExport,
}: {
  rows: ExpenseListRow[]; categories: Category[]; branches: Branch[];
  canEdit: boolean; canApprove: boolean; canDelete: boolean; canExport?: boolean;
}) {
  const [{ q, status }, setFilter] = useUrlFilters(FILTER_DEFAULTS);

  const filtered = useMemo(() => rows.filter((r) => {
    if (status && r.status !== status) return false;
    if (q && !`${r.description} ${r.vendorName} ${r.categoryName}`.toLowerCase().includes(q.toLowerCase())) return false;
    return true;
  }), [rows, status, q]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows<ExpenseListRow, "date" | "amount">(filtered, SORTERS, { key: "date", dir: "desc" });

  const exportColumns = ["Reference", "Date", "Category", "Description", "Vendor", "Branch", "Amount", "Currency", "Method", "Status", "Recorded By"];
  const exportRows = sorted.map((r) => [companyExpenseNumber(r.seq), fmtDate(r.date), r.categoryName, r.description, r.vendorName || "—", r.branchName || "Head Office", r.amount, r.currency, r.paymentMethod, STATUS_LABEL[r.status] ?? r.status, r.createdByName]);

  if (rows.length === 0) {
    return <EmptyState icon="coins" title="No expenses yet" description="Record a Head Office expense — rent, salaries, utilities — to track it separately from branch Daily Reports." />;
  }

  return (
    <>
      <div style={{ display: "flex", gap: 10, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        {["", "draft", "submitted", "approved", "rejected", "cancelled"].map((s) => (
          <button key={s || "all"} className={`btn ${status === s ? "btn-primary" : ""}`} style={{ padding: "6px 12px", fontSize: 12.5 }} onClick={() => setFilter("status", s)}>
            {s ? STATUS_LABEL[s] : "All"}
          </button>
        ))}
        <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search description, vendor, category…" width={260} />
        {canExport && sorted.length > 0 && <ExportToolbar filename="company-expenses" title="Company Expenses" columns={exportColumns} rows={exportRows} />}
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="search" title="No expenses match these filters" />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <th>Reference</th>
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Category</th><th>Description</th><th>Vendor</th><th>Branch</th>
              <SortableHeader label="Amount" sortKey="amount" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Method</th><th>Status</th><th>Recorded By</th><th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => (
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
                  <td><ExpenseRowActions row={r} categories={categories} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
