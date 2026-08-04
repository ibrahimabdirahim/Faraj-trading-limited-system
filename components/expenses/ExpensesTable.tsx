"use client";
import { useMemo, useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmtDate, money, companyExpenseNumber } from "@/lib/format";
import ExpenseRowActions from "./ExpenseRowActions";

type Category = { id: string; name: string };
type Branch = { id: string; name: string };

export type ExpenseListRow = {
  id: string; seq: number; date: Date; categoryName: string; description: string;
  vendorName: string; branchName: string | null; currency: string; amount: number;
  paymentMethod: string; status: string; createdByName: string;
};

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };
const STATUS_CLASS: Record<string, string> = { draft: "missing", submitted: "pending", approved: "approved", rejected: "blocked", cancelled: "blocked" };

export default function ExpensesTable({
  rows, categories, branches, canEdit, canApprove, canDelete,
}: {
  rows: ExpenseListRow[]; categories: Category[]; branches: Branch[];
  canEdit: boolean; canApprove: boolean; canDelete: boolean;
}) {
  const [status, setStatus] = useState("");

  const filtered = useMemo(() => rows.filter((r) => !status || r.status === status), [rows, status]);

  if (rows.length === 0) {
    return (
      <div className="card"><div className="empty">
        <Icon name="coins" className="ico" size={44} stroke={1.5} />
        <div style={{ fontWeight: 640, fontSize: 15, color: "var(--text)" }}>No expenses yet</div>
        <div style={{ margin: "4px auto 0", maxWidth: 360 }}>Record a Head Office expense — rent, salaries, utilities — to track it separately from branch Daily Reports.</div>
      </div></div>
    );
  }

  return (
    <>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        {["", "draft", "submitted", "approved", "rejected", "cancelled"].map((s) => (
          <button key={s || "all"} className={`btn ${status === s ? "btn-primary" : ""}`} style={{ padding: "6px 12px", fontSize: 12.5 }} onClick={() => setStatus(s)}>
            {s ? STATUS_LABEL[s] : "All"}
          </button>
        ))}
      </div>
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Reference</th><th>Date</th><th>Category</th><th>Description</th><th>Vendor</th><th>Branch</th><th>Amount</th><th>Method</th><th>Status</th><th>Recorded By</th><th></th></tr></thead>
          <tbody>
            {filtered.map((r) => (
              <tr key={r.id}>
                <td className="t-name" style={{ fontFamily: "var(--mono)" }}>{companyExpenseNumber(r.seq)}</td>
                <td className="num">{fmtDate(r.date)}</td>
                <td><span className="prod-cat">{r.categoryName}</span></td>
                <td className="t-sub">{r.description}</td>
                <td className="t-sub">{r.vendorName || "—"}</td>
                <td className="t-sub">{r.branchName || "Head Office"}</td>
                <td className="num" style={{ fontWeight: 600 }}>{money(r.amount, r.currency as "CDF" | "USD")}</td>
                <td className="t-sub">{r.paymentMethod}</td>
                <td><span className={`status ${STATUS_CLASS[r.status] ?? "missing"}`}><i />{STATUS_LABEL[r.status] ?? r.status}</span></td>
                <td className="t-sub">{r.createdByName}</td>
                <td><ExpenseRowActions row={r} categories={categories} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
