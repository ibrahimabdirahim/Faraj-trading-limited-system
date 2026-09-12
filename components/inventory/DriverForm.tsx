"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createDriver, updateDriver } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const EMPTY = { name: "", driverNo: "", status: "Active", notes: "" };
type Driver = { id: string; name: string; driverNo: string; status: string; notes: string };

// Create/edit for a Driver (2026-09-14 "add driver to declarer dispatch") — the minimal entity
// needed for Declarer Dispatch's own driver picker (see lib/drivers.ts's own header comment on
// why this is deliberately small: no balance, no payments, no opening balance section like
// Supplier/Declarer/Customer's own forms).
// onCreated (optional) — fires with the new driver's id right after a successful CREATE (never
// on edit), so a caller embedding this as a quick-add (e.g. Declarer Dispatch's own Driver
// dropdown) can immediately select the just-added driver instead of leaving the field on "Select
// driver…" and making the user find it themselves once the list refreshes.
export default function DriverForm({ driver, trigger, onCreated }: { driver?: Driver; trigger?: React.ReactNode; onCreated?: (id: string) => void }) {
  const router = useRouter();
  const editing = !!driver;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState(driver ? { name: driver.name, driverNo: driver.driverNo, status: driver.status, notes: driver.notes } : EMPTY);
  const set = (k: keyof typeof EMPTY, v: string) => setF((p) => ({ ...p, [k]: v }));

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const res = editing ? await updateDriver({ id: driver.id, ...f }) : await createDriver(f);
      if (res.ok) {
        setOpen(false);
        if (!editing) { setF(EMPTY); onCreated?.(res.id); }
        toast(editing ? "Driver updated" : "Driver added", f.name);
        router.refresh();
      } else setError(res.error ?? "Could not save driver.");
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
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Add driver</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 420 }}>
            <div className="modal-head"><Icon name="users" size={20} stroke={2} /><h3>{editing ? "Edit Driver" : "Add Driver"}</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Driver name</label><input className="field" value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Eric" autoFocus /></div>
                <div className="fg" style={{ maxWidth: 150 }}><label className="field-label">Status</label>
                  <select className="field" value={f.status} onChange={(e) => set("status", e.target.value)}><option>Active</option><option>Inactive</option></select></div>
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Driver No.</label><input className="field" value={f.driverNo} onChange={(e) => set("driverNo", e.target.value)} placeholder="e.g. 842424242" /></div>
              </div>
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Optional" />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving || !f.name.trim()} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Add driver"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
