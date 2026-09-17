"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import DeleteOrInactivateModal from "@/components/shared/DeleteOrInactivateModal";
import { updateSupplier, deleteSupplier, getSupplierDeletionPreview, markSupplierInactive } from "@/app/actions";
import SupplierDetailModal from "./SupplierDetailModal";
import type { SupplierBalance } from "@/lib/metrics";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

// A supplier's outstanding balance can legitimately be negative (Faraj owes the supplier — the
// ordinary state after a purchase, not an overpayment; see SuppliersTable's negColor(), which
// flags it red for exactly that reason) — so its opening balance may start negative too, same
// convention as BranchOpeningBalanceForm's own parseNum.
function parseNum(s: string): number {
  const str = String(s).trim();
  const negative = str.startsWith("-");
  const digits = str.replace(/[^0-9.]/g, "");
  const n = Number(digits) || 0;
  return negative ? -n : n;
}

export default function SupplierRowActions({ supplier, canEdit, canDelete, onDeleted, tz }: {
  supplier: SupplierBalance; canEdit: boolean; canDelete: boolean;
  // Removes this one row from SuppliersTable's own client-side state directly instead of
  // router.refresh() — see that component's own comment on why: a full route refresh re-suspends
  // this page under the shared app/(app)/suppliers/loading.tsx skeleton, which was the actual
  // cause of "No suppliers match these filters" flashing up on delete.
  onDeleted: (id: string) => void;
  tz: string;
}) {
  const router = useRouter();
  const [view, setView] = useState(false);
  const [edit, setEdit] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState({
    name: supplier.name, company: supplier.company, contactPerson: supplier.contactPerson, phone: supplier.phone, status: supplier.status, notes: supplier.notes,
    openingBalanceCdf: supplier.openingCdf ? String(supplier.openingCdf) : "", openingBalanceUsd: supplier.openingUsd ? String(supplier.openingUsd) : "",
    openingBalanceEffectiveDate: supplier.openingEffectiveDate ?? "", openingBalanceNote: supplier.openingNote,
  });
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: v }));

  async function save() {
    setBusy(true); setError(null);
    try {
      const res = await updateSupplier({
        id: supplier.id, name: f.name, company: f.company, contactPerson: f.contactPerson, phone: f.phone, status: f.status, notes: f.notes,
        openingBalanceCdf: parseNum(f.openingBalanceCdf), openingBalanceUsd: parseNum(f.openingBalanceUsd),
        openingBalanceEffectiveDate: f.openingBalanceEffectiveDate, openingBalanceNote: f.openingBalanceNote,
      });
      if (res.ok) { setEdit(false); toast("Supplier updated", f.name); router.refresh(); }
      else setError(res.error ?? "Could not update supplier.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
        <button type="button" className="icon-btn" title="View details" aria-label="View details" onClick={() => setView(true)}><Icon name="eye" size={15} /></button>
        {canEdit && <button type="button" className="icon-btn" title="Edit supplier" aria-label="Edit supplier" onClick={() => { setError(null); setEdit(true); }}><Icon name="edit" size={15} /></button>}
        {canDelete && <button type="button" className="icon-btn" title="Delete supplier" aria-label="Delete supplier" onClick={() => { setError(null); setConfirmDelete(true); }}><Icon name="trash" size={15} /></button>}
      </div>

      {view && <SupplierDetailModal supplierId={supplier.id} onClose={() => setView(false)} tz={tz} />}

      {edit && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setEdit(false); }}>
          <div className="modal" style={{ maxWidth: 480 }}>
            <div className="modal-head"><Icon name="edit" size={20} stroke={2} /><h3>Edit Supplier</h3>
              <button type="button" className="close" onClick={() => setEdit(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Supplier name</label><input className="field" value={f.name} onChange={(e) => set("name", e.target.value)} /></div>
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Company</label><input className="field" value={f.company} onChange={(e) => set("company", e.target.value)} /></div>
                <div className="fg" style={{ maxWidth: 150 }}><label className="field-label">Status</label>
                  <select className="field" value={f.status} onChange={(e) => set("status", e.target.value)}><option>Active</option><option>Inactive</option></select></div>
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Contact person</label><input className="field" value={f.contactPerson} onChange={(e) => set("contactPerson", e.target.value)} /></div>
                <div className="fg"><label className="field-label">Phone number</label><input className="field" value={f.phone} onChange={(e) => set("phone", e.target.value)} /></div>
              </div>
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} />

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "16px 0 6px", letterSpacing: ".04em" }}>
                OPENING BALANCE (optional) — balance carried forward from before this supplier was entered into Faraj OS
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
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setEdit(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={busy || !f.name.trim()} onClick={save}>{busy ? "Saving…" : "Save changes"}</button></div>
          </div>
        </div>
      )}

      {confirmDelete && (
        <DeleteOrInactivateModal
          entityLabel="Supplier"
          getPreview={() => getSupplierDeletionPreview(supplier.id)}
          onDeletePermanently={(password) => deleteSupplier(supplier.id, password)}
          onMarkInactive={(password) => markSupplierInactive(supplier.id, password)}
          onClose={() => setConfirmDelete(false)}
          onSuccess={(action) => {
            setConfirmDelete(false);
            if (action === "delete") { toast("Supplier deleted", supplier.name); onDeleted(supplier.id); }
            else { toast("Supplier marked Inactive", supplier.name); router.refresh(); }
          }}
        />
      )}
    </>
  );
}
