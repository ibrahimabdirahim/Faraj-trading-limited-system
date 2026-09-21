"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { money, negColor } from "@/lib/format";
import { formatLocalDate } from "@/lib/timezone";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import EmptyState from "@/components/shared/EmptyState";
import EntityFilter from "@/components/shared/EntityFilter";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { deleteMonthlyBranchProfit } from "@/app/actions";
import ProfitEntryForm from "./ProfitEntryForm";

export type ProfitListRow = {
  id: string; branchId: string; branchName: string; branchColor: string;
  month: number; year: number; amount: number; currency: string; notes: string; attachment: string | null;
  createdByName: string; createdAt: Date; updatedByName: string | null; updatedAt: Date | null;
};

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const FILTER_DEFAULTS = { branch: "all", year: "all" };

function RowActions({ row, canEdit, canDelete, branches, tz }: { row: ProfitListRow; canEdit: boolean; canDelete: boolean; branches: { id: string; name: string }[]; tz: string }) {
  const router = useRouter();
  const [showDelete, setShowDelete] = useState(false);
  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      {canEdit && <ProfitEntryForm branches={branches} row={row} tz={tz} trigger={<button className="icon-btn" title="Edit" aria-label="Edit"><Icon name="edit" size={15} /></button>} />}
      {canDelete && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setShowDelete(true)}><Icon name="trash" size={15} /></button>}
      {showDelete && (
        <ConfirmDeleteModal
          title={`Delete ${row.branchName}'s ${MONTH_NAMES[row.month - 1]} ${row.year} profit entry?`}
          description="This can't be undone. The deletion is recorded in the audit log with the entry's full details."
          onClose={() => setShowDelete(false)}
          onConfirm={(password) => deleteMonthlyBranchProfit(row.id, password)}
          onSuccess={() => { setShowDelete(false); toast("Profit entry deleted", row.branchName); router.refresh(); }}
        />
      )}
    </div>
  );
}

// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  branch: (r: ProfitListRow) => r.branchName,
  period: (r: ProfitListRow) => r.year * 100 + r.month, // chronological, not "April" before "January"
  amount: (r: ProfitListRow) => r.amount, notes: (r: ProfitListRow) => r.notes, user: (r: ProfitListRow) => r.createdByName,
  updated: (r: ProfitListRow) => (r.updatedAt ? new Date(r.updatedAt).getTime() : null),
};

export default function ProfitTable({ rows, branches, canEdit, canDelete, canExport, tz }: {
  rows: ProfitListRow[]; branches: { id: string; name: string }[]; canEdit: boolean; canDelete: boolean; canExport?: boolean; tz: string;
}) {
  const [{ branch: branchFilter, year: yearFilter }, setFilter] = useUrlFilters(FILTER_DEFAULTS);
  const years = useMemo(() => [...new Set(rows.map((r) => r.year))].sort((a, b) => b - a), [rows]);

  const filtered = useMemo(() => rows.filter((r) => {
    if (branchFilter !== "all" && r.branchId !== branchFilter) return false;
    if (yearFilter !== "all" && String(r.year) !== yearFilter) return false;
    return true;
  }), [rows, branchFilter, yearFilter]);

  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  const exportColumns = ["Branch", "Period", "Net Profit", "Currency", "Notes", "Recorded By"];
  const exportRows = filtered.map((r) => [r.branchName, `${MONTH_NAMES[r.month - 1]} ${r.year}`, r.amount, r.currency, r.notes || "—", r.createdByName]);

  if (rows.length === 0) {
    return <EmptyState icon="trendUp" title="No profit entries yet" description="Record each branch's official month-end profit figure as Head Office reports it in." />;
  }

  return (
    <>
      <div className="card" style={{ padding: 14, marginBottom: 14, display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <EntityFilter value={branchFilter} onChange={(v) => setFilter("branch", v)} allLabel="All branches" width={200} options={branches.map((b) => ({ value: b.id, label: b.name }))} />
        <EntityFilter value={yearFilter} onChange={(v) => setFilter("year", v)} allLabel="All years" width={140} options={years.map((y) => ({ value: String(y), label: String(y) }))} />
        {canExport && filtered.length > 0 && <ExportToolbar filename="monthly-branch-profit" title="Monthly Branch Profit" columns={exportColumns} rows={exportRows} />}
      </div>
      <div className="card table-wrap">
        <table>
          <thead><tr>{h("Branch", "branch")}{h("Period", "period")}{h("Net Profit", "amount")}{h("Notes", "notes")}{h("Recorded By", "user")}{h("Last Updated", "updated")}<th></th></tr></thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r.id}>
                <td className="t-name"><span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><span style={{ width: 7, height: 7, borderRadius: 2, background: r.branchColor, display: "inline-block", flexShrink: 0 }} />{r.branchName}</span></td>
                <td className="t-sub">{MONTH_NAMES[r.month - 1]} {r.year}</td>
                <td className="num" style={{ color: negColor(r.amount) }}>{money(r.amount, r.currency as "CDF" | "USD")}</td>
                <td className="t-sub">{r.notes || "—"}</td>
                <td className="t-sub">{r.createdByName}</td>
                <td className="t-sub">{r.updatedAt ? `${r.updatedByName ?? "—"} · ${formatLocalDate(r.updatedAt, tz)}` : "—"}</td>
                <td><RowActions row={r} canEdit={canEdit} canDelete={canDelete} branches={branches} tz={tz} /></td>
              </tr>
            ))}
            {!filtered.length && <tr><td colSpan={7} style={{ textAlign: "center", color: "var(--muted)", padding: 24 }}>No entries match your filters.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
