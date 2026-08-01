import { fmt, fmtDate, fmtTime } from "@/lib/format";
import type { CurrencyConversionRow } from "@/lib/metrics";
import Icon from "@/components/shared/Icon";
import EditConversionForm from "./EditConversionForm";
import DeleteConversionButton from "./DeleteConversionButton";

export default function CurrencyConversionHistory({ rows, canEdit, canDelete }: { rows: CurrencyConversionRow[]; canEdit: boolean; canDelete: boolean }) {
  const showActions = canEdit || canDelete;
  return (
    <div className="card">
      <div className="card-head"><div><h3>Currency Conversion History</h3><div className="sub">Every manual CDF → USD exchange — full audit trail, newest first</div></div></div>
      {rows.length === 0 ? (
        <div className="empty">
          <Icon name="transfer" className="ico" size={40} stroke={1.5} />
          <div style={{ fontWeight: 620, color: "var(--text)" }}>No conversions recorded yet</div>
          <div style={{ margin: "4px auto 0", maxWidth: 340 }}>Once a physical CDF → USD exchange is completed, record it with &quot;Add Converted USD&quot; above.</div>
        </div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th>Date</th><th>CDF Exchanged</th><th>Rate</th><th>USD Received</th><th>Notes</th><th>Recorded By</th>{showActions && <th></th>}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="num">{fmtDate(r.date)}</td>
                <td className="num" style={{ fontWeight: 640 }}>{fmt(r.cdfAmount)} FC</td>
                <td className="num">{fmt(r.exchangeRate, 2)}</td>
                <td className="num" style={{ fontWeight: 640, color: "var(--good)" }}>${fmt(r.usdAmount, 2)}</td>
                <td className="t-sub">{r.notes || "—"}</td>
                <td className="t-sub">
                  <div>{r.createdByName} · {fmtDate(r.createdAt)} {fmtTime(r.createdAt)}</div>
                  {r.updatedAt && <div style={{ marginTop: 2 }}>Edited by {r.updatedByName} · {fmtDate(r.updatedAt)} {fmtTime(r.updatedAt)}</div>}
                </td>
                {showActions && (
                  <td>
                    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                      {canEdit && <EditConversionForm conversion={r} />}
                      {canDelete && <DeleteConversionButton id={r.id} usdAmount={r.usdAmount} />}
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </div>
  );
}
