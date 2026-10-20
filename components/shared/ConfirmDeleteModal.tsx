"use client";
import { useState } from "react";
import Icon from "@/components/shared/Icon";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

// Shared by every hard-delete flow in the app (Users, Suppliers, Goods Received, Purchases,
// Supplier Payments, permanently emptying Daily Reports Trash) — requires the acting user's
// own password before the destructive server action runs, on top of whatever confirmation
// dialog text is shown here.
export default function ConfirmDeleteModal({
  title, description, confirmLabel = "Delete",
  onConfirm, onClose, onSuccess,
}: {
  title: string;
  description: string;
  confirmLabel?: string;
  // `hint` (optional, 2026-10-19): the supported way forward when the delete is refused — shown under
  // the refusal, never merged into it (e.g. which Declarer Dispatch to reverse before a purchase).
  onConfirm: (password: string) => Promise<{ ok: boolean; error?: string; hint?: string }>;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null); setHint(null);
    try {
      const res = await onConfirm(password);
      if (res.ok) onSuccess();
      else { setError(res.error ?? "Something went wrong."); setHint(res.hint ?? null); }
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
      <div className="modal" style={{ maxWidth: 420 }}>
        <div className="modal-head"><Icon name="trash" size={20} stroke={2} /><h3>{title}</h3>
          <button type="button" className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <p style={{ fontSize: 13 }}>{description}</p>
          <div style={{ marginTop: 12 }}>
            <label className="field-label" htmlFor="confirm-delete-password">Confirm your password to proceed</label>
            <input
              id="confirm-delete-password" name="delete-confirm-password"
              className="field" type="password" autoComplete="new-password" value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && password && !busy) confirm(); }}
              autoFocus
            />
          </div>
          {/* The full server message, always — several lines when more than one product is affected
              (lib/stockGuardMessages.ts), never clipped or ellipsised. */}
          {error && <p role="alert" style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10, whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{error}</p>}
          {error && hint && <p style={{ color: "var(--text-2)", fontSize: 12.5, marginTop: 6, whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{hint}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <div className="spacer" />
          <button type="button" className="btn btn-primary" style={{ background: "var(--crit)", borderColor: "var(--crit)" }} disabled={busy || !password} onClick={confirm}>
            {busy ? "Deleting…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
