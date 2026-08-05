"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { confirmDistributionReceipt } from "@/app/actions";
import { fmt } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type PendingLine = { lineId: string; productName: string; unit: string; quantitySent: number };

// Lets an admin (or any user permitted to act for the given branch) confirm receipt on behalf
// of a branch from the distribution detail page — an alternative entry point to the Daily
// Report wizard's own confirm panel, calling the exact same server action so every downstream
// effect (StockReceipt/StockMovement/Inventory/Reports/Audit) is identical either way.
export default function ConfirmReceiptModal({
  distributionId, branchId, branchName, lines, onClose,
}: {
  distributionId: string; branchId: string; branchName: string; lines: PendingLine[]; onClose: () => void;
}) {
  const router = useRouter();
  const [quantities, setQuantities] = useState<Record<string, string>>(
    Object.fromEntries(lines.map((l) => [l.lineId, String(l.quantitySent)]))
  );
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

  function reject(lineId: string) {
    setQuantities((p) => ({ ...p, [lineId]: "0" }));
  }

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const linesInput = lines.map((l) => {
        const confirmedQuantity = Math.max(0, Math.min(parseNum(quantities[l.lineId] ?? "0"), l.quantitySent));
        return { lineId: l.lineId, confirmedQuantity, reason: reasons[l.lineId]?.trim() || undefined };
      });
      if (linesInput.some((l) => { const sent = lines.find((x) => x.lineId === l.lineId)!.quantitySent; return l.confirmedQuantity !== sent && !l.reason; })) {
        setError("A reason is required for any product where the confirmed quantity differs from what was sent.");
        return;
      }
      const res = await confirmDistributionReceipt(distributionId, branchId, linesInput);
      if (res.ok) {
        toast("Receipt confirmed", `${branchName} — recorded on their behalf`);
        onClose();
        router.refresh();
      } else setError(res.error ?? "Could not confirm receipt.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 520 }}>
        <div className="modal-head"><Icon name="check" size={20} stroke={2} /><h3>Confirm Receipt — {branchName}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <p style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 12 }}>
            Recording this confirmation on behalf of {branchName}. Their inventory, Daily Report figures,
            and Reports will update immediately, exactly as if they confirmed it themselves.
          </p>
          {lines.map((l) => {
            const differs = parseNum(quantities[l.lineId] ?? "0") !== l.quantitySent;
            return (
              <div key={l.lineId} style={{ marginBottom: 10 }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 90px auto", gap: 8, alignItems: "center" }}>
                  <span style={{ fontSize: 13 }}>{l.productName} <span style={{ color: "var(--muted)" }}>· sent {fmt(l.quantitySent)} {l.unit}</span></span>
                  <input
                    className="field num" value={quantities[l.lineId] ?? ""}
                    onChange={(e) => setQuantities((p) => ({ ...p, [l.lineId]: e.target.value }))}
                  />
                  <button type="button" className="btn" style={{ padding: "6px 10px", fontSize: 12 }} onClick={() => reject(l.lineId)}>Reject</button>
                </div>
                {differs && (
                  <input
                    className="field" style={{ marginTop: 4, fontSize: 12.5 }} placeholder="Reason for the difference (required)"
                    value={reasons[l.lineId] ?? ""} onChange={(e) => setReasons((p) => ({ ...p, [l.lineId]: e.target.value }))}
                  />
                )}
              </div>
            );
          })}
          {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <div className="spacer" />
          <button className="btn btn-primary" disabled={busy} onClick={confirm}>{busy ? "Confirming…" : "Confirm Receipt"}</button>
        </div>
      </div>
    </div>
  );
}
