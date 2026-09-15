"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { getBranchDeletionPreview, deleteBranch, setBranchActive, type BranchDependencyPreview } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const CONFIRM_PHRASE = "DELETE BRANCH";

// Admin-only permanent branch deletion — the button is hidden from anyone without "branches:delete"
// (see the `visible` prop, set by the server-rendered parent from the SAME permission check the
// server action re-verifies independently), but that's convenience, not the security boundary:
// getBranchDeletionPreview/deleteBranch/setBranchActive all re-check admin-tier + "branches:delete"
// themselves, so a direct call bypassing this UI is rejected the same way.
//
// Two distinct outcomes after the preview loads, never a single generic "confirm?" step:
// - The branch has ANY historical/operational record (see app/actions.ts's exhaustive dependency
//   check) -> permanent deletion is refused entirely; the only action offered is deactivating it.
// - The branch is genuinely empty -> the real "type DELETE BRANCH to confirm" flow.
export default function DeleteBranchButton({ branch, visible }: { branch: { id: string; name: string }; visible: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<BranchDependencyPreview | null>(null);
  const [phrase, setPhrase] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!visible) return null;

  function close() {
    setOpen(false); setPreview(null); setPhrase(""); setPassword(""); setError(null);
  }

  async function openModal() {
    setOpen(true); setLoading(true); setError(null);
    try {
      const res = await getBranchDeletionPreview(branch.id);
      if (res.ok) setPreview(res.preview);
      else setError(res.error);
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Could not load branch details. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  async function handleDeactivate() {
    setSubmitting(true); setError(null);
    try {
      const res = await setBranchActive(branch.id, false);
      if (!res.ok) { setError(res.error); return; }
      toast("Branch deactivated", `${branch.name} is now inactive`);
      close();
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Unable to deactivate branch. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete() {
    setSubmitting(true); setError(null);
    try {
      const res = await deleteBranch(branch.id, phrase, password);
      if (!res.ok) { setError(res.error); return; }
      toast("Branch deleted successfully", branch.name);
      close();
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Unable to delete branch. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <button className="icon-btn" title="Delete branch" aria-label="Delete branch" onClick={openModal}>
        <Icon name="trash" size={15} style={{ color: "var(--crit)" }} />
      </button>
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !submitting) close(); }}>
          <div className="modal" style={{ maxWidth: 460 }}>
            <div className="modal-head">
              <Icon name="trash" size={20} stroke={2} style={{ color: "var(--crit)" }} />
              <h3>Delete Branch</h3>
              <button className="close" onClick={close} disabled={submitting}><Icon name="x" size={18} /></button>
            </div>
            <div className="modal-body">
              {loading && <p style={{ fontSize: 13.5, color: "var(--muted)" }}>Checking for related records…</p>}

              {!loading && preview && preview.hasDependents && (
                <>
                  <p style={{ fontSize: 13.5 }}>
                    <b>{preview.branchName}</b> cannot be permanently deleted — it has historical or operational
                    records linked to it. Deleting it would risk losing real business history, so Faraj OS blocks
                    this instead of removing that data silently.
                  </p>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "4px 16px", fontSize: 12.5, color: "var(--text-2)", margin: "10px 0", padding: "10px 12px", background: "var(--surface-2)", borderRadius: 10 }}>
                    {preview.dependents.map((d) => (
                      <div key={d.label} style={{ display: "contents" }}>
                        <div>{d.label}</div><div style={{ textAlign: "right", fontWeight: 600 }}>{d.count}</div>
                      </div>
                    ))}
                  </div>
                  <p style={{ fontSize: 13, color: "var(--muted)" }}>
                    {preview.branchActive
                      ? "You can deactivate this branch instead — it will stop appearing as an active branch, while all of its historical data stays intact."
                      : "This branch is already deactivated."}
                  </p>
                  {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 8 }}>{error}</p>}
                </>
              )}

              {!loading && preview && !preview.hasDependents && (
                <>
                  <p style={{ fontSize: 13.5 }}>
                    You are about to permanently delete <b>{preview.branchName}</b>. This branch has no historical
                    or operational records, so deletion is allowed — but this action is <b>permanent and cannot be
                    undone</b>. Any future report, dispatch, or payment that would have referenced this branch will
                    no longer be possible.
                  </p>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
                    <label className="field-label">Type <code>{CONFIRM_PHRASE}</code> to confirm</label>
                    <input className="field" value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder={CONFIRM_PHRASE} autoFocus />
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
                    <label className="field-label">Your password</label>
                    <input className="field" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Enter your password" />
                  </div>
                  {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
                </>
              )}

              {!loading && !preview && error && <p style={{ color: "var(--crit)", fontSize: 12.5 }}>{error}</p>}
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={close} disabled={submitting}>Cancel</button>
              <div className="spacer" />
              {!loading && preview && preview.hasDependents && preview.branchActive && (
                <button className="btn" style={{ background: "var(--warn)", color: "#fff", borderColor: "var(--warn)" }} onClick={handleDeactivate} disabled={submitting}>
                  {submitting ? "Working…" : "Deactivate Branch"}
                </button>
              )}
              {!loading && preview && !preview.hasDependents && (
                <button className="btn" style={{ background: "var(--crit)", color: "#fff", borderColor: "var(--crit)" }} disabled={submitting || phrase !== CONFIRM_PHRASE || !password} onClick={handleDelete}>
                  {submitting ? "Deleting…" : "Delete Branch"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
