"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createDriver, updateDriver } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const EMPTY = { name: "", driverNo: "", status: "Active", notes: "", openingBalanceCdf: "", openingBalanceUsd: "", openingBalanceEffectiveDate: "", openingBalanceNote: "" };
type Driver = {
  id: string; name: string; driverNo: string; status: string; notes: string;
  // The driver's own opening balance (2026-09-26), when the caller has it to hand (lib/drivers.ts
  // DriverRow/DriverProfile always carry this — inventory:view is enough to see it).
  openingBalance?: { amountCdf: number; amountUsd: number; effectiveDate: string; notes: string } | null;
};
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// Create/edit for a Driver (2026-09-14 "add driver to declarer dispatch"; opening balance added
// 2026-09-26 "move Driver Opening Balance into the Driver Edit form", mirroring Supplier/
// Declarer's own opening-balance section exactly) — the entity needed for Declarer Dispatch's own
// driver picker, plus the balance carried forward from before this driver was entered into Faraj
// OS. Driver itself still has no other accounting fields (see lib/drivers.ts's own header
// comment) — Outstanding is always DERIVED (Opening Balance + Transport Costs − Transport
// Payments, applyDriverOpeningBalance in lib/transport.ts), never stored.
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
  const [f, setF] = useState(driver ? {
    name: driver.name, driverNo: driver.driverNo, status: driver.status, notes: driver.notes,
    openingBalanceCdf: driver.openingBalance?.amountCdf ? String(driver.openingBalance.amountCdf) : "",
    openingBalanceUsd: driver.openingBalance?.amountUsd ? String(driver.openingBalance.amountUsd) : "",
    openingBalanceEffectiveDate: driver.openingBalance?.effectiveDate ?? "", openingBalanceNote: driver.openingBalance?.notes ?? "",
  } : EMPTY);
  const set = (k: keyof typeof EMPTY, v: string) => setF((p) => ({ ...p, [k]: v }));

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const payload = {
        ...f,
        openingBalanceCdf: parseNum(f.openingBalanceCdf), openingBalanceUsd: parseNum(f.openingBalanceUsd),
        openingBalanceEffectiveDate: f.openingBalanceEffectiveDate, openingBalanceNote: f.openingBalanceNote,
      };
      const res = editing ? await updateDriver({ id: driver.id, ...payload }) : await createDriver(payload);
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
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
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

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "16px 0 6px", letterSpacing: ".04em" }}>
                OPENING BALANCE (optional) — the amount already owed to this driver before recorded transport activity
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Opening Balance (CDF)</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={f.openingBalanceCdf} onChange={(e) => set("openingBalanceCdf", e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Opening Balance (USD)</label>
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
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving || !f.name.trim()} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Add driver"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
