import { fmt, fmtDate, money } from "@/lib/format";
import { formatLocalDate, formatLocalTime } from "@/lib/timezone";
import type { CurrencyConversionRow } from "@/lib/metrics";
import Icon from "@/components/shared/Icon";
import EditConversionForm from "./EditConversionForm";
import DeleteConversionButton from "./DeleteConversionButton";
import ApproveConversionButton from "./ApproveConversionButton";
import UnapproveConversionButton from "./UnapproveConversionButton";

function StatusBadge({ status }: { status: CurrencyConversionRow["status"] }) {
  const approved = status === "approved";
  return (
    <span style={{
      display: "inline-flex", alignItems: "center", gap: 4, padding: "3px 9px", borderRadius: 20,
      fontSize: 11, fontWeight: 650, whiteSpace: "nowrap",
      background: approved ? "var(--good-soft)" : "var(--warn-soft)",
      color: approved ? "var(--good)" : "var(--warn)",
    }}>
      <Icon name={approved ? "checkCircle" : "info"} size={11} />
      {approved ? "Approved" : "Pending"}
    </span>
  );
}

export default function CurrencyConversionHistory({ rows, canEdit, canDelete, canApprove, tz }: { rows: CurrencyConversionRow[]; canEdit: boolean; canDelete: boolean; canApprove: boolean; tz: string }) {
  const showActions = canEdit || canDelete || canApprove;
  return (
    <div className="card">
      <div className="card-head"><div><h3>Currency Conversion History</h3><div className="sub">Every manual CDF → USD currency exchange — full audit trail, newest first. Once approved, a conversion deducts the amount from Available CDF Cash and adds the converted amount to Available USD Cash.</div></div></div>
      {rows.length === 0 ? (
        <div className="empty">
          <Icon name="transfer" className="ico" size={40} stroke={1.5} />
          <div style={{ fontWeight: 620, color: "var(--text)" }}>No conversions recorded yet</div>
          <div style={{ margin: "4px auto 0", maxWidth: 340 }}>Once a physical currency exchange is completed, record it with &quot;Add Currency Conversion&quot; above.</div>
        </div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th>Date</th><th>Status</th><th>Amount (CDF)</th><th>Rate</th><th>Converted (USD)</th><th>Notes</th><th>Recorded By</th>{showActions && <th></th>}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="num">{fmtDate(r.date)}</td>
                <td><StatusBadge status={r.status} /></td>
                <td className="num" style={{ fontWeight: 640 }}>{money(r.amount, "CDF")}</td>
                <td className="num">{fmt(r.exchangeRate, 2)}</td>
                <td className="num" style={{ fontWeight: 640, color: "var(--good)" }}>{money(r.convertedAmount, "USD")}</td>
                <td className="t-sub">{r.notes || "—"}</td>
                <td className="t-sub">
                  <div>{r.createdByName} · {formatLocalDate(r.createdAt, tz)} {formatLocalTime(r.createdAt, tz, { withZone: true })}</div>
                  {r.updatedAt && <div style={{ marginTop: 2 }}>Edited by {r.updatedByName} · {formatLocalDate(r.updatedAt, tz)} {formatLocalTime(r.updatedAt, tz, { withZone: true })}</div>}
                  {r.approvedAt && <div style={{ marginTop: 2 }}>Approved by {r.approvedByName ?? "—"} · {formatLocalDate(r.approvedAt, tz)} {formatLocalTime(r.approvedAt, tz, { withZone: true })}</div>}
                </td>
                {showActions && (
                  <td>
                    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                      {r.status === "pending" && canApprove && <ApproveConversionButton id={r.id} sourceAmount={r.amount} sourceCurrency="CDF" destAmount={r.convertedAmount} destCurrency="USD" />}
                      {r.locked ? (
                        canEdit && <UnapproveConversionButton id={r.id} />
                      ) : (
                        <>
                          {canEdit && <EditConversionForm conversion={r} tz={tz} />}
                          {canDelete && <DeleteConversionButton id={r.id} amount={r.convertedAmount} currency="USD" />}
                        </>
                      )}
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
