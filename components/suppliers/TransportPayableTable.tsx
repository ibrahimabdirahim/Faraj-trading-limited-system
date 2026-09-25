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
import { foldTransportTotals, foldTransportByDriver, transportNumber, type TransportPayableRow, type TransportPaymentStatus, type TransportOpeningBalanceRow, type TransportSourceOption } from "@/lib/transport";
import RecordTransportPaymentForm from "./RecordTransportPaymentForm";
import RecordTransportButton from "./RecordTransportButton";
import TransporterStatementModal from "./TransporterStatementModal";
import TransportDetailModal from "./TransportDetailModal";
import TransportByDriver from "./TransportByDriver";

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

export default function TransportPayableTable({ rows, openingBalances, sources, canCreate, canDelete, canExport, tz }: {
  rows: TransportPayableRow[]; openingBalances: TransportOpeningBalanceRow[]; sources: TransportSourceOption[];
  canCreate: boolean; canDelete: boolean; canExport?: boolean; tz: string;
}) {
  const [{ q, from, to }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [statementFor, setStatementFor] = useState<string | null>(null);
  const [detailFor, setDetailFor] = useState<string | null>(null);
  void canDelete; // payments are deleted from the Transport Payments tab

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
  const byDriver = useMemo(() => foldTransportByDriver(filtered), [filtered]);
  const showCurrency = totals.length > 1;

  const exportColumns = ["Date", "Transport #", "Transporter", "Source", "Source Ref", "Transport Cost", "Paid", "Outstanding", "Status"];
  const exportRows = sorted.map((r) => [fmtDate(r.date), transportNumber(r.seq), r.transporterName, SOURCE_LABEL[r.sourceType], r.sourceLabel, money(r.amount, r.currency as "CDF" | "USD"), money(r.paid, r.currency as "CDF" | "USD"), money(r.outstanding, r.currency as "CDF" | "USD"), STATUS_LABEL[r.status]]);
  const active = !!(q || from || to);

  return (
    <div className="card" style={{ padding: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
        <div><h3 style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>Transport Obligations</h3><div className="sub" style={{ fontSize: 12.5, color: "var(--muted)" }}>Transport costs that create amounts owed to transporters</div></div>
        {canCreate && <RecordTransportButton sources={sources} tz={tz} />}
      </div>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 14 }}>
        <div className="fg" style={{ minWidth: 240 }}>
          <label className="field-label">Search</label>
          <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search driver, driver no., dispatch (DD-…), transport (TR-…) or source…" />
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

      <TransportByDriver rows={byDriver} />

      {rows.length === 0 ? (
        <EmptyState icon="finance" title="No transport recorded yet" description="Record transport against a Purchase or Declarer Dispatch to track it here." />
      ) : sorted.length === 0 ? (
        <EmptyState icon="finance" title="No transport matches this search" action={<button type="button" className="btn" onClick={resetFilters}>Reset filters</button>} />
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr>
              {h("Date", "date")}{h("Transporter", "transporter")}{h("Source", "source")}
              {h("Transport Cost", "amount", "num")}{h("Paid", "paid", "num")}{h("Outstanding", "outstanding", "num")}
              {h("Status", "status")}<th>Payment</th><th>Actions</th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => (
                <>
                  <tr key={r.id}>
                    <td className="num">{fmtDate(r.date)}</td>
                    {/* Transporter = the source dispatch's Managed Driver when there is one (a link to
                        THE Driver Profile), else the recorded name, else "Not assigned". */}
                    <td className="t-name">{r.driverId ? <Link href={`/inventory/drivers/${r.driverId}`} title={r.driverNo ? `Driver No. ${r.driverNo}` : "Driver profile"}>{r.transporterName}</Link> : r.transporterName}</td>
                    <td title={r.sourceLabel}><div className="t-sub">{SOURCE_LABEL[r.sourceType]}</div><div style={{ fontSize: 11, color: "var(--faint)", fontFamily: "var(--mono)" }}>{r.dispatchSeq != null ? `${declarerDispatchNumber(r.dispatchSeq)} · ` : ""}{transportNumber(r.seq)}</div></td>
                    <td className="num">{money(r.amount, r.currency as "CDF" | "USD")}</td>
                    <td className="num">{money(r.paid, r.currency as "CDF" | "USD")}</td>
                    <td className="num" style={{ color: r.outstanding > 0 ? "var(--crit)" : undefined, fontWeight: r.outstanding > 0 ? 650 : undefined }}>{money(r.outstanding, r.currency as "CDF" | "USD")}</td>
                    <td><StatusBadge status={r.status} tone={STATUS_TONE[r.status]} label={STATUS_LABEL[r.status]} /></td>
                    <td>
                      {r.outstanding > 0 ? (
                        <RecordTransportPaymentForm transportId={r.id} transportSeq={r.seq} transporterName={r.transporterName} driverName={r.driverName} driverNo={r.driverNo} transportCost={r.amount} paidSoFar={r.paid} currency={r.currency as "CDF" | "USD"} outstanding={r.outstanding} tz={tz} />
                      ) : (
                        <button type="button" className="btn" disabled title="Fully paid — nothing remaining to pay">Paid</button>
                      )}
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                        <button type="button" className="icon-btn" title="Transport details" aria-label="Transport details" onClick={() => setDetailFor(r.id)}>
                          <Icon name="info" size={15} />
                        </button>
                        <button type="button" className="icon-btn" title={expanded === r.id ? "Hide payment history" : "View payment history"} aria-label="View payment history" aria-expanded={expanded === r.id} onClick={() => setExpanded(expanded === r.id ? null : r.id)}>
                          <Icon name="eye" size={15} />
                        </button>
                        <button type="button" className="icon-btn" title="Transporter statement" aria-label="Transporter statement" onClick={() => setStatementFor(r.transporterName)}>
                          <Icon name="file" size={15} />
                        </button>
                      </div>
                    </td>
                  </tr>
                  {expanded === r.id && (
                    <tr key={`${r.id}-history`}>
                      <td colSpan={9} style={{ background: "var(--surface-2)" }}>
                        <div style={{ padding: "8px 12px" }}>
                          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>PAYMENT HISTORY — {transportNumber(r.seq)}</div>
                          {r.payments.length === 0 ? (
                            <div style={{ fontSize: 12.5, color: "var(--muted)" }}>No payments recorded against this obligation yet.</div>
                          ) : (
                            <table>
                              <thead><tr><th>Date</th><th className="num">Amount</th><th>Method</th><th>Reference</th><th>Recorded By</th></tr></thead>
                              <tbody>
                                {r.payments.map((p) => (
                                  <tr key={p.id}>
                                    <td className="num">{fmtDate(p.date)}</td>
                                    <td className="num">{money(p.amount, r.currency as "CDF" | "USD")}</td>
                                    <td className="t-sub">{p.method}</td>
                                    <td className="t-sub">{p.referenceNumber || "—"}</td>
                                    <td className="t-sub">{p.createdByName}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {statementFor && <TransporterStatementModal transporterName={statementFor} onClose={() => setStatementFor(null)} />}
      {detailFor && <TransportDetailModal transportId={detailFor} canPay={canCreate} tz={tz} onClose={() => setDetailFor(null)} />}
    </div>
  );
}
