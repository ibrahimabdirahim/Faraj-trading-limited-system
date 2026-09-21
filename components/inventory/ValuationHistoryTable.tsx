"use client";
import { useMemo } from "react";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import SortableHeader, { makeSortableHeader } from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import { fmtDate, fmt } from "@/lib/format";
import { formatLocalDate } from "@/lib/timezone";

export type ValuationRow = {
  id: string; periodEnding: string; periodType: string; branchName: string;
  valueCdf: number; valueUsd: number; remarks: string;
  cashCdf: number | null; cashUsd: number | null; warehouseValue: number | null; branchValue: number | null;
  createdAt: Date;
};

const FILTER_DEFAULTS = { q: "", from: "", to: "" };
// r.periodEnding is a "YYYY-MM-DD" string — sorted/compared as a STRING (lexicographic order on
// zero-padded ISO dates is chronological order), never via `new Date(r.periodEnding)` (see
// lib/format.ts's fmtDate comment for why that shifts by a day for some browser timezones).
const SORTERS = {
  date: (r: ValuationRow) => r.periodEnding, period: (r: ValuationRow) => r.periodType, branch: (r: ValuationRow) => r.branchName,
  valueUsd: (r: ValuationRow) => r.valueUsd, valueCdf: (r: ValuationRow) => r.valueCdf, remarks: (r: ValuationRow) => r.remarks,
  recorded: (r: ValuationRow) => new Date(r.createdAt).getTime(), // a real timestamp, compared as a number
};

// Read-only history of every InventoryValuation record — this feature had no list view before
// (only the single latest-per-branch+periodType figure the Inventory page's own KPI reads), and
// valueCdf/remarks were never displayed anywhere at all. Mirrors StockAdjustmentsTable's own
// filter/sort/export pattern exactly, same as every other transaction-history list in the app.
export default function ValuationHistoryTable({ rows, canExport, tz }: { rows: ValuationRow[]; canExport: boolean; tz: string }) {
  const [{ q, from, to }, setFilter] = useUrlFilters(FILTER_DEFAULTS);

  const filtered = useMemo(() => rows.filter((r) => {
    if (q && !`${r.branchName} ${r.remarks}`.toLowerCase().includes(q.toLowerCase())) return false;
    // Plain string comparison — never round-tripped through Date (see SORTERS' comment above).
    if (from && r.periodEnding < from) return false;
    if (to && r.periodEnding > to) return false;
    return true;
  }), [rows, q, from, to]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS, { key: "date", dir: "desc" });

  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  const exportColumns = ["Period Ending", "Period Type", "Branch", "Value CDF", "Value USD", "Cash CDF", "Cash USD", "Warehouse Value", "Branch Value", "Remarks", "Recorded"];
  const exportRows = sorted.map((r) => [
    fmtDate(r.periodEnding), r.periodType, r.branchName, r.valueCdf, r.valueUsd,
    r.cashCdf ?? "—", r.cashUsd ?? "—", r.warehouseValue ?? "—", r.branchValue ?? "—",
    r.remarks || "—", formatLocalDate(r.createdAt, tz),
  ]);

  if (rows.length === 0) {
    return <EmptyState icon="inventory" title="No valuations recorded yet" description="Use “Enter inventory value” on the Branches page to record a weekly or monthly stock valuation." />;
  }

  return (
    <>
      <div style={{ display: "flex", gap: 10, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search branch, remarks…" width={260} />
        <input type="date" className="field" style={{ width: "auto" }} value={from} onChange={(e) => setFilter("from", e.target.value)} aria-label="Start date" />
        <input type="date" className="field" style={{ width: "auto" }} value={to} onChange={(e) => setFilter("to", e.target.value)} aria-label="End date" />
        <div style={{ flex: 1 }} />
        {canExport && sorted.length > 0 && <ExportToolbar filename="inventory-valuations" title="Inventory Valuations" columns={exportColumns} rows={exportRows} />}
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="search" title="No valuations match these filters" />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <SortableHeader label="Period Ending" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Period", "period")}{h("Branch", "branch")}
              <SortableHeader label="Value USD" sortKey="valueUsd" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Value CDF", "valueCdf")}{h("Remarks", "remarks")}{h("Recorded", "recorded")}
            </tr></thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.id}>
                  <td>{fmtDate(r.periodEnding)}</td>
                  <td className="dot-unit" style={{ textTransform: "capitalize" }}>{r.periodType}</td>
                  <td className="t-name">{r.branchName}</td>
                  <td className="num">${fmt(r.valueUsd)}</td>
                  <td className="num">{fmt(r.valueCdf)} FC</td>
                  <td>{r.remarks || "—"}</td>
                  <td className="dot-unit">{formatLocalDate(r.createdAt, tz)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
