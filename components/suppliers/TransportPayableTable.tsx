"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useMemo, useState } from "react";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { fmtDate, money, declarerDispatchNumber } from "@/lib/format";
import { foldTransportTotals, transportNumber, type TransportPayableRow, type TransportPaymentStatus, type TransportOpeningBalanceRow, type TransportSourceOption } from "@/lib/transport";
import RecordTransportPaymentForm from "./RecordTransportPaymentForm";
import RecordTransportButton from "./RecordTransportButton";
import TransporterStatementModal from "./TransporterStatementModal";
import TransportDetailModal from "./TransportDetailModal";
import PayTransportButton from "./PayTransportButton";
import type { DriverListEntry } from "./DriversListPanel";

// What the search box matches (2026-09-25): transporter/driver name, driver number, the source
// dispatch's DD-number, the TR-number, the source label and the reference — so "Ahmed", "DR-001",
// "DD-1038" and "TR-1038" all find the same obligation. Pure, so the rule is testable.
export function transportSearchText(r: TransportPayableRow): string {
  return [r.transporterName, r.driverNo ?? "", r.recordedTransporterName, r.dispatchSeq != null ? declarerDispatchNumber(r.dispatchSeq) : "", transportNumber(r.seq), r.sourceLabel, r.reference].join(" ").toLowerCase();
}

const FILTER_DEFAULTS = { q: "", from: "", to: "" };
const STATUS_TONE: Record<TransportPaymentStatus, "approved" | "pending" | "blocked"> = { paid: "approved", partial: "pending", unpaid: "blocked" };
const STATUS_LABEL: Record<TransportPaymentStatus, string> = { paid: "Paid", partial: "Partially Paid", unpaid: "Unpaid" };
const SOURCE_LABEL = { purchase: "Purchase", goods_received: "Goods Received", dispatch: "Declarer Dispatch" } as const;

// The "Transport Obligations" tab (2026-09-20 "Correct Transport Workflow", redesigned 2026-09-22
// into one of the Transport page's two tabs — see TransportWorkspace.tsx). Every Transport
// obligation (from both Supplier Purchases and Declarer Dispatches), its transporter, cost, paid
// and outstanding, a Pay Transport button, and the tab's own summary tiles. Outstanding/status are
// already computed server-side (getTransportPayableRows, lib/transport.ts) — never recomputed
// here; the summary tiles read the SAME foldTransportTotals the Transport Report reads, so Total
// Outstanding here already includes the company's Transport Opening Balance exactly once (the
// balance itself is shown once, in its own card above the tabs — never per row, never re-added).
const SORTERS = {
  date: (r: TransportPayableRow) => r.date, transporter: (r: TransportPayableRow) => r.transporterName, source: (r: TransportPayableRow) => r.sourceLabel,
  amount: (r: TransportPayableRow) => r.amount, paid: (r: TransportPayableRow) => r.paid, outstanding: (r: TransportPayableRow) => r.outstanding,
  status: (r: TransportPayableRow) => r.status,
};

export default function TransportPayableTable({ rows, drivers, openingBalances, sources, canCreate, canDelete, canExport, tz }: {
  rows: TransportPayableRow[]; drivers: DriverListEntry[]; openingBalances: TransportOpeningBalanceRow[]; sources: TransportSourceOption[];
  canCreate: boolean; canDelete: boolean; canExport?: boolean; tz: string;
}) {
  const [{ q, from, to }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);
  const [statementFor, setStatementFor] = useState<string | null>(null);
  const [detailFor, setDetailFor] = useState<string | null>(null);

  const filtered = useMemo(() => rows.filter((r) => {
    if (q && !transportSearchText(r).includes(q.toLowerCase())) return false;
    // Plain string comparison — r.date/from/to are all "YYYY-MM-DD"; never round-tripped through
    // Date, matching every other table's own date-filter convention (see lib/format.ts's fmtDate
    // comment for why that shifts by a day for some browser timezones).
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  }), [rows, q, from, to]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS, { key: "date", dir: "desc" });
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  // THE canonical totals — the exact same helper the Transport Report/exports read. Over the
  // FILTERED rows (every table's "totals reflect what's on screen" convention), with the opening
  // balance added exactly once regardless of how many rows are filtered.
  const totals = useMemo(() => foldTransportTotals(filtered, openingBalances), [filtered, openingBalances]);
  const showCurrency = totals.length > 1;

  const exportColumns = ["Date", "Transport #", "Transporter", "Source", "Source Ref", "Dispatch", "Transport Cost", "Paid", "Outstanding", "Status", "Source Status"];
  const exportRows = sorted.map((r) => [fmtDate(r.date), transportNumber(r.seq), r.transporterName, SOURCE_LABEL[r.sourceType], r.sourceLabel, r.dispatchSeq != null ? declarerDispatchNumber(r.dispatchSeq) : "—", money(r.amount, r.currency as "CDF" | "USD"), money(r.paid, r.currency as "CDF" | "USD"), money(r.outstanding, r.currency as "CDF" | "USD"), STATUS_LABEL[r.status], r.dispatchStatus ? (r.dispatchStatus === "approved" ? "Approved" : "Pending") : "—"]);
  const active = !!(q || from || to);

  return (
    <div className="card" style={{ padding: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <div className="kpi-ico" style={{ width: 40, height: 40, borderRadius: 12, background: "var(--brand-soft)", color: "var(--brand)" }}><Icon name="truck" size={18} /></div>
          <div><h3 style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>Transport Transactions</h3><div className="sub" style={{ fontSize: 12.5, color: "var(--muted)" }}>All transport obligations and payments</div></div>
        </div>
        {/* Page-level Pay Transport (driver → outstanding → obligation → amount) and the existing
            Record Transport entry point — both gated on suppliers:create. */}
        {canCreate && <div style={{ display: "flex", gap: 9, alignItems: "center", flexWrap: "wrap" }}><RecordTransportButton sources={sources} tz={tz} /><PayTransportButton drivers={drivers} rows={rows} tz={tz} /></div>}
      </div>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 14 }}>
        <div className="fg" style={{ minWidth: 240 }}>
          <label className="field-label">Search</label>
          <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search driver, dispatch, transport…" />
        </div>
        <div className="fg" style={{ minWidth: 140 }}><label className="field-label">Start date</label><input type="date" className="field" value={from} onChange={(e) => setFilter("from", e.target.value)} /></div>
        <div className="fg" style={{ minWidth: 140 }}><label className="field-label">End date</label><input type="date" className="field" value={to} onChange={(e) => setFilter("to", e.target.value)} /></div>
        {active && <button type="button" className="btn" onClick={resetFilters}><Icon name="x" size={14} className="ico" />Reset filters</button>}
        {canExport && <ExportToolbar filename="transport" title="Transport" columns={exportColumns} rows={exportRows} />}
      </div>

      {/* Summary tiles — one set per currency, never blended (foldTransportTotals). */}
      {totals.map((t) => (
        <div key={t.currency} className="transport-kpis">
          <div className="transport-kpi">
            <div className="kpi-ico" style={{ background: "var(--brand-soft)", color: "var(--brand)" }}><Icon name="truck" size={18} /></div>
            <div><div className="transport-kpi-label">Total Transport Cost{showCurrency ? ` (${t.currency})` : ""}</div><div className="transport-kpi-val">{money(t.transportCost, t.currency)}</div></div>
          </div>
          <div className="transport-kpi">
            <div className="kpi-ico" style={{ background: "var(--good-soft)", color: "var(--good)" }}><Icon name="download" size={18} /></div>
            <div><div className="transport-kpi-label">Total Paid{showCurrency ? ` (${t.currency})` : ""}</div><div className="transport-kpi-val">{money(t.paid, t.currency)}</div></div>
          </div>
          <div className="transport-kpi" title={t.openingBalance ? `Includes the Transport Opening Balance of ${money(t.openingBalance, t.currency)} once` : undefined}>
            <div className="kpi-ico" style={{ background: "var(--crit-soft)", color: "var(--crit)" }}><Icon name="history" size={18} /></div>
            <div><div className="transport-kpi-label">Total Outstanding{showCurrency ? ` (${t.currency})` : ""}</div><div className="transport-kpi-val" style={{ color: t.outstanding > 0 ? "var(--crit)" : undefined }}>{money(t.outstanding, t.currency)}</div></div>
          </div>
        </div>
      ))}

      {rows.length === 0 ? (
        <EmptyState icon="finance" title="No transport recorded yet" description="Record transport against a Purchase or Declarer Dispatch to track it here." />
      ) : sorted.length === 0 ? (
        <EmptyState icon="finance" title="No transport matches this search" action={<button type="button" className="btn" onClick={resetFilters}>Reset filters</button>} />
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr>
              {h("Date", "date")}{h("Driver / Transporter", "transporter")}{h("Source", "source")}<th>Dispatch / Transport</th>
              {h("Transport Cost", "amount", "num")}{h("Paid", "paid", "num")}{h("Outstanding", "outstanding", "num")}
              {/* Renamed from "Approval" (2026-09-26): Transport has no approval lifecycle of its
                  own — this is the SOURCE dispatch's real status (pending | approved), never a
                  fabricated Transport-level approval. A purchase-sourced row shows "—". */}
              {h("Status", "status")}<th>Source Status</th><th>Actions</th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.id}>
                  <td className="num">{fmtDate(r.date)}</td>
                  {/* Driver / Transporter = the source dispatch's driver snapshot when there is one (a
                      link to THE Driver Profile), else the recorded name, else "Not assigned". */}
                  <td className="t-name">{r.driverId ? <Link href={`/inventory/drivers/${r.driverId}`} title={r.driverNo ? `Driver No. ${r.driverNo}` : "Driver profile"}>{r.transporterName}</Link> : r.transporterName}</td>
                  <td className="t-sub" title={r.sourceLabel}>{SOURCE_LABEL[r.sourceType]}</td>
                  <td style={{ fontSize: 12, fontFamily: "var(--mono)" }}>{r.dispatchSeq != null ? `${declarerDispatchNumber(r.dispatchSeq)} / ` : ""}{transportNumber(r.seq)}</td>
                  <td className="num">{money(r.amount, r.currency as "CDF" | "USD")}</td>
                  <td className="num">{money(r.paid, r.currency as "CDF" | "USD")}</td>
                  <td className="num" style={{ color: r.outstanding > 0 ? "var(--crit)" : undefined, fontWeight: r.outstanding > 0 ? 650 : undefined }}>{money(r.outstanding, r.currency as "CDF" | "USD")}</td>
                  <td><StatusBadge status={r.status} tone={STATUS_TONE[r.status]} label={STATUS_LABEL[r.status]} /></td>
                  {/* The SOURCE's real approval state (a dispatch is pending until approved); a
                      Transport obligation itself has no approval lifecycle, so nothing is invented
                      for a purchase-sourced row. */}
                  <td>{r.dispatchStatus ? <StatusBadge status={r.dispatchStatus} tone={r.dispatchStatus === "approved" ? "approved" : "pending"} label={r.dispatchStatus === "approved" ? "Approved" : "Pending"} /> : <span className="t-sub">—</span>}</td>
                  <td>
                    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end", alignItems: "center" }}>
                      <button type="button" className="btn" onClick={() => setDetailFor(r.id)}><Icon name="eye" className="ico" size={14} />View</button>
                      <button type="button" className="icon-btn" title="Transporter statement" aria-label="Transporter statement" onClick={() => setStatementFor(r.transporterName)}><Icon name="file" size={15} /></button>
                      {/* A fully paid obligation stays in the ledger; only its Pay button goes. */}
                      {r.outstanding > 0 && (
                        <RecordTransportPaymentForm transportId={r.id} transportSeq={r.seq} transporterName={r.transporterName} driverName={r.driverName} driverNo={r.driverNo} transportCost={r.amount} paidSoFar={r.paid} currency={r.currency as "CDF" | "USD"} outstanding={r.outstanding} tz={tz} />
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {statementFor && <TransporterStatementModal transporterName={statementFor} onClose={() => setStatementFor(null)} />}
      {detailFor && <TransportDetailModal transportId={detailFor} canPay={canCreate} canDelete={canDelete} tz={tz} onClose={() => setDetailFor(null)} />}
    </div>
  );
}
