"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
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

// Direction badge — 2026-09-17 "Currency Exchange — both sides" — every history row must show
// which way a given conversion actually went, now that both directions exist.
function DirectionBadge({ type }: { type: CurrencyConversionRow["type"] }) {
  return <span className="tag neutral" style={{ fontSize: 11, whiteSpace: "nowrap" }}>{type === "USD_TO_CDF" ? "USD → CDF" : "CDF → USD"}</span>;
}

// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  date: (r: CurrencyConversionRow) => r.date, direction: (r: CurrencyConversionRow) => r.type, status: (r: CurrencyConversionRow) => r.status,
  amount: (r: CurrencyConversionRow) => r.amount, rate: (r: CurrencyConversionRow) => r.exchangeRate, converted: (r: CurrencyConversionRow) => r.convertedAmount,
  notes: (r: CurrencyConversionRow) => r.notes, user: (r: CurrencyConversionRow) => r.createdByName,
};

export default function CurrencyConversionHistory({ rows, canEdit, canDelete, canApprove, tz }: { rows: CurrencyConversionRow[]; canEdit: boolean; canDelete: boolean; canApprove: boolean; tz: string }) {
  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  const showActions = canEdit || canDelete || canApprove;
  return (
    <div className="card">
      <div className="card-head"><div><h3>Currency Conversion History</h3><div className="sub">Every manual CDF ↔ USD currency exchange — full audit trail, newest first. Once approved, a conversion deducts the entered amount from the source currency&apos;s Available Cash and adds the converted amount to the destination currency&apos;s.</div></div></div>
      {rows.length === 0 ? (
        <div className="empty">
          <Icon name="transfer" className="ico" size={40} stroke={1.5} />
          <div style={{ fontWeight: 620, color: "var(--text)" }}>No conversions recorded yet</div>
          <div style={{ margin: "4px auto 0", maxWidth: 340 }}>Once a physical currency exchange is completed, record it with &quot;Add Currency Conversion&quot; above.</div>
        </div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr>{h("Date", "date")}{h("Direction", "direction")}{h("Status", "status")}{h("Amount", "amount")}{h("Rate", "rate")}{h("Converted", "converted")}{h("Notes", "notes")}{h("Recorded By", "user")}{showActions && <th></th>}</tr></thead>
          <tbody>
            {sorted.map((r) => {
              const sourceCcy = r.type === "USD_TO_CDF" ? "USD" : "CDF";
              const destCcy = r.type === "USD_TO_CDF" ? "CDF" : "USD";
              return (
                <tr key={r.id}>
                  <td className="num">{fmtDate(r.date)}</td>
                  <td><DirectionBadge type={r.type} /></td>
                  <td><StatusBadge status={r.status} /></td>
                  <td className="num" style={{ fontWeight: 640 }}>{money(r.amount, sourceCcy)}</td>
                  <td className="num">{fmt(r.exchangeRate, 2)}</td>
                  <td className="num" style={{ fontWeight: 640, color: "var(--good)" }}>{money(r.convertedAmount, destCcy)}</td>
                  <td className="t-sub">{r.notes || "—"}</td>
                  <td className="t-sub">
                    <div>{r.createdByName} · {formatLocalDate(r.createdAt, tz)} {formatLocalTime(r.createdAt, tz, { withZone: true })}</div>
                    {r.updatedAt && <div style={{ marginTop: 2 }}>Edited by {r.updatedByName} · {formatLocalDate(r.updatedAt, tz)} {formatLocalTime(r.updatedAt, tz, { withZone: true })}</div>}
                    {r.approvedAt && <div style={{ marginTop: 2 }}>Approved by {r.approvedByName ?? "—"} · {formatLocalDate(r.approvedAt, tz)} {formatLocalTime(r.approvedAt, tz, { withZone: true })}</div>}
                  </td>
                  {showActions && (
                    <td>
                      <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                        {r.status === "pending" && canApprove && <ApproveConversionButton id={r.id} sourceAmount={r.amount} sourceCurrency={sourceCcy} destAmount={r.convertedAmount} destCurrency={destCcy} />}
                        {r.locked ? (
                          canEdit && <UnapproveConversionButton id={r.id} />
                        ) : (
                          <>
                            {canEdit && <EditConversionForm conversion={r} tz={tz} />}
                            {canDelete && <DeleteConversionButton id={r.id} amount={r.convertedAmount} currency={destCcy} />}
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
