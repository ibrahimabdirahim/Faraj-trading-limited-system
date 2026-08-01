import { fmt, fmtDate, fmtTime, money } from "@/lib/format";
import type { CurrencyConversionRow } from "@/lib/metrics";
import Icon from "@/components/shared/Icon";
import EditConversionForm from "./EditConversionForm";
import DeleteConversionButton from "./DeleteConversionButton";
import ApproveConversionButton from "./ApproveConversionButton";
import UnapproveConversionButton from "./UnapproveConversionButton";

function TypeBadge({ type }: { type: CurrencyConversionRow["type"] }) {
  const cdfToUsd = type === "CDF_TO_USD";
  return (
    <span style={{
      display: "inline-flex", alignItems: "center", gap: 4, padding: "3px 9px", borderRadius: 20,
      fontSize: 11, fontWeight: 650, whiteSpace: "nowrap",
      background: cdfToUsd ? "var(--cdf-soft)" : "var(--good-soft)",
      color: cdfToUsd ? "var(--cdf)" : "var(--good)",
    }}>
      {cdfToUsd ? "CDF → USD" : "USD → CDF"}
    </span>
  );
}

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

export default function CurrencyConversionHistory({ rows, canEdit, canDelete, canApprove }: { rows: CurrencyConversionRow[]; canEdit: boolean; canDelete: boolean; canApprove: boolean }) {
  const showActions = canEdit || canDelete || canApprove;
  return (
    <div className="card">
      <div className="card-head"><div><h3>Currency Conversion History</h3><div className="sub">Every manual currency exchange, both directions — full audit trail, newest first. Once approved, a conversion deducts the source amount and adds the converted amount to Available Cash.</div></div></div>
      {rows.length === 0 ? (
        <div className="empty">
          <Icon name="transfer" className="ico" size={40} stroke={1.5} />
          <div style={{ fontWeight: 620, color: "var(--text)" }}>No conversions recorded yet</div>
          <div style={{ margin: "4px auto 0", maxWidth: 340 }}>Once a physical currency exchange is completed, record it with &quot;Add Currency Conversion&quot; above.</div>
        </div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th>Date</th><th>Type</th><th>Status</th><th>Amount</th><th>Rate</th><th>Converted</th><th>Notes</th><th>Recorded By</th>{showActions && <th></th>}</tr></thead>
          <tbody>
            {rows.map((r) => {
              const sourceCurrency = r.type === "CDF_TO_USD" ? "CDF" : "USD";
              const destCurrency = r.type === "CDF_TO_USD" ? "USD" : "CDF";
              return (
                <tr key={r.id}>
                  <td className="num">{fmtDate(r.date)}</td>
                  <td><TypeBadge type={r.type} /></td>
                  <td><StatusBadge status={r.status} /></td>
                  <td className="num" style={{ fontWeight: 640 }}>{money(r.amount, sourceCurrency)}</td>
                  <td className="num">{fmt(r.exchangeRate, 2)}</td>
                  <td className="num" style={{ fontWeight: 640, color: "var(--good)" }}>{money(r.convertedAmount, destCurrency)}</td>
                  <td className="t-sub">{r.notes || "—"}</td>
                  <td className="t-sub">
                    <div>{r.createdByName} · {fmtDate(r.createdAt)} {fmtTime(r.createdAt)}</div>
                    {r.updatedAt && <div style={{ marginTop: 2 }}>Edited by {r.updatedByName} · {fmtDate(r.updatedAt)} {fmtTime(r.updatedAt)}</div>}
                    {r.approvedAt && <div style={{ marginTop: 2 }}>Approved by {r.approvedByName ?? "—"} · {fmtDate(r.approvedAt)} {fmtTime(r.approvedAt)}</div>}
                  </td>
                  {showActions && (
                    <td>
                      <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                        {r.status === "pending" && canApprove && <ApproveConversionButton id={r.id} sourceAmount={r.amount} sourceCurrency={sourceCurrency} destAmount={r.convertedAmount} destCurrency={destCurrency} />}
                        {r.locked ? (
                          canEdit && <UnapproveConversionButton id={r.id} />
                        ) : (
                          <>
                            {canEdit && <EditConversionForm conversion={r} />}
                            {canDelete && <DeleteConversionButton id={r.id} amount={r.convertedAmount} currency={destCurrency} />}
                          </>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table></div>
      )}
    </div>
  );
}
