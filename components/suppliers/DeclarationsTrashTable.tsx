"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { restoreDeclaration, type DeletedDeclarationRow } from "@/app/actions";
import { fmtDate, money } from "@/lib/format";
import { convertOneWay } from "@/lib/currencySettlementMath";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

function RowActions({ row }: { row: DeletedDeclarationRow }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function doRestore() {
    setBusy(true);
    try {
      const res = await restoreDeclaration(row.id);
      if (res.ok) { toast("Declaration restored", `${row.declarationNumber} · ${row.supplierName}`); router.refresh(); }
      else toast("Could not restore", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not restore", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      <button className="icon-btn" title="Restore" aria-label="Restore" disabled={busy} onClick={doRestore}><Icon name="transfer" size={15} /></button>
    </div>
  );
}

// Restore-only — see this page's own comment for why no permanent-delete action exists here.
export default function DeclarationsTrashTable({ rows }: { rows: DeletedDeclarationRow[] }) {
  if (rows.length === 0) {
    return (
      <div className="card"><div className="empty">
        <Icon name="trash" className="ico" size={44} stroke={1.5} />
        <div style={{ fontWeight: 640, fontSize: 15, color: "var(--text)" }}>Trash is empty</div>
        <div style={{ margin: "4px auto 0", maxWidth: 360 }}>Deleted declarations show up here, so real business history is never lost by mistake.</div>
      </div></div>
    );
  }

  return (
    <div className="card table-wrap">
      <table>
        <thead><tr><th>Declaration #</th><th>Supplier</th><th>Date</th><th>Amount</th><th>Goods Receipts</th><th>Payments</th><th>Deleted</th><th>Deleted By</th><th>Reason</th><th></th></tr></thead>
        <tbody>
          {rows.map((r) => {
            const equivalent = r.exchangeRate ? convertOneWay(r.totalAmount, r.currency as "CDF" | "USD", r.exchangeRate) : null;
            const otherCurrency = r.currency === "USD" ? "CDF" : "USD";
            return (
              <tr key={r.id}>
                <td className="t-sub" style={{ fontFamily: "var(--mono)" }}>{r.declarationNumber}</td>
                <td className="t-name">{r.supplierName}</td>
                <td className="num">{fmtDate(r.date)}</td>
                <td className="num">{money(r.totalAmount, r.currency as "CDF" | "USD")}{equivalent !== null ? ` (≈ ${otherCurrency} ${equivalent.toLocaleString()})` : ""}</td>
                <td className="num">{r.goodsReceiptCount}</td>
                <td className="num">{r.paymentCount}</td>
                <td className="t-sub">{fmtDate(r.deletedAt)}</td>
                <td className="t-sub">{r.deletedByName}</td>
                <td className="dot-unit">{r.deletionReason || "—"}</td>
                <td><RowActions row={r} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
