"use client";
import { useState } from "react";
import { fmtDate, fmtTime } from "@/lib/format";
import ConfirmReceiptModal from "./ConfirmReceiptModal";

type BranchRow = { branchId: string; branchName: string; allConfirmed: boolean; confirmedByName: string | null; confirmedAt: Date | null };
type Line = { id: string; branchId: string; productName: string; unit: string; quantitySent: number; quantityConfirmed: number | null };

export default function BranchConfirmationsTable({
  distributionId, branchBreakdown, lines, canConfirmBranchIds,
}: {
  distributionId: string; branchBreakdown: BranchRow[]; lines: Line[]; canConfirmBranchIds: string[];
}) {
  const [confirmingBranch, setConfirmingBranch] = useState<{ id: string; name: string } | null>(null);
  const canConfirmSet = new Set(canConfirmBranchIds);

  return (
    <>
      <div className="card table-wrap" style={{ marginBottom: 16 }}>
        <table>
          <thead><tr><th>Branch</th><th>Status</th><th>Confirmed By</th><th>Confirmed</th><th></th></tr></thead>
          <tbody>
            {branchBreakdown.map((b) => (
              <tr key={b.branchId}>
                <td className="t-name">{b.branchName}</td>
                <td>
                  <span className={`status ${b.allConfirmed ? "approved" : "pending"}`}><i />{b.allConfirmed ? "Received" : "Pending"}</span>
                </td>
                <td className="t-sub">{b.confirmedByName ?? "—"}</td>
                <td className="t-sub">{b.confirmedAt ? `${fmtDate(b.confirmedAt)} ${fmtTime(b.confirmedAt)}` : "—"}</td>
                <td>
                  {!b.allConfirmed && canConfirmSet.has(b.branchId) && (
                    <button className="btn" style={{ padding: "6px 12px", fontSize: 12.5 }} onClick={() => setConfirmingBranch({ id: b.branchId, name: b.branchName })}>
                      Confirm Receipt
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {confirmingBranch && (
        <ConfirmReceiptModal
          distributionId={distributionId}
          branchId={confirmingBranch.id}
          branchName={confirmingBranch.name}
          lines={lines
            .filter((l) => l.branchId === confirmingBranch.id && l.quantityConfirmed === null)
            .map((l) => ({ lineId: l.id, productName: l.productName, unit: l.unit, quantitySent: l.quantitySent }))}
          onClose={() => setConfirmingBranch(null)}
        />
      )}
    </>
  );
}
