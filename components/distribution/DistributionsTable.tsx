"use client";
import { useMemo, useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, distributionNumber } from "@/lib/format";
import DistributionRowActions, { type DistributionRow } from "./DistributionRowActions";

type Option = { id: string; name: string };
type StockRow = { productId: string; productName: string; unit: string; available: number };

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", completed: "Completed", cancelled: "Cancelled" };
const STATUS_CLASS: Record<string, string> = { draft: "missing", submitted: "pending", approved: "pending", completed: "approved", cancelled: "blocked" };

export default function DistributionsTable({
  rows, warehouses, branches, products, stockByWarehouse, canEdit, canApprove, canDelete,
}: {
  rows: DistributionRow[]; warehouses: Option[]; branches: Option[]; products: { id: string; name: string; unit: string }[];
  stockByWarehouse: Record<string, StockRow[]>;
  canEdit: boolean; canApprove: boolean; canDelete: boolean;
}) {
  const [status, setStatus] = useState("");

  const filtered = useMemo(() => rows.filter((r) => !status || r.status === status), [rows, status]);

  if (rows.length === 0) {
    return (
      <div className="card"><div className="empty">
        <Icon name="transfer" className="ico" size={44} stroke={1.5} />
        <div style={{ fontWeight: 640, fontSize: 15, color: "var(--text)" }}>No distributions yet</div>
        <div style={{ margin: "4px auto 0", maxWidth: 360 }}>Create a distribution to send warehouse stock to a branch.</div>
      </div></div>
    );
  }

  return (
    <>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        {["", "draft", "submitted", "approved", "completed", "cancelled"].map((s) => (
          <button key={s || "all"} className={`btn ${status === s ? "btn-primary" : ""}`} style={{ padding: "6px 12px", fontSize: 12.5 }} onClick={() => setStatus(s)}>
            {s ? STATUS_LABEL[s] : "All"}
          </button>
        ))}
      </div>
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Reference</th><th>Date</th><th>Warehouse</th><th>Branch</th><th>Products</th><th>Qty</th><th>Status</th><th>Created By</th><th></th></tr></thead>
          <tbody>
            {filtered.map((r) => (
              <tr key={r.id}>
                <td className="t-name" style={{ fontFamily: "var(--mono)" }}>{distributionNumber(r.seq)}</td>
                <td className="num">{fmtDate(r.date)}</td>
                <td className="t-sub">{r.warehouseName}</td>
                <td className="t-sub" title={r.branchNames.join(", ")}>
                  {r.branchNames.length <= 2 ? r.branchNames.join(", ") : `${r.branchNames.slice(0, 2).join(", ")} +${r.branchNames.length - 2} more`}
                </td>
                <td className="t-sub">{r.lineCount} product{r.lineCount === 1 ? "" : "s"}</td>
                <td className="num">{fmt(r.totalQtySent)}</td>
                <td>
                  <span className={`status ${STATUS_CLASS[r.status] ?? "missing"}`}><i />{STATUS_LABEL[r.status] ?? r.status}</span>
                  {r.hasDiscrepancy && <span className="status blocked" style={{ marginLeft: 6 }}><i />Discrepancy</span>}
                </td>
                <td className="t-sub">{r.createdByName}</td>
                <td>
                  <DistributionRowActions
                    row={r} warehouses={warehouses} branches={branches} products={products} stockByWarehouse={stockByWarehouse}
                    canEdit={canEdit} canApprove={canApprove} canDelete={canDelete}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
