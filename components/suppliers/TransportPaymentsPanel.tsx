"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import ExportToolbar from "@/components/shared/ExportToolbar";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { toast } from "@/lib/toast";
import { fmtDate, money } from "@/lib/format";
import StatusBadge from "@/components/shared/StatusBadge";
import { deleteTransportPayment } from "@/app/actions";
import { flattenTransportPaymentHistory, transportNumber, type TransportPayableRow, type TransportPaymentHistoryRow, type TransportPaymentStatus } from "@/lib/transport";

const STATUS_TONE: Record<TransportPaymentStatus, "approved" | "pending" | "blocked"> = { paid: "approved", partial: "pending", unpaid: "blocked" };
const STATUS_LABEL: Record<TransportPaymentStatus, string> = { paid: "Paid", partial: "Partially Paid", unpaid: "Unpaid" };
const SOURCE_LABEL = { purchase: "Purchase", goods_received: "Goods Received", dispatch: "Declarer Dispatch" } as const;

const FILTER_DEFAULTS = { q: "", from: "", to: "" };
const SORTERS = {
  date: (r: TransportPaymentHistoryRow) => r.date, transporter: (r: TransportPaymentHistoryRow) => r.transporterName, obligation: (r: TransportPaymentHistoryRow) => r.transportSeq,
  original: (r: TransportPaymentHistoryRow) => r.originalAmount, amount: (r: TransportPaymentHistoryRow) => r.amount, remaining: (r: TransportPaymentHistoryRow) => r.outstandingAfter,
  method: (r: TransportPaymentHistoryRow) => r.method, reference: (r: TransportPaymentHistoryRow) => r.referenceNumber, user: (r: TransportPaymentHistoryRow) => r.createdByName,
};

// The "Transport Payments" tab — every payment recorded against every Transport obligation,
// flattened from the SAME getTransportPayableRows rows the Obligations tab renders
// (flattenTransportPaymentHistory, lib/transport.ts): never a second query, never a second record,
// so a payment here can never disagree with the obligation row it belongs to. Deleting a payment
// (suppliers:delete + own password, deleteTransportPayment) restores that obligation's outstanding
// and Available Cash by the same amount, since both are computed live.
export default function TransportPaymentsPanel({ rows, canDelete, canExport }: { rows: TransportPayableRow[]; canDelete: boolean; canExport?: boolean }) {
  const router = useRouter();
  const [{ q, from, to }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);
  const [deleting, setDeleting] = useState<TransportPaymentHistoryRow | null>(null);
  const [viewingObligation, setViewingObligation] = useState<TransportPayableRow | null>(null);
  const obligationById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);

  const payments = useMemo(() => flattenTransportPaymentHistory(rows), [rows]);
  const filtered = useMemo(() => payments.filter((p) => {
    if (q && !`${p.transporterName} ${p.referenceNumber} ${transportNumber(p.transportSeq)} ${p.method}`.toLowerCase().includes(q.toLowerCase())) return false;
    // "YYYY-MM-DD" string comparison — never round-tripped through Date (see lib/format.ts).
    if (from && p.date < from) return false;
    if (to && p.date > to) return false;
    return true;
  }), [payments, q, from, to]);
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS, { key: "date", dir: "desc" });
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  // Per currency, never blended (same rule as every other total in this app).
  const totalsByCurrency = useMemo(() => {
    const m = new Map<"CDF" | "USD", number>();
    for (const p of filtered) { const c = p.currency === "USD" ? "USD" : "CDF"; m.set(c, (m.get(c) ?? 0) + p.amount); }
    return [...m.entries()];
  }, [filtered]);

  const exportColumns = ["Date", "Transporter", "Transport Obligation", "Original Cost", "Payment Amount", "Remaining Balance", "Payment Method", "Reference", "Recorded By"];
  const exportRows = sorted.map((p) => [fmtDate(p.date), p.transporterName, transportNumber(p.transportSeq), money(p.originalAmount, p.currency as "CDF" | "USD"), money(p.amount, p.currency as "CDF" | "USD"), money(p.outstandingAfter, p.currency as "CDF" | "USD"), p.method, p.referenceNumber || "—", p.createdByName]);
  const active = !!(q || from || to);

  return (
    <div className="card" style={{ padding: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
        <div><h3 style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>Transport Payments</h3><div className="sub" style={{ fontSize: 12.5, color: "var(--muted)" }}>Payments made against existing transport obligations</div></div>
      </div>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 14 }}>
        <div className="fg" style={{ minWidth: 240 }}>
          <label className="field-label">Search</label>
          <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search transporter or reference…" />
        </div>
        <div className="fg" style={{ minWidth: 140 }}><label className="field-label">Start date</label><input type="date" className="field" value={from} onChange={(e) => setFilter("from", e.target.value)} /></div>
        <div className="fg" style={{ minWidth: 140 }}><label className="field-label">End date</label><input type="date" className="field" value={to} onChange={(e) => setFilter("to", e.target.value)} /></div>
        {active && <button type="button" className="btn" onClick={resetFilters}><Icon name="x" size={14} className="ico" />Reset filters</button>}
        {canExport && <ExportToolbar filename="transport-payments" title="Transport Payments" columns={exportColumns} rows={exportRows} />}
      </div>

      <div className="transport-kpis">
        {(totalsByCurrency.length > 0 ? totalsByCurrency : [["CDF", 0] as const]).map(([cur, total]) => (
          <div key={cur} className="transport-kpi">
            <div className="kpi-ico" style={{ background: "var(--good-soft)", color: "var(--good)" }}><Icon name="download" size={18} /></div>
            <div><div className="transport-kpi-label">Total Payments{totalsByCurrency.length > 1 ? ` (${cur})` : ""}</div><div className="transport-kpi-val">{money(total, cur)}</div></div>
          </div>
        ))}
        <div className="transport-kpi">
          <div className="kpi-ico" style={{ background: "var(--brand-soft)", color: "var(--brand)" }}><Icon name="history" size={18} /></div>
          <div><div className="transport-kpi-label">Payment Count</div><div className="transport-kpi-val">{filtered.length}</div></div>
        </div>
      </div>

      {payments.length === 0 ? (
        <EmptyState icon="coins" title="No transport payments yet" description="Pay a transport obligation from the Transport Obligations tab — every payment appears here." />
      ) : sorted.length === 0 ? (
        <EmptyState icon="coins" title="No payments match these filters" action={<button type="button" className="btn" onClick={resetFilters}>Reset filters</button>} />
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr>
              {h("Date", "date")}{h("Transporter", "transporter")}{h("Transport Obligation", "obligation")}
              {h("Original Cost", "original", "num")}{h("Payment Amount", "amount", "num")}{h("Remaining Balance", "remaining", "num")}
              {h("Method", "method")}{h("Reference", "reference")}{h("Recorded By", "user")}<th></th>
            </tr></thead>
            <tbody>
              {sorted.map((p) => (
                <tr key={p.id}>
                  <td className="num">{fmtDate(p.date)}</td>
                  <td className="t-name">{p.transporterName}</td>
                  <td>
                    <button type="button" className="link-btn" style={{ fontFamily: "var(--mono)", fontSize: 11.5 }} title="View linked obligation" onClick={() => { const ob = obligationById.get(p.transportId); if (ob) setViewingObligation(ob); }}>
                      {transportNumber(p.transportSeq)}
                    </button>
                  </td>
                  <td className="num">{money(p.originalAmount, p.currency as "CDF" | "USD")}</td>
                  <td className="num">{money(p.amount, p.currency as "CDF" | "USD")}</td>
                  <td className="num" style={{ color: p.outstandingAfter > 0 ? "var(--crit)" : undefined }}>{money(p.outstandingAfter, p.currency as "CDF" | "USD")}</td>
                  <td className="t-sub">{p.method}</td>
                  <td className="t-sub">{p.referenceNumber || "—"}</td>
                  <td className="t-sub">{p.createdByName}</td>
                  <td>
                    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                      <button type="button" className="icon-btn" title="View linked obligation" aria-label="View linked obligation" onClick={() => { const ob = obligationById.get(p.transportId); if (ob) setViewingObligation(ob); }}><Icon name="eye" size={15} /></button>
                      {canDelete && <button type="button" className="icon-btn" title="Delete payment" aria-label="Delete payment" onClick={() => setDeleting(p)}><Icon name="trash" size={15} /></button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {deleting && (
        <ConfirmDeleteModal
          title="Delete this transport payment?"
          description={`This restores ${deleting.transporterName}'s outstanding balance and Available Cash by ${money(deleting.amount, deleting.currency as "CDF" | "USD")}. This can't be undone.`}
          onClose={() => setDeleting(null)}
          onConfirm={(password) => deleteTransportPayment(deleting.id, password)}
          onSuccess={() => { const name = deleting.transporterName; setDeleting(null); toast("Transport payment deleted", name); router.refresh(); }}
        />
      )}
      {/* §7 "Clicking the payment should allow the user to view the linked obligation" — the SAME
          row already in `rows` (no second query), so this can never disagree with the Obligations tab. */}
      {viewingObligation && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setViewingObligation(null); }}>
          <div className="modal" style={{ maxWidth: 440 }}>
            <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>Linked Transport Obligation</h3>
              <button type="button" className="close" onClick={() => setViewingObligation(null)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="review-block">
                <div className="review-line"><span className="rl">Obligation</span><span className="rv" style={{ fontFamily: "var(--mono)" }}>{transportNumber(viewingObligation.seq)}</span></div>
                <div className="review-line"><span className="rl">Transporter</span><span className="rv">{viewingObligation.transporterName}</span></div>
                <div className="review-line"><span className="rl">Source</span><span className="rv">{SOURCE_LABEL[viewingObligation.sourceType]}</span></div>
                <div className="review-line"><span className="rl">Transport Cost</span><span className="rv num">{money(viewingObligation.amount, viewingObligation.currency as "CDF" | "USD")}</span></div>
                <div className="review-line"><span className="rl">Paid</span><span className="rv num">{money(viewingObligation.paid, viewingObligation.currency as "CDF" | "USD")}</span></div>
                <div className="review-line" style={{ borderTop: "1px solid var(--border)", paddingTop: 8, marginTop: 4 }}>
                  <span className="rl" style={{ fontWeight: 700 }}>Outstanding</span>
                  <span className="rv num" style={{ fontWeight: 700 }}>{money(viewingObligation.outstanding, viewingObligation.currency as "CDF" | "USD")}</span>
                </div>
                <div className="review-line"><span className="rl">Status</span><StatusBadge status={viewingObligation.status} tone={STATUS_TONE[viewingObligation.status]} label={STATUS_LABEL[viewingObligation.status]} /></div>
              </div>
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setViewingObligation(null)}>Close</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
