"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import EmptyState from "@/components/shared/EmptyState";
import StatusBadge from "@/components/shared/StatusBadge";
import DeleteOrInactivateModal from "@/components/shared/DeleteOrInactivateModal";
import { money } from "@/lib/format";
import { deleteCustomer, getCustomerDeletionPreview, markCustomerInactive } from "@/app/actions";
import CustomerForm from "./CustomerForm";
import CustomerDetailModal from "./CustomerDetailModal";
import ReceiveCustomerPaymentForm from "./ReceiveCustomerPaymentForm";

export type CustomerRow = {
  id: string; name: string; company: string; phone: string; email: string; address: string; customerType: string; status: string; notes: string;
  balanceCdf: number; balanceUsd: number; soldCdf: number; soldUsd: number; paidCdf: number; paidUsd: number;
  openingCdf: number; openingUsd: number; openingEffectiveDate: string | null; openingNote: string;
};

function negColor(n: number) { return n < 0 ? "var(--crit)" : n > 0 ? "var(--good)" : "var(--muted)"; }

function RowActions({ row, canEdit, canDelete, canPay, tz }: { row: CustomerRow; canEdit: boolean; canDelete: boolean; canPay: boolean; tz: string }) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showView, setShowView] = useState(false);
  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      <button type="button" className="icon-btn" title="View" aria-label="View" onClick={() => setShowView(true)}><Icon name="eye" size={15} /></button>
      {canPay && (
        <ReceiveCustomerPaymentForm
          customers={[{ id: row.id, name: row.name, balanceCdf: row.balanceCdf, balanceUsd: row.balanceUsd }]}
          tz={tz}
          trigger={<button type="button" className="icon-btn" title="Receive payment" aria-label="Receive payment"><Icon name="coins" size={15} /></button>}
        />
      )}
      {canEdit && (
        <CustomerForm customer={row} trigger={<button className="icon-btn" title="Edit" aria-label="Edit"><Icon name="edit" size={15} /></button>} />
      )}
      {canDelete && <button type="button" className="icon-btn" title="Delete customer" aria-label="Delete customer" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>}
      {confirmDelete && (
        <DeleteOrInactivateModal
          entityLabel="Customer"
          getPreview={() => getCustomerDeletionPreview(row.id)}
          onDeletePermanently={(password) => deleteCustomer(row.id, password)}
          onMarkInactive={(password) => markCustomerInactive(row.id, password)}
          onClose={() => setConfirmDelete(false)}
          onSuccess={(action) => {
            setConfirmDelete(false);
            toast(action === "delete" ? "Customer deleted" : "Customer marked Inactive", row.name);
            router.refresh();
          }}
        />
      )}
      {showView && <CustomerDetailModal customerId={row.id} onClose={() => setShowView(false)} />}
    </div>
  );
}

// Columns per §3 of the Customers feature spec — Customer, Phone, Email, Address, Total Sales,
// Total Payments, Outstanding, Status, Actions. Sales/Payments/Outstanding are each split into
// CDF/USD columns (this app's dual-currency convention — see DeclarersTable/SuppliersTable's own
// identical split), never a single blended figure. Every figure here comes from
// getCustomersWithBalances (lib/customers.ts), the one canonical Customer balance source.
export default function CustomersTable({ rows, canEdit, canDelete, canPay, tz }: { rows: CustomerRow[]; canEdit: boolean; canDelete: boolean; canPay: boolean; tz: string }) {
  if (rows.length === 0) {
    return <EmptyState icon="users" title="No customers yet" description="Add a customer to start recording sales and payments." />;
  }
  return (
    <div className="card table-wrap">
      <table>
        <thead><tr>
          <th>Customer</th><th>Phone</th><th>Email</th><th>Address</th>
          <th className="num">Sales CDF</th><th className="num">Sales USD</th>
          <th className="num">Payments CDF</th><th className="num">Payments USD</th>
          <th className="num">Outstanding CDF</th><th className="num">Outstanding USD</th>
          <th>Status</th><th></th>
        </tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>
                <div className="t-name">{r.name}</div>
                <div className="t-sub">{r.customerType}{r.company ? ` · ${r.company}` : ""}</div>
              </td>
              <td className="t-sub">{r.phone || "—"}</td>
              <td className="t-sub">{r.email || "—"}</td>
              <td className="t-sub">{r.address || "—"}</td>
              <td className="num">{money(r.soldCdf, "CDF")}</td>
              <td className="num">{money(r.soldUsd, "USD")}</td>
              <td className="num">{money(r.paidCdf, "CDF")}</td>
              <td className="num">{money(r.paidUsd, "USD")}</td>
              <td className="num" style={{ fontWeight: 700, color: negColor(r.balanceCdf) }}>{money(r.balanceCdf, "CDF")}</td>
              <td className="num" style={{ fontWeight: 700, color: negColor(r.balanceUsd) }}>{money(r.balanceUsd, "USD")}</td>
              <td><StatusBadge status={r.status} tone={r.status === "Active" ? "approved" : "missing"} /></td>
              <td><RowActions row={r} canEdit={canEdit} canDelete={canDelete} canPay={canPay} tz={tz} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
