"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { deleteCurrencyConversion } from "@/app/actions";
import { money } from "@/lib/format";

export default function DeleteConversionButton({ id, amount, currency }: { id: string; amount: number; currency: "CDF" | "USD" }) {
  const router = useRouter();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function doDelete() {
    setBusy(true);
    setError(null);
    const res = await deleteCurrencyConversion(id, reason);
    setBusy(false);
    if (res.ok) {
      setConfirmOpen(false);
      toast("Conversion deleted", `${money(amount, currency)} removed from Available Cash`);
      router.refresh();
    } else setError(res.error ?? "Could not delete this conversion.");
  }

  return (
    <>
      <button className="icon-btn" title="Delete conversion" aria-label="Delete conversion" onClick={() => { setError(null); setReason(""); setConfirmOpen(true); }}><Icon name="trash" size={15} /></button>
      {confirmOpen && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setConfirmOpen(false); }}>
          <div className="modal" style={{ maxWidth: 420 }}>
            <div className="modal-head"><Icon name="trash" size={20} stroke={2} /><h3>Delete this conversion?</h3>
              <button className="close" onClick={() => setConfirmOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <p style={{ fontSize: 13 }}>Are you sure you want to delete this conversion record? This action cannot be undone.</p>
              <div className="notice" style={{ background: "var(--warn-soft)", borderColor: "color-mix(in srgb,var(--warn) 30%,transparent)" }}>
                <Icon name="alert" className="ico" size={18} />
                <div>{money(amount, currency)} will be removed from Available Cash. The source currency side of this conversion was never touched, so there is nothing to restore there.</div>
              </div>
              <label className="field-label">Reason (optional)</label>
              <textarea className="field" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. entered by mistake, duplicate of another record…" />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setConfirmOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" style={{ background: "var(--crit)", borderColor: "var(--crit)" }} disabled={busy} onClick={doDelete}>{busy ? "Deleting…" : "Delete"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
