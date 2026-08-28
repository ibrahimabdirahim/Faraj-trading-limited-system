"use client";
import { useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmt, negColor } from "@/lib/format";
import BranchGoodsDetailModal from "./BranchGoodsDetailModal";
import BranchGoodsOpeningBalanceForm from "./BranchGoodsOpeningBalanceForm";

export type BranchAccountRow = {
  id: string; name: string; manager: string;
  openingCdf: number; openingUsd: number;
  dispatchedCdf: number; dispatchedUsd: number;
  paidCdf: number; paidUsd: number;
  balanceCdf: number; balanceUsd: number;
};

type Branch = { id: string; name: string };
type ExistingOpeningRow = { branchId: string; amountCdf: number; amountUsd: number; effectiveDate: Date | null; notes: string };

export default function BranchAccountsListTable({ rows, branches, openingRows, canEdit }: {
  rows: BranchAccountRow[]; branches: Branch[]; openingRows: ExistingOpeningRow[]; canEdit: boolean;
}) {
  const [viewing, setViewing] = useState<string | null>(null);

  if (rows.length === 0) {
    return <div className="empty" style={{ padding: "36px 20px" }}><Icon name="truck" className="ico" size={40} stroke={1.5} /><div>No branches available.</div></div>;
  }

  return (
    <>
      <div className="card table-wrap">
        <table>
          <thead><tr>
            <th>Branch</th>
            <th>Opening (CDF)</th><th>Opening (USD)</th>
            <th>Dispatched (CDF)</th><th>Dispatched (USD)</th>
            <th>Payments (CDF)</th><th>Payments (USD)</th>
            <th>Outstanding (CDF)</th><th>Outstanding (USD)</th>
            <th></th>
          </tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="t-name">{r.name}</td>
                <td className="num" style={{ color: negColor(r.openingCdf) }}>{fmt(r.openingCdf)}</td>
                <td className="num" style={{ color: negColor(r.openingUsd) }}>{r.openingUsd ? `$${fmt(r.openingUsd)}` : "—"}</td>
                <td className="num">{r.dispatchedCdf ? fmt(r.dispatchedCdf) : "—"}</td>
                <td className="num">{r.dispatchedUsd ? `$${fmt(r.dispatchedUsd)}` : "—"}</td>
                <td className="num">{r.paidCdf ? fmt(r.paidCdf) : "—"}</td>
                <td className="num">{r.paidUsd ? `$${fmt(r.paidUsd)}` : "—"}</td>
                {/* negColor flags NEGATIVE red — balanceCdf/balanceUsd now use the POSITIVE-means-owed
                    convention (see foldBranchGoodsBalance in lib/metrics.ts), so the value passed
                    here is negated to keep flagging "this branch owes money" red, not "in credit". */}
                <td className="num" style={{ fontWeight: 700, color: negColor(-r.balanceCdf) }}>{fmt(r.balanceCdf)}</td>
                <td className="num" style={{ fontWeight: 700, color: negColor(-r.balanceUsd) }}>{r.balanceUsd ? `$${fmt(r.balanceUsd)}` : "—"}</td>
                <td style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                  {canEdit && <BranchGoodsOpeningBalanceForm branches={branches} existing={openingRows} editBranchId={r.id} />}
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
