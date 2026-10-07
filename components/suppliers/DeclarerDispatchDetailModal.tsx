"use client";
import Link from "next/link";
import { lineTransportPerUnit } from "@/lib/lineTransport";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, unitMoney, money } from "@/lib/format";
import { formatMoneyByCurrency } from "@/lib/declarerDispatchTotals";
import { savedDispatchTotals, totalRateNote, type DeclarerDispatchRow } from "./DeclarerDispatchTable";

// Read-only detail view for one Declarer Dispatch (2026-09-14 "declarer dispatch: add driver
// details only", §10) — no server round trip needed, every field shown here is already on the
// row the table itself fetched (DeclarerDispatchRow), including each line's own real historical
// unitCost/currency (resolveDeclarerDispatchLineCosts in app/actions.ts) — Value below is simply
// quantity × that stored cost, never a second valuation formula (§9 of the same spec). Driver
// info shows "Not specified" for historical dispatches recorded before Driver existed (§14) —
// never a fabricated driver.
//
// Goods Value / Transport / Dispatch Total (2026-10-07): the same read model as the table row's
// cells (savedDispatchTotals → lib/declarerDispatchTotals.ts) — the dispatch's stored line transport,
// its one Transport payable, is what Central Stock capitalises, so the Total shown here is the
// dispatch's TRANSACTION value (goods + its transport), never relabelled as Central Stock's carrying value.
export default function DeclarerDispatchDetailModal({ row, currentRate = null, onClose }: { row: DeclarerDispatchRow; currentRate?: number | null; onClose: () => void }) {
  const totals = savedDispatchTotals(row, currentRate);
  const totalNote = totalRateNote(totals);
  const totalQuantity = row.lines.reduce((a, l) => a + l.quantity, 0);
  // Per-line transport (stored LINE amounts, in the dispatch's own transport currency) — shown as
  // "per unit" (amount ÷ quantity) and the line total, only when any line carries transport.
  const hasTransport = row.lines.some((l) => (l.transportCost ?? 0) > 0);
  const transportCur = (row.transports.find((t) => t.lineAllocated)?.currency ?? row.transports[0]?.currency ?? "CDF") as "CDF" | "USD";
  const transportTotal = row.lines.reduce((a, l) => a + (l.transportCost ?? 0), 0);

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 560 }}>
        <div className="modal-head"><Icon name="transfer" size={20} stroke={2} /><h3>Declarer Dispatch</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <div className="review-block">
            <div className="review-line"><span className="rl">Status</span><span className="rv">{row.status === "approved" ? "Approved" : "Pending"}</span></div>
            <div className="review-line"><span className="rl">Declarer</span><span className="rv">{row.declarerName}</span></div>
            <div className="review-line"><span className="rl">Reference</span><span className="rv">{row.reference || "—"}</span></div>
            <div className="review-line"><span className="rl">Destination</span><span className="rv">Central Stock</span></div>
          </div>

          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "14px 0 6px", letterSpacing: ".04em" }}>DRIVER DETAILS</div>
          <div className="review-block">
            <div className="review-line"><span className="rl">Driver</span><span className="rv">{row.driverName || "Not specified"}</span></div>
            <div className="review-line"><span className="rl">Phone No.</span><span className="rv">{row.driverNo || "—"}</span></div>
            <div className="review-line"><span className="rl">Advance</span><span className="rv num">{row.advanceAmount > 0 ? money(row.advanceAmount, row.advanceCurrency as "CDF" | "USD") : "—"}</span></div>
            <div className="review-line"><span className="rl">Dispatch Date</span><span className="rv">{fmtDate(row.date)}</span></div>
            <div className="review-line"><span className="rl">Arrival Date</span><span className="rv">{row.arrivalDate ? fmtDate(row.arrivalDate) : "—"}</span></div>
          </div>

          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "14px 0 6px", letterSpacing: ".04em" }}>GOODS</div>
          <div className="card table-wrap">
            <table>
              <thead><tr><th>Product</th><th className="num">Quantity</th><th className="num">Unit Cost</th><th className="num">Value</th>{hasTransport && <th className="num">Transport / Unit</th>}{hasTransport && <th className="num">Transport</th>}</tr></thead>
              <tbody>
                {row.lines.map((l, i) => (
                  <tr key={i}>
                    <td>{l.productName}</td>
                    <td className="num">{fmt(l.quantity)}</td>
                    <td className="num">{unitMoney(l.unitCost, l.currency as "CDF" | "USD")}</td>
                    <td className="num">{money(l.quantity * l.unitCost, l.currency as "CDF" | "USD")}</td>
                    {hasTransport && <td className="num">{l.transportCost && l.quantity > 0 ? unitMoney(lineTransportPerUnit(l.transportCost, l.quantity), transportCur) : "—"}</td>}
                    {hasTransport && <td className="num">{l.transportCost ? money(l.transportCost, transportCur) : "—"}</td>}
                  </tr>
                ))}
              </tbody>
              <tfoot><tr className="report-totals-row">
                <td>TOTAL</td>
                <td className="num">{fmt(totalQuantity)} Units</td>
                <td></td>
                <td className="num">{formatMoneyByCurrency(totals.goods, money)}</td>
                {hasTransport && <td></td>}
                {hasTransport && <td className="num">{money(transportTotal, transportCur)}</td>}
              </tr></tfoot>
            </table>
          </div>

          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "14px 0 6px", letterSpacing: ".04em" }}>DISPATCH TOTAL</div>
          <div className="review-block">
            <div className="review-line"><span className="rl">Goods Value</span><span className="rv num">{formatMoneyByCurrency(totals.goods, money)}</span></div>
            <div className="review-line"><span className="rl">+ Transport</span><span className="rv num">{totals.transport ? money(totals.transport.amount, totals.transport.currency) : "—"}</span></div>
            <div className="review-line"><span className="rl">= Dispatch Total</span><span className="rv num">{totals.total ? formatMoneyByCurrency(totals.total, money) : "—"}</span></div>
          </div>
          <p className="t-sub" style={{ margin: "6px 2px 0" }}>
            {totals.transport
              ? `Transport is this dispatch's own recorded transport (its one Transport payable) — the same amount Central Stock adds to these goods' landed cost, once.${totalNote ? ` Total: ${totalNote}.` : ""}`
              : "No transport was recorded on this dispatch, so nothing beyond the goods value reached Central Stock from it."}
          </p>

          <label className="field-label" style={{ marginTop: 14 }}>Notes</label>
          <p style={{ fontSize: 13 }}>{row.notes || "—"}</p>
        </div>
        <div className="modal-foot">
          <Link href={`/print/declarer-dispatch/${row.id}`} target="_blank" className="btn"><Icon name="printer" className="ico" size={15} />Print</Link>
          <div className="spacer" />
          <button className="btn btn-primary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
