"use client";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmtDate, money } from "@/lib/format";
import { getTransporterStatementAction } from "@/app/actions";
import type { TransporterStatement } from "@/lib/transport";
import { rateText, usdEquivalentText } from "@/lib/transportRate";

// A single transporter's own statement (§24) — Transport Cost / Transport Payment / Running
// Balance, exactly the running-ledger convention Supplier/Branch/Customer/Declarer Statements
// already use (lib/statementBuilders.ts), reusing the SAME getTransportPayableRows every other
// Transport surface reads (see getTransporterStatementAction, app/actions.ts). Deliberately does
// NOT show the company-wide Transport Opening Balance — see buildTransporterStatement's own
// comment (lib/transport.ts) for why that figure has no natural per-transporter allocation.
export default function TransporterStatementModal({ transporterName, onClose }: { transporterName: string; onClose: () => void }) {
  const [statements, setStatements] = useState<TransporterStatement[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    getTransporterStatementAction(transporterName).then((s) => { if (!cancelled) setStatements(s); });
    return () => { cancelled = true; };
  }, [transporterName]);

  return (
    <div className="overlay overlay-lg" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal modal-lg" style={{ maxWidth: 900 }}>
        <div className="modal-head"><Icon name="file" size={20} stroke={2} /><h3>Transporter Statement — {transporterName}</h3>
          <button type="button" className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          {statements === null ? (
            <div style={{ padding: "20px 0", textAlign: "center", color: "var(--muted)" }}>Loading…</div>
          ) : statements.length === 0 ? (
            <div style={{ padding: "20px 0", textAlign: "center", color: "var(--muted)" }}>No transport recorded for this transporter.</div>
          ) : (
            statements.map((s) => (
              <div key={s.currency} className="card table-wrap" style={{ marginBottom: 14 }}>
                <div style={{ padding: "10px 14px", fontWeight: 700, fontSize: 12.5, borderBottom: "1px solid var(--border)" }}>{s.currency}</div>
                <table>
                  <thead><tr><th>Date</th><th>Description</th><th>Obligation</th><th>Reference</th><th className="num">Transport Cost</th><th className="num">Payment</th><th className="num">Rate (FC/$)</th><th className="num">USD Equivalent</th><th className="num">Balance</th></tr></thead>
                  <tbody>
                    {s.lines.map((l, i) => (
                      <tr key={i}>
                        <td className="num">{fmtDate(l.date)}</td>
                        <td className="t-sub">{l.description}</td>
                        <td className="t-sub" style={{ fontFamily: "var(--mono)" }}>{l.obligationNumber}</td>
                        <td className="t-sub">{l.reference || "—"}</td>
                        <td className="num">{l.debit > 0 ? `+${money(l.debit, s.currency)}` : "—"}</td>
                        <td className="num">{l.credit > 0 ? `-${money(l.credit, s.currency)}` : "—"}</td>
                        <td className="num t-sub">{l.description === "Transport Payment" ? rateText(l.exchangeRate) : "—"}</td>
                        <td className="num">{l.description === "Transport Payment" ? usdEquivalentText({ amount: l.credit, currency: s.currency, exchangeRate: l.exchangeRate }) : "—"}</td>
                        <td className="num" style={{ fontWeight: 650 }}>{money(l.balance, s.currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot><tr className="report-totals-row">
                    <td colSpan={4}>Closing Balance</td>
                    <td className="num">{money(s.totalCost, s.currency)}</td>
                    <td className="num">{money(s.totalPaid, s.currency)}</td>
                    <td colSpan={2}></td>
                    <td className="num">{money(s.closingBalance, s.currency)}</td>
                  </tr></tfoot>
                </table>
              </div>
            ))
          )}
        </div>
        <div className="modal-foot"><button type="button" className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
