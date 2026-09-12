"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createDeclarer, updateDeclarer } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const EMPTY = { name: "", company: "", contactPerson: "", phone: "", status: "Active", notes: "", openingBalanceCdf: "", openingBalanceUsd: "", openingBalanceEffectiveDate: "", openingBalanceNote: "" };
type Declarer = {
  id: string; name: string; company: string; contactPerson: string; phone: string; status: string; notes: string;
  openingCdf?: number; openingUsd?: number; openingEffectiveDate?: string | null; openingNote?: string;
};

// A declarer's balance carried forward as of a date can legitimately be negative (Faraj owes the
// declarer — see AddSupplierForm's own parseNum for the identical reasoning on the Supplier side).
function parseNum(s: string): number {
  const str = String(s).trim();
  const negative = str.startsWith("-");
  const digits = str.replace(/[^0-9.]/g, "");
  const n = Number(digits) || 0;
  return negative ? -n : n;
}

// Create/edit for a Declarer (customs/import declaration agent) — mirrors AddSupplierForm's own
// opening-balance section (§12 of the 2026-09-12 spec), now covering both create AND edit in one
// form (Supplier splits this across two components; Declarer's own create/edit form was already
// unified, so the opening-balance fields join it here rather than forking a second form).
export default function DeclarerForm({ declarer, trigger }: { declarer?: Declarer; trigger?: React.ReactNode }) {
  const router = useRouter();
  const editing = !!declarer;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState(declarer ? {
    name: declarer.name, company: declarer.company, contactPerson: declarer.contactPerson, phone: declarer.phone, status: declarer.status, notes: declarer.notes,
    openingBalanceCdf: declarer.openingCdf ? String(declarer.openingCdf) : "", openingBalanceUsd: declarer.openingUsd ? String(declarer.openingUsd) : "",
    openingBalanceEffectiveDate: declarer.openingEffectiveDate ?? "", openingBalanceNote: declarer.openingNote ?? "",
  } : EMPTY);
  const set = (k: keyof typeof EMPTY, v: string) => setF((p) => ({ ...p, [k]: v }));

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const input = {
        name: f.name, company: f.company, contactPerson: f.contactPerson, phone: f.phone, status: f.status, notes: f.notes,
        openingBalanceCdf: parseNum(f.openingBalanceCdf), openingBalanceUsd: parseNum(f.openingBalanceUsd),
        openingBalanceEffectiveDate: f.openingBalanceEffectiveDate, openingBalanceNote: f.openingBalanceNote,
      };
      const res = editing ? await updateDeclarer({ id: declarer.id, ...input }) : await createDeclarer(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) setF(EMPTY);
        toast(editing ? "Declarer updated" : "Declarer added", f.name);
        router.refresh();
      } else setError(res.error ?? "Could not save declarer.");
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
      {trigger ? (
        <span onClick={() => setOpen(true)}>{trigger}</span>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Add declarer</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 460 }}>
            <div className="modal-head"><Icon name="file" size={20} stroke={2} /><h3>{editing ? "Edit Declarer" : "Add Declarer"}</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Declarer name</label><input className="field" value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Prince Trading" autoFocus /></div>
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Company</label><input className="field" value={f.company} onChange={(e) => set("company", e.target.value)} placeholder="Company / agency name" /></div>
                <div className="fg" style={{ maxWidth: 150 }}><label className="field-label">Status</label>
                  <select className="field" value={f.status} onChange={(e) => set("status", e.target.value)}><option>Active</option><option>Inactive</option></select></div>
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Contact person</label><input className="field" value={f.contactPerson} onChange={(e) => set("contactPerson", e.target.value)} /></div>
                <div className="fg"><label className="field-label">Phone</label><input className="field" value={f.phone} onChange={(e) => set("phone", e.target.value)} /></div>
              </div>
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} />

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "16px 0 6px", letterSpacing: ".04em" }}>
                OPENING BALANCE (optional) — balance carried forward from before this declarer was entered into Faraj OS
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">CDF</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={f.openingBalanceCdf} onChange={(e) => set("openingBalanceCdf", e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">USD</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={f.openingBalanceUsd} onChange={(e) => set("openingBalanceUsd", e.target.value)} placeholder="0" /></div></div>
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Effective date</label>
                  <input type="date" className="field num" value={f.openingBalanceEffectiveDate} onChange={(e) => set("openingBalanceEffectiveDate", e.target.value)} /></div>
              </div>
              <label className="field-label">Opening balance note (optional)</label>
              <input className="field" value={f.openingBalanceNote} onChange={(e) => set("openingBalanceNote", e.target.value)} placeholder="e.g. Balance carried forward" />

              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving || !f.name.trim()} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Add declarer"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
