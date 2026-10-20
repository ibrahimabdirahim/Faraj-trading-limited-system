"use client";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import type { EntityDeletionPreview } from "@/app/actions";

type Choice = "delete" | "inactivate";

// The one shared "Delete [Entity]" flow for every party/master record that can have real
// accounting history attached (Supplier, Declarer, Customer, and any future entity of the same
// shape) — replaces the old pattern of a plain ConfirmDeleteModal whose server action just
// returned a dead-end error ("X has purchase/payment history — mark it Inactive instead of
// deleting") with nothing the user could actually do about it from that screen.
//
// New flow (2026-09-14 "standardize all delete actions"):
// 1. Load a dependency preview from the server (the server is the only authority on what's
//    actually safe — this component never guesses).
// 2. No dependents -> a single password field, "Delete Permanently" runs immediately. No choice
//    screen, since there is nothing to choose between.
// 3. Has dependents -> show BOTH options side by side, never silently swap one for the other.
//    "Delete Permanently" is disabled with a one-line reason whenever preview.canHardDelete is
//    false (true for every entity in this app today, since every counted dependent is financial
//    history that must never be cascade-deleted — see each entity's own getXDeletionPreview
//    comment) — "Mark Inactive" is the only enabled, pre-selected choice in that case.
// 4. Exactly one password entry either way; Confirm's label always matches the selected choice;
//    the selected action runs immediately on success — never a second confirmation screen.
export default function DeleteOrInactivateModal({
  entityLabel, getPreview, onDeletePermanently, onMarkInactive, onClose, onSuccess,
}: {
  entityLabel: string;
  getPreview: () => Promise<{ ok: true; preview: EntityDeletionPreview } | { ok: false; error: string }>;
  onDeletePermanently: (password: string) => Promise<{ ok: boolean; error?: string }>;
  onMarkInactive: (password: string) => Promise<{ ok: boolean; error?: string }>;
  onClose: () => void;
  onSuccess: (action: Choice) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<EntityDeletionPreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [choice, setChoice] = useState<Choice>("inactivate");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getPreview().then((res) => {
      if (cancelled) return;
      if (res.ok) {
        setPreview(res.preview);
        setChoice(res.preview.hasDependents && res.preview.canHardDelete ? "delete" : res.preview.hasDependents ? "inactivate" : "delete");
      } else setLoadError(res.error);
    }).catch((err) => {
      if (isNextRedirectError(err)) throw err;
      if (!cancelled) setLoadError("Could not load details. Please try again.");
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function confirm() {
    if (!preview) return;
    setBusy(true); setError(null);
    try {
      const res = choice === "delete" ? await onDeletePermanently(password) : await onMarkInactive(password);
      if (res.ok) onSuccess(choice);
      else setError(res.error ?? "Something went wrong.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const canDeleteHard = !!preview && (!preview.hasDependents || preview.canHardDelete);
  const confirmLabel = choice === "delete" ? "Delete Permanently" : "Mark Inactive";

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="modal" style={{ maxWidth: 460 }}>
        <div className="modal-head">
          <Icon name="trash" size={20} stroke={2} style={{ color: "var(--crit)" }} />
          <h3>Delete {entityLabel}{preview ? `: ${preview.name}` : ""}</h3>
          <button type="button" className="close" onClick={onClose} disabled={busy}><Icon name="x" size={18} /></button>
        </div>
        <div className="modal-body">
          {loading && <p style={{ fontSize: 13.5, color: "var(--muted)" }}>Checking for related records…</p>}
          {!loading && loadError && <p style={{ color: "var(--crit)", fontSize: 12.5 }}>{loadError}</p>}

          {!loading && preview && !preview.hasDependents && (
            <p style={{ fontSize: 13.5 }}>
              You are about to permanently delete <b>{preview.name}</b>. This {entityLabel.toLowerCase()} has no
              history, so deletion is allowed — but this action is <b>permanent and cannot be undone</b>.
            </p>
          )}

          {!loading && preview && preview.hasDependents && (
            <>
              <p style={{ fontSize: 13.5 }}>Choose what you want to do with this record.</p>
              <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "4px 16px", fontSize: 12.5, color: "var(--text-2)", margin: "8px 0 12px", padding: "10px 12px", background: "var(--surface-2)", borderRadius: 10 }}>
                {preview.dependents.map((d) => (
                  <div key={d.label} style={{ display: "contents" }}>
                    <div>{d.label}</div><div style={{ textAlign: "right", fontWeight: 600 }}>{d.count}</div>
                    {d.hint && <div style={{ gridColumn: "1 / -1", fontSize: 11.5, color: "var(--muted)", margin: "-2px 0 4px" }}>{d.hint}</div>}
                  </div>
                ))}
              </div>

              <label
                style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: 10, border: "1px solid var(--border)", borderRadius: 10, marginBottom: 8, cursor: canDeleteHard ? "pointer" : "not-allowed", opacity: canDeleteHard ? 1 : 0.55 }}
              >
                <input type="radio" name="delete-choice" checked={choice === "delete"} disabled={!canDeleteHard} onChange={() => setChoice("delete")} style={{ marginTop: 2 }} />
                <span>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>Delete Permanently</div>
                  <div style={{ fontSize: 12, color: "var(--muted)" }}>
                    {canDeleteHard
                      ? "Removes this record entirely. This cannot be undone."
                      : `Not available while this record has ${preview.dependents.map((d) => d.label.toLowerCase()).join(", ")}${preview.dependents.some((d) => d.hint) ? " — see the notes above for what would make it possible." : " that must be preserved for accounting."}`}
                  </div>
                </span>
              </label>

              <label style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: 10, border: "1px solid var(--border)", borderRadius: 10, cursor: "pointer" }}>
                <input type="radio" name="delete-choice" checked={choice === "inactivate"} onChange={() => setChoice("inactivate")} style={{ marginTop: 2 }} />
                <span>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>Mark Inactive</div>
                  <div style={{ fontSize: 12, color: "var(--muted)" }}>
                    Keeps all history, statements and reports intact. Removes it from active selection lists; can be reactivated later.
                  </div>
                </span>
              </label>
            </>
          )}

          {!loading && preview && (
            <div style={{ marginTop: 14 }}>
              <label className="field-label" htmlFor="delete-or-inactivate-password">Confirm your password to proceed</label>
              <input
                id="delete-or-inactivate-password" name="delete-confirm-password"
                className="field" type="password" autoComplete="new-password" value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && password && !busy) confirm(); }}
                autoFocus
              />
            </div>
          )}
          {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <div className="spacer" />
          {!loading && preview && (
            <button
              type="button" className="btn btn-primary"
              style={{ background: "var(--crit)", borderColor: "var(--crit)" }}
              disabled={busy || !password}
              onClick={confirm}
            >
              {busy ? "Working…" : confirmLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
