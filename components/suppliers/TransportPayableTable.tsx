"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useMemo, useState } from "react";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { fmtDate, money } from "@/lib/format";
import type { TransportPayableRow, TransportPaymentStatus } from "@/lib/transport";
import RecordTransportPaymentForm from "./RecordTransportPaymentForm";

const FILTER_DEFAULTS = { q: "" };
const STATUS_TONE: Record<TransportPaymentStatus, "approved" | "pending" | "blocked"> = { paid: "approved", partial: "pending", unpaid: "blocked" };
const STATUS_LABEL: Record<TransportPaymentStatus, string> = { paid: "Paid", partial: "Partially Paid", unpaid: "Unpaid" };

// The "Transport Payable" screen (2026-09-20 "Correct Transport Workflow") — the ONE place that
// shows every Transport obligation (from both Supplier Purchases and Declarer Dispatches),
// its transporter, cost, paid, and outstanding, with a button to record a payment against it and
// its own payment history. Outstanding/status are already computed server-side
// (getTransportPayableRows, lib/transport.ts) — never recomputed here with a second formula.
// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  date: (r: TransportPayableRow) => r.date, transporter: (r: TransportPayableRow) => r.transporterName, source: (r: TransportPayableRow) => r.sourceLabel,
  amount: (r: TransportPayableRow) => r.amount, paid: (r: TransportPayableRow) => r.paid, outstanding: (r: TransportPayableRow) => r.outstanding,
  status: (r: TransportPayableRow) => r.status,
};

export default function TransportPayableTable({ rows, tz }: { rows: TransportPayableRow[]; tz: string }) {
  const [{ q }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);
  const [expanded, setExpanded] = useState<string | null>(null);

  const filtered = useMemo(() => rows.filter((r) => {
    if (!q) return true;
    const hay = `${r.transporterName} ${r.sourceLabel} ${r.reference}`.toLowerCase();
    return hay.includes(q.toLowerCase());
  }), [rows, q]);

  const totalCdf = filtered.reduce((a, r) => a + (r.currency === "CDF" ? r.outstanding : 0), 0);
  const totalUsd = filtered.reduce((a, r) => a + (r.currency === "USD" ? r.outstanding : 0), 0);

  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  if (rows.length === 0) {
    return <EmptyState icon="finance" title="No transport recorded yet" description="Record transport from a Purchase or Declarer Dispatch row to track it here." />;
  }

  return (
    <>
      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ minWidth: 220 }}>
            <label className="field-label">Search</label>
            <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search transporter or source…" />
          </div>
          {q && <button type="button" className="btn" onClick={resetFilters}><Icon name="x" size={14} className="ico" />Reset filters</button>}
        </div>
      </div>
      {filtered.length === 0 ? (
        <EmptyState icon="finance" title="No transport matches this search" action={<button type="button" className="btn" onClick={resetFilters}>Reset filters</button>} />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              {h("Date", "date")}{h("Transporter", "transporter")}{h("Source", "source")}
              {h("Transport Cost", "amount", "num")}{h("Paid", "paid", "num")}{h("Outstanding", "outstanding", "num")}
              {h("Status", "status")}<th></th><th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => (
                <>
                  <tr key={r.id}>
                    <td className="num">{fmtDate(r.date)}</td>
                    <td className="t-name">{r.transporterName}</td>
                    <td className="t-sub">{r.sourceLabel}</td>
                    <td className="num">{money(r.amount, r.currency as "CDF" | "USD")}</td>
                    <td className="num">{money(r.paid, r.currency as "CDF" | "USD")}</td>
                    <td className="num">{money(r.outstanding, r.currency as "CDF" | "USD")}</td>
                    <td><StatusBadge status={r.status} tone={STATUS_TONE[r.status]} label={STATUS_LABEL[r.status]} /></td>
                    <td>
                      {r.outstanding > 0 && (
                        <RecordTransportPaymentForm transportId={r.id} transporterName={r.transporterName} currency={r.currency as "CDF" | "USD"} outstanding={r.outstanding} tz={tz} />
                      )}
                    </td>
                    <td>
                      {r.payments.length > 0 && (
                        <button type="button" className="icon-btn" title="Payment history" aria-label="Payment history" onClick={() => setExpanded(expanded === r.id ? null : r.id)}>
                          <Icon name="chevronDown" size={15} style={{ transform: expanded === r.id ? "rotate(180deg)" : undefined }} />
                        </button>
                      )}
                    </td>
                  </tr>
                  {expanded === r.id && r.payments.length > 0 && (
                    <tr key={`${r.id}-history`}>
                      <td colSpan={9} style={{ background: "var(--bg-alt, rgba(0,0,0,0.02))" }}>
                        <div style={{ padding: "8px 12px" }}>
                          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>PAYMENT HISTORY</div>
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
                        </div>
                      </td>
                    </tr>
                  )}
                </>
              ))}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td colSpan={5}>TOTAL OUTSTANDING TRANSPORT</td>
              <td className="num">{totalCdf > 0 ? `${money(totalCdf, "CDF")}` : "—"}{totalUsd > 0 ? ` / ${money(totalUsd, "USD")}` : ""}</td>
              <td colSpan={3}></td>
            </tr></tfoot>
          </table>
        </div>
      )}
    </>
  );
}
