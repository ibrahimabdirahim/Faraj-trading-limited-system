"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { setBranchOpeningBalance } from "@/app/actions";
import { todayInZone } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import FormWorkspace from "@/components/shared/FormWorkspace";

type Branch = { id: string; name: string };
type ExistingRow = { branchId: string; amountCdf: number; amountUsd: number; effectiveDate: string | null; notes: string };

// Unlike every other money input in the app, the opening balance may legitimately be negative
// (a branch can start with an outstanding liability instead of cash on hand) — mirrors
// OpeningBalanceForm's own parseNum for the company-wide figure.
const parseNum = (s: string) => {
  const str = String(s).trim();
  const negative = str.startsWith("-");
  const digits = str.replace(/[^0-9.]/g, "");
  const n = Number(digits) || 0;
  return negative ? -n : n;
};

// Per-branch counterpart to OpeningBalanceForm — one modal, own branch picker (unlike the
// company-wide figure, there's no single "the" branch), pre-filling from whichever branch's
// existing record (if any) is selected. Upsert on the server (setBranchOpeningBalance), so this
// never needs to know in advance whether the selected branch already has one.
export default function BranchOpeningBalanceForm({ branches, existing, tz }: { branches: Branch[]; existing: ExistingRow[]; tz: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [amountCdf, setAmountCdf] = useState("");
  const [amountUsd, setAmountUsd] = useState("");
  const [effectiveDate, setEffectiveDate] = useState(todayInZone(tz));
  const [notes, setNotes] = useState("");

  const existingByBranch = new Map(existing.map((r) => [r.branchId, r]));

  // Called on open and whenever the branch picker changes — not a useEffect, so selecting a
  // different branch mid-session updates the form in the same render pass as the selection.
  function loadBranch(id: string) {
    setBranchId(id);
    const row = existingByBranch.get(id);
    setAmountCdf(row?.amountCdf ? String(row.amountCdf) : "");
    setAmountUsd(row?.amountUsd ? String(row.amountUsd) : "");
    setEffectiveDate(row?.effectiveDate ?? todayInZone(tz));
    setNotes(row?.notes ?? "");
  }

  async function save() {
    setError(null);
    if (!branchId) { setError("Choose a branch."); return; }
    setSaving(true);
    try {
      const res = await setBranchOpeningBalance({ branchId, amountCdf: parseNum(amountCdf), amountUsd: parseNum(amountUsd), effectiveDate, notes });
      if (res.ok) {
        setOpen(false);
        toast("Opening balance saved", `${branches.find((b) => b.id === branchId)?.name ?? ""} — Branch Performance has been recalculated`);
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
      <button className="btn" onClick={() => { setError(null); loadBranch(branches[0]?.id ?? ""); setOpen(true); }}><Icon name="coins" className="ico" size={15} />Branch Opening Balances</button>
      {open && (
        <FormWorkspace icon="coins" title="Branch Opening Balance" subtitle="A branch's own starting cash position before it was entered into Faraj OS" onClose={() => setOpen(false)} bodyClassName="txf"
          footer={<><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save opening balance"}</button></>}>
          <div className="notice txf-info" style={{ marginBottom: 20 }}>
            <Icon name="info" className="ico" size={18} />
            <div>A branch&apos;s own starting cash position — for activity it had before it was ever entered into Faraj OS. Feeds every month&apos;s Opening Balance on the Branch Performance page; it never counts as that branch&apos;s Cash Collected.</div>
          </div>
          <section className="txf-section">
            <div className="txf-section-head"><h4>Branch</h4></div>
            <div className="field-row txf-grid">
              <div className="fg"><label className="field-label">Branch</label>
                <select className="field" value={branchId} onChange={(e) => loadBranch(e.target.value)}>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </div>
            </div>
          </section>
          <section className="txf-section">
            <div className="txf-section-head"><h4>Opening Balance</h4></div>
            <div className="txf-help">Enter CDF, USD, or both. Type a minus sign if this branch started with an outstanding liability instead of cash on hand.</div>
            <div className="field-row txf-grid">
              <div className="fg"><label className="field-label">Opening Balance (CDF)</label>
                <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => setAmountCdf(e.target.value)} placeholder="0" /></div></div>
              <div className="fg"><label className="field-label">Opening Balance (USD)</label>
                <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} placeholder="0" /></div></div>
              <div className="fg"><label className="field-label">Effective date</label>
                <input type="date" className="field num" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} /></div>
            </div>
            <div className="txf-help" style={{ margin: "10px 0 0" }}>Daily Reports on or after this date are added on top; reports before it are assumed already included in this figure.</div>
          </section>
          <section className="txf-section">
            <div className="txf-section-head"><h4>Notes</h4></div>
            <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
          </section>
          {error && <p className="txf-error">{error}</p>}
        </FormWorkspace>
      )}
    </>
  );
}
