"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { setBranchGoodsOpeningBalance } from "@/app/actions";
import { fmtDateInput } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Branch = { id: string; name: string };
type ExistingRow = { branchId: string; amountCdf: number; amountUsd: number; effectiveDate: Date | null; notes: string };

const today = () => new Date().toISOString().slice(0, 10);
// The opening balance may legitimately be negative (a branch can start already owing more than
// it had paid) — never clamped or abs()'d, same convention as BranchOpeningBalanceForm's own
// parseNum (the Monthly Branch Profit counterpart this deliberately does NOT share a model with).
const parseNum = (s: string) => {
  const str = String(s).trim();
  const negative = str.startsWith("-");
  const digits = str.replace(/[^0-9.]/g, "");
  const n = Number(digits) || 0;
  return negative ? -n : n;
};

export default function BranchGoodsOpeningBalanceForm({ branches, existing, editBranchId }: { branches: Branch[]; existing: ExistingRow[]; editBranchId?: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [amountCdf, setAmountCdf] = useState("");
  const [amountUsd, setAmountUsd] = useState("");
  const [effectiveDate, setEffectiveDate] = useState(today());
  const [notes, setNotes] = useState("");

  const existingByBranch = new Map(existing.map((r) => [r.branchId, r]));

  function loadBranch(id: string) {
    setBranchId(id);
    const row = existingByBranch.get(id);
    setAmountCdf(row?.amountCdf ? String(row.amountCdf) : "");
    setAmountUsd(row?.amountUsd ? String(row.amountUsd) : "");
    setEffectiveDate(row?.effectiveDate ? fmtDateInput(row.effectiveDate) : today());
    setNotes(row?.notes ?? "");
  }

  async function save() {
    setError(null);
    if (!branchId) { setError("Choose a branch."); return; }
    setSaving(true);
    try {
      const res = await setBranchGoodsOpeningBalance({ branchId, amountCdf: parseNum(amountCdf), amountUsd: parseNum(amountUsd), effectiveDate, notes });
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
              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>
                OPENING BALANCE — enter CDF, USD, or both. Negative means this branch started already owing the company; type a plus sign (or just a positive number) if it started with a credit instead.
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
