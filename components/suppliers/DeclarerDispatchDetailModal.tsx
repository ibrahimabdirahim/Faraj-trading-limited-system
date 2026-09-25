"use client";
import Link from "next/link";
import { lineTransportPerUnit } from "@/lib/lineTransport";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, unitMoney, money } from "@/lib/format";
import type { DeclarerDispatchRow } from "./DeclarerDispatchTable";

// Read-only detail view for one Declarer Dispatch (2026-09-14 "declarer dispatch: add driver
// details only", §10) — no server round trip needed, every field shown here is already on the
// row the table itself fetched (DeclarerDispatchRow), including each line's own real historical
// unitCost/currency (resolveDeclarerDispatchLineCosts in app/actions.ts) — Value below is simply
// quantity × that stored cost, never a second valuation formula (§9 of the same spec). Driver
// info shows "Not specified" for historical dispatches recorded before Driver existed (§14) —
// never a fabricated driver.
export default function DeclarerDispatchDetailModal({ row, onClose }: { row: DeclarerDispatchRow; onClose: () => void }) {
  const totalsByCurrency = new Map<string, number>();
  for (const l of row.lines) totalsByCurrency.set(l.currency, (totalsByCurrency.get(l.currency) ?? 0) + l.quantity * l.unitCost);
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
                <td className="num">{[...totalsByCurrency.entries()].map(([cur, v]) => money(v, cur as "CDF" | "USD")).join(" · ") || "—"}</td>
                {hasTransport && <td></td>}
                {hasTransport && <td className="num">{money(transportTotal, transportCur)}</td>}
              </tr></tfoot>
            </table>
          </div>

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
