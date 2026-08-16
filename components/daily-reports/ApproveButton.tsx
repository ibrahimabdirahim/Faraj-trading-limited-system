"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { approveReport } from "@/app/actions";
import { toast } from "@/lib/toast";
import Icon from "@/components/shared/Icon";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

export default function ApproveButton({ id, name, receipts }: { id: string; name: string; receipts: { id: string; productName: string; unit: string; quantity: number; supplier: string }[] }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  async function doApprove() {
    setBusy(true);
    try {
      await approveReport(id);
      setConfirm(false); toast("Report approved", `${name} locked`); router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not approve", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button className="mini-btn" onClick={() => setConfirm(true)}>Approve</button>
      {confirm && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setConfirm(false); }}>
          <div className="modal" style={{ maxWidth: 420 }}>
            <div className="modal-head"><Icon name="checkCircle" size={20} stroke={2} /><h3>Approve this report?</h3>
              <button className="close" onClick={() => setConfirm(false)}><Icon name="x" size={18} /></button></div>
            <div className="branch-badge">📍 Branch: <b>{name}</b></div>
            <div className="modal-body">
              <p style={{ fontSize: 13 }}>Double-check the branch above before approving — this locks the report and it can no longer be edited without unlocking it first.</p>
              {receipts.length > 0 && (
                <div style={{ marginTop: 14 }}>
                  <label className="field-label">Products received</label>
                  {receipts.map((rc) => (
                    <div key={rc.id} className="review-line">
                      <span className="rl">{rc.productName}{rc.supplier ? ` — ${rc.supplier}` : ""}</span>
                      <span className="rv num">{rc.quantity} {rc.unit}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setConfirm(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={busy} onClick={doApprove}>{busy ? "Approving…" : "Approve report"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
