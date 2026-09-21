"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { setBranchGoodsOpeningBalance } from "@/app/actions";
import { todayInZone } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Branch = { id: string; name: string };
type ExistingRow = { branchId: string; amountCdf: number; amountUsd: number; effectiveDate: string | null; notes: string };

// Plain non-negative magnitude — the sign is applied separately from the explicit "owes"/"credit"
// direction toggle below (2026-09-14 fix), never typed by hand. Previously this parsed a literal
// leading "-" out of the text field itself with no direction control at all, which silently
// stored a branch's real debt as a POSITIVE number the instant someone typed the plain amount
// (the natural way anyone thinks of "how much they owe") without remembering to prepend a minus
// sign — foldBranchGoodsBalance's own canonical formula (opening − dispatched + paid, negative =
// branch owes us) was never wrong, but a wrongly-signed stored opening balance flows through it
// exactly as entered and produces a Statement that looks backwards even though the math is right.
// See this component's own module comment for the full incident this fixes.
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

export default function BranchGoodsOpeningBalanceForm({ branches, existing, editBranchId, tz }: { branches: Branch[]; existing: ExistingRow[]; editBranchId?: string; tz: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [amountCdf, setAmountCdf] = useState("");
  const [amountUsd, setAmountUsd] = useState("");
  // One shared direction for both currencies — matches how a branch's opening position is
  // actually entered in practice (one starting fact: "this branch already owed us" or "we
  // already owed this branch"), and is what the previous plain-signed-text-field UI was
  // implicitly assuming too. "owes" is the far more common real case (goods dispatched on
  // credit before this branch was ever entered into Faraj OS) and is the safer default.
  const [direction, setDirection] = useState<"owes" | "credit">("owes");
  const [effectiveDate, setEffectiveDate] = useState(todayInZone(tz));
  const [notes, setNotes] = useState("");

  const existingByBranch = new Map(existing.map((r) => [r.branchId, r]));

  function loadBranch(id: string) {
    setBranchId(id);
    const row = existingByBranch.get(id);
    setAmountCdf(row?.amountCdf ? String(Math.abs(row.amountCdf)) : "");
    setAmountUsd(row?.amountUsd ? String(Math.abs(row.amountUsd)) : "");
    // Infer the existing stored sign so editing an already-correct entry round-trips unchanged;
    // whichever currency is actually set decides it (both are always entered under one direction).
    // No existing row (brand-new entry) defaults to "owes" — see the state's own comment.
    const signedSample = row ? (row.amountCdf || row.amountUsd) : null;
    // `existing` rows arrive in the ACCOUNT convention (positive = the branch owes Faraj).
    setDirection(signedSample !== null && signedSample < 0 ? "credit" : "owes");
    setEffectiveDate(row?.effectiveDate ?? todayInZone(tz));
    setNotes(row?.notes ?? "");
  }

  async function save() {
    setError(null);
    if (!branchId) { setError("Choose a branch."); return; }
    setSaving(true);
    try {
      // Account convention: owes = POSITIVE. The server action translates to the stored format.
      const sign = direction === "owes" ? 1 : -1;
      const res = await setBranchGoodsOpeningBalance({ branchId, amountCdf: sign * parseNum(amountCdf), amountUsd: sign * parseNum(amountUsd), effectiveDate, notes });
      if (res.ok) {
        setOpen(false);
        toast("Opening balance saved", branches.find((b) => b.id === branchId)?.name ?? "");
        router.refresh();
      } else setError(res.error ?? "Could not save the opening balance.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {editBranchId ? (
        <button className="icon-btn" title="Edit opening balance" aria-label="Edit opening balance" onClick={() => { setError(null); loadBranch(editBranchId); setOpen(true); }}><Icon name="edit" size={15} /></button>
      ) : (
        <button className="btn" onClick={() => { setError(null); loadBranch(branches[0]?.id ?? ""); setOpen(true); }}><Icon name="coins" className="ico" size={15} />Opening Balance</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 460 }}>
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{editBranchId ? "Edit Opening Balance" : "Branch Opening Balance"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="notice" style={{ margin: "0 0 16px" }}>
                <Icon name="info" className="ico" size={18} />
                <div>What this branch already owed for goods before it was ever entered into Faraj OS. Feeds this branch&apos;s Outstanding Balance here; unrelated to Branch Performance&apos;s own Opening Balance.</div>
              </div>
              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Branch</label>
                <select className="field" value={branchId} onChange={(e) => loadBranch(e.target.value)}>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </div>
              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 8, letterSpacing: ".04em" }}>
                OPENING BALANCE — enter the amount(s) this branch already owed (or was owed), then choose the direction below. Enter CDF, USD, or both.
              </div>
              {/* Explicit direction toggle (2026-09-14 fix) — replaces relying on someone typing a
                  literal "-" into a plain amount field to mean "this branch owes us", which is
                  backwards from how anyone naturally types a debt amount and was the root cause of
                  a real branch's Opening Balance being stored with the wrong sign (see this
                  component's own parseNum comment). Both currencies always share one direction —
                  a branch's opening position is one starting fact, not two independent ones. */}
              <div style={{ display: "flex", gap: 16, marginBottom: 12 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
                  <input type="radio" name="branch-opening-direction" checked={direction === "owes"} onChange={() => setDirection("owes")} />
                  Branch owes us
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
                  <input type="radio" name="branch-opening-direction" checked={direction === "credit"} onChange={() => setDirection("credit")} />
                  We owe branch
                </label>
              </div>
              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Opening Balance (CDF)</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => setAmountCdf(e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Opening Balance (USD)</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} placeholder="0" /></div></div>
              </div>
              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Effective date</label>
                <input type="date" className="field num" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} />
                <p className="t-sub" style={{ marginTop: 4 }}>Dispatches/payments on or after this date are added on top; anything before it is assumed already included in this figure.</p>
              </div>
              <label className="field-label">Notes (optional)</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save opening balance"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
