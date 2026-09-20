"use client";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import { toast } from "@/lib/toast";
import { getPendingDispatchesForBranchDate, confirmBranchGoodsDispatchReceipt, type StockReceiptDispatchRow } from "@/app/actions";
import { fmt, branchDispatchNumber } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

// Daily Report Step 2 for a user who may NOT record a Goods Dispatch (no "branches:create" — a
// Branch Manager, by ROLE_DEFAULTS): the branch's own acknowledgement that goods Head Office
// already dispatched have arrived. Calls the pre-existing confirmBranchGoodsDispatchReceipt
// ("daily-reports:create" + own-branch check), which only flips receivedAt/receivedById on an
// already-approved dispatch — it never creates a dispatch, a stock movement, a stock receipt or a
// payment (see confirmDispatchesReceived, lib/distribution.ts). Applied immediately on click so it
// survives an abandoned wizard and Admin sees it at once on the original dispatch.
export default function DispatchReceiptConfirm({ branchId, date, onChange }: {
  branchId: string; date: string; onChange?: (rows: StockReceiptDispatchRow[]) => void;
}) {
  const wantKey = `${branchId}|${date}`;
  const [state, setState] = useState<{ key: string; rows: StockReceiptDispatchRow[] } | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  useEffect(() => {
    if (!branchId) return;
    let cancelled = false;
    const key = `${branchId}|${date}`;
    getPendingDispatchesForBranchDate(branchId, date)
      .then((rows) => { if (!cancelled) { setState({ key, rows }); onChange?.(rows); } })
      .catch((err) => {
        if (cancelled || isNextRedirectError(err)) return;
        if (isStaleActionError(err)) { reloadForStaleAction(); return; }
        setState({ key, rows: [] }); onChange?.([]);
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchId, date]);

  async function confirm(id: string) {
    if (confirmingId) return;
    setConfirmingId(id);
    try {
      const res = await confirmBranchGoodsDispatchReceipt([id]);
      if (res.ok) {
        const rows = await getPendingDispatchesForBranchDate(branchId, date);
        setState({ key: wantKey, rows }); onChange?.(rows);
      } else toast("Could not confirm", res.error || "Please try again", "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) { reloadForStaleAction(); return; }
      toast("Could not confirm", "Something went wrong. Please try again.", "err");
    } finally {
      setConfirmingId(null);
    }
  }

  const rows = state?.key === wantKey ? state.rows : null;
  return (
    <>
      <label className="field-label">Goods dispatched to this branch</label>
      <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 12 }}>Dispatches are recorded by Head Office — confirm what actually arrived.</div>
      {!rows ? (
        <div className="notice"><Icon name="info" className="ico" size={18} /><div>Loading dispatches…</div></div>
      ) : rows.length === 0 ? (
        <div className="notice"><Icon name="info" className="ico" size={18} /><div>No goods were dispatched to this branch for this date. There is nothing to confirm.</div></div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {[...rows.filter((d) => !d.receivedAt), ...rows.filter((d) => d.receivedAt)].map((d) => (
            <div key={d.id} className="card" style={{ padding: 14 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8, flexWrap: "wrap", gap: 8 }}>
                <div>
                  <div style={{ fontWeight: 650, fontFamily: "var(--mono)" }}>{branchDispatchNumber(d.seq)}</div>
                  <div style={{ fontSize: 12, color: "var(--muted)" }}>{d.date}{d.warehouseName ? ` · From ${d.warehouseName}` : ""}</div>
                </div>
                {d.receivedAt
                  ? <StatusBadge status="approved" tone="approved" label={`✓ Received${d.receivedByName ? ` by ${d.receivedByName}` : ""}`} />
                  : <StatusBadge status="pending" tone="pending" label="Pending" />}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: d.receivedAt ? 0 : 10 }}>
                {d.lines.map((l) => (
                  <div key={l.id} className="review-line"><span className="rl">{l.productName}</span><span className="rv num">{fmt(l.quantity)}{d.receivedAt ? " · ✓ Received" : ""}</span></div>
                ))}
              </div>
              {!d.receivedAt && (
                <button className="btn btn-primary" style={{ width: "100%" }} disabled={confirmingId !== null} onClick={() => confirm(d.id)}>
                  {confirmingId === d.id ? "Confirming…" : "Confirm Received"}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
