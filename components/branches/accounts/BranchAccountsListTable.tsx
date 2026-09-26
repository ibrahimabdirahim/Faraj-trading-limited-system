"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmt, negColor } from "@/lib/format";
import BranchGoodsDetailModal from "./BranchGoodsDetailModal";
import BranchGoodsOpeningBalanceForm from "./BranchGoodsOpeningBalanceForm";

export type BranchAccountRow = {
  id: string; name: string; manager: string;
  openingCdf: number; openingUsd: number;
  dispatchedCdf: number; dispatchedUsd: number;
  givenCdf: number; givenUsd: number; // "Give Cash" — increases outstanding, like dispatched
  expensedCdf: number; expensedUsd: number; // approved branch expenses (2026-09-27) — increase outstanding, like Give Cash
  paidCdf: number; paidUsd: number;
  balanceCdf: number; balanceUsd: number;
};

type Branch = { id: string; name: string };
type ExistingOpeningRow = { branchId: string; amountCdf: number; amountUsd: number; effectiveDate: string | null; notes: string };

// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  name: (r: BranchAccountRow) => r.name, openingCdf: (r: BranchAccountRow) => r.openingCdf, openingUsd: (r: BranchAccountRow) => r.openingUsd,
  dispatchedCdf: (r: BranchAccountRow) => r.dispatchedCdf, dispatchedUsd: (r: BranchAccountRow) => r.dispatchedUsd,
  givenCdf: (r: BranchAccountRow) => r.givenCdf, givenUsd: (r: BranchAccountRow) => r.givenUsd,
  expensedCdf: (r: BranchAccountRow) => r.expensedCdf, expensedUsd: (r: BranchAccountRow) => r.expensedUsd,
  paidCdf: (r: BranchAccountRow) => r.paidCdf, paidUsd: (r: BranchAccountRow) => r.paidUsd,
  balanceCdf: (r: BranchAccountRow) => r.balanceCdf, balanceUsd: (r: BranchAccountRow) => r.balanceUsd,
};

export default function BranchAccountsListTable({ rows, branches, openingRows, canEdit, tz }: {
  rows: BranchAccountRow[]; branches: Branch[]; openingRows: ExistingOpeningRow[]; canEdit: boolean; tz: string;
}) {
  const [viewing, setViewing] = useState<string | null>(null);

  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  if (rows.length === 0) {
    return <div className="empty" style={{ padding: "36px 20px" }}><Icon name="truck" className="ico" size={40} stroke={1.5} /><div>No branches available.</div></div>;
  }

  return (
    <>
      <div className="card table-wrap">
        <table>
          <thead><tr>
            {h("Branch", "name")}
            {h("Opening (CDF)", "openingCdf")}{h("Opening (USD)", "openingUsd")}
            {h("Dispatched (CDF)", "dispatchedCdf")}{h("Dispatched (USD)", "dispatchedUsd")}
            {h("Cash Given (CDF)", "givenCdf")}{h("Cash Given (USD)", "givenUsd")}
            {h("Expenses (CDF)", "expensedCdf")}{h("Expenses (USD)", "expensedUsd")}
            {h("Payments (CDF)", "paidCdf")}{h("Payments (USD)", "paidUsd")}
            {h("Outstanding (CDF)", "balanceCdf")}{h("Outstanding (USD)", "balanceUsd")}
            <th></th>
          </tr></thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r.id}>
                <td className="t-name">{r.name}</td>
                <td className="num" style={{ color: negColor(r.openingCdf) }}>{fmt(r.openingCdf)}</td>
                <td className="num" style={{ color: negColor(r.openingUsd) }}>{r.openingUsd ? `$${fmt(r.openingUsd)}` : "—"}</td>
                <td className="num">{r.dispatchedCdf ? fmt(r.dispatchedCdf) : "—"}</td>
                <td className="num">{r.dispatchedUsd ? `$${fmt(r.dispatchedUsd)}` : "—"}</td>
                <td className="num">{r.givenCdf ? fmt(r.givenCdf) : "—"}</td>
                <td className="num">{r.givenUsd ? `$${fmt(r.givenUsd)}` : "—"}</td>
                <td className="num">{r.expensedCdf ? fmt(r.expensedCdf) : "—"}</td>
                <td className="num">{r.expensedUsd ? `$${fmt(r.expensedUsd)}` : "—"}</td>
                <td className="num">{r.paidCdf ? fmt(r.paidCdf) : "—"}</td>
                <td className="num">{r.paidUsd ? `$${fmt(r.paidUsd)}` : "—"}</td>
                <td className="num" style={{ fontWeight: 700, color: negColor(r.balanceCdf) }}>{fmt(r.balanceCdf)}</td>
                <td className="num" style={{ fontWeight: 700, color: negColor(r.balanceUsd) }}>{r.balanceUsd ? `$${fmt(r.balanceUsd)}` : "—"}</td>
                <td style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                  {canEdit && <BranchGoodsOpeningBalanceForm branches={branches} existing={openingRows} editBranchId={r.id} tz={tz} />}
                  <button className="icon-btn" title="View details" aria-label="View details" onClick={() => setViewing(r.id)}><Icon name="eye" size={15} /></button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {viewing && <BranchGoodsDetailModal branchId={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}
