"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import EmptyState from "@/components/shared/EmptyState";
import StatusBadge from "@/components/shared/StatusBadge";
import DeleteOrInactivateModal from "@/components/shared/DeleteOrInactivateModal";
import { money, fmt } from "@/lib/format";
import { deleteDeclarer, getDeclarerDeletionPreview, markDeclarerInactive } from "@/app/actions";
import DeclarerForm from "./DeclarerForm";
import DeclarerDetailModal from "./DeclarerDetailModal";
import PayDeclarerForm from "./PayDeclarerForm";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";

export type DeclarerRow = {
  id: string; name: string; company: string; contactPerson: string; phone: string; status: string; notes: string;
  balanceCdf: number; balanceUsd: number; openingCdf: number; openingUsd: number; openingEffectiveDate: string | null; openingNote: string;
  purchaseCount: number; stockQuantity: number;
};

function negColor(n: number) { return n < 0 ? "var(--crit)" : n > 0 ? "var(--good)" : "var(--muted)"; }

function RowActions({ row, canEdit, canDelete, canPay, products, canCreateProduct, tz }: {
  row: DeclarerRow; canEdit: boolean; canDelete: boolean; canPay: boolean; products: ProductOption[]; canCreateProduct: boolean; tz: string;
}) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showView, setShowView] = useState(false);
  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      <button type="button" className="icon-btn" title="View" aria-label="View" onClick={() => setShowView(true)}><Icon name="eye" size={15} /></button>
      {canPay && (
        <PayDeclarerForm
          declarers={[{ id: row.id, name: row.name, balanceCdf: row.balanceCdf, balanceUsd: row.balanceUsd }]}
          branches={[]}
          tz={tz}
          trigger={<button type="button" className="icon-btn" title="Pay declarer" aria-label="Pay declarer"><Icon name="coins" size={15} /></button>}
        />
      )}
      {canEdit && (
        <DeclarerForm declarer={row} products={products} canCreateProduct={canCreateProduct} trigger={<button className="icon-btn" title="Edit" aria-label="Edit"><Icon name="edit" size={15} /></button>} />
      )}
      {canDelete && <button type="button" className="icon-btn" title="Delete declarer" aria-label="Delete declarer" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>}
      {confirmDelete && (
        <DeleteOrInactivateModal
          entityLabel="Declarer"
          getPreview={() => getDeclarerDeletionPreview(row.id)}
          onDeletePermanently={(password) => deleteDeclarer(row.id, password)}
          onMarkInactive={(password) => markDeclarerInactive(row.id, password)}
          onClose={() => setConfirmDelete(false)}
          onSuccess={(action) => {
            setConfirmDelete(false);
            toast(action === "delete" ? "Declarer deleted" : "Declarer marked Inactive", row.name);
            router.refresh();
          }}
        />
      )}
      {showView && <DeclarerDetailModal declarerId={row.id} onClose={() => setShowView(false)} />}
    </div>
  );
}

// Columns per §13 of the 2026-09-12 Declarer accounting/reports spec — Declarer, Opening USD/CDF,
// Current (Outstanding) USD/CDF, Stock, Status, Actions. Never mixes in a Supplier balance — every
// figure here comes from getDeclarersWithBalances (lib/declarers.ts), the one canonical Declarer
// balance/stock source, same as every other Declarer surface in this app.
// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  name: (r: DeclarerRow) => r.name, contact: (r: DeclarerRow) => r.contactPerson,
  openingCdf: (r: DeclarerRow) => r.openingCdf, openingUsd: (r: DeclarerRow) => r.openingUsd,
  balanceCdf: (r: DeclarerRow) => r.balanceCdf, balanceUsd: (r: DeclarerRow) => r.balanceUsd,
  stock: (r: DeclarerRow) => r.stockQuantity, status: (r: DeclarerRow) => r.status,
};

export default function DeclarersTable({ rows, canEdit, canDelete, canPay, products, canCreateProduct, tz }: {
  rows: DeclarerRow[]; canEdit: boolean; canDelete: boolean; canPay: boolean; products: ProductOption[]; canCreateProduct: boolean; tz: string;
}) {
  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  if (rows.length === 0) {
    return <EmptyState icon="file" title="No declarers yet" description="Add a customs/import declaration agent to route purchases through Declarer Stock." />;
  }
  return (
    <div className="card table-wrap">
      <table>
        <thead><tr>
          {h("Declarer", "name")}{h("Contact", "contact")}
          {h("Opening CDF", "openingCdf", "num")}{h("Opening USD", "openingUsd", "num")}
          {h("Current CDF", "balanceCdf", "num")}{h("Current USD", "balanceUsd", "num")}
          {h("Stock", "stock", "num")}{h("Status", "status")}<th></th>
        </tr></thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.id}>
              <td>
                <div className="t-name">{r.name}</div>
                {r.company && <div className="t-sub">{r.company}</div>}
              </td>
              <td className="t-sub">{r.contactPerson}{r.phone ? ` · ${r.phone}` : ""}</td>
              <td className="num" style={{ color: negColor(r.openingCdf) }}>{r.openingCdf ? money(r.openingCdf, "CDF") : "—"}</td>
              <td className="num" style={{ color: negColor(r.openingUsd) }}>{r.openingUsd ? money(r.openingUsd, "USD") : "—"}</td>
              <td className="num" style={{ fontWeight: 700, color: negColor(r.balanceCdf) }}>{money(r.balanceCdf, "CDF")}</td>
              <td className="num" style={{ fontWeight: 700, color: negColor(r.balanceUsd) }}>{money(r.balanceUsd, "USD")}</td>
              <td className="num">{fmt(r.stockQuantity)}</td>
              <td><StatusBadge status={r.status} tone={r.status === "Active" ? "approved" : "missing"} /></td>
              <td><RowActions row={r} canEdit={canEdit} canDelete={canDelete} canPay={canPay} products={products} canCreateProduct={canCreateProduct} tz={tz} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
