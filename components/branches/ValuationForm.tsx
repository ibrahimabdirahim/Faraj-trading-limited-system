"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { saveValuation } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import { todayInZone } from "@/lib/format";
import FormWorkspace from "@/components/shared/FormWorkspace";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

export default function ValuationForm({ branches, defaultPeriodType = "weekly", trigger, tz }: { branches: { id: string; name: string }[]; defaultPeriodType?: "weekly" | "monthly"; trigger?: (open: () => void) => React.ReactNode; tz: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [f, setF] = useState({ branchId: branches[0]?.id ?? "", periodType: defaultPeriodType, periodEnding: todayInZone(tz), valueCdf: "", valueUsd: "", remarks: "" });
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));

  async function save() {
    setSaving(true);
    try {
      await saveValuation({ branchId: f.branchId, periodType: f.periodType, periodEnding: f.periodEnding, valueCdf: parseNum(f.valueCdf), valueUsd: parseNum(f.valueUsd), remarks: f.remarks });
      setOpen(false); toast("Inventory value saved", `${f.periodType} · week ending ${f.periodEnding}`); router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not save valuation", "Something went wrong. Please try again.", "err");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {trigger ? trigger(() => setOpen(true)) : <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Enter inventory value</button>}
      {open && (
        <FormWorkspace icon="inventory" title="Inventory Valuation" subtitle="Record a branch's periodic stock valuation" onClose={() => setOpen(false)} bodyClassName="txf"
          footer={<><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save valuation"}</button></>}>
          <section className="txf-section">
            <div className="txf-section-head"><h4>Valuation Information</h4></div>
            <div className="field-row txf-grid">
              <div className="fg"><label className="field-label">Branch</label><select className="field" value={f.branchId} onChange={(e) => set("branchId", e.target.value)}>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
              <div className="fg"><label className="field-label">Period</label><select className="field" value={f.periodType} onChange={(e) => set("periodType", e.target.value)}><option value="weekly">Weekly (Friday)</option><option value="monthly">Monthly</option></select></div>
              <div className="fg"><label className="field-label">Period ending</label><input type="date" className="field num" value={f.periodEnding} onChange={(e) => set("periodEnding", e.target.value)} /></div>
            </div>
          </section>
          <section className="txf-section">
            <div className="txf-section-head"><h4>Value</h4></div>
            <div className="field-row txf-grid txf-grid-2">
              <div className="fg"><label className="field-label">Value — CDF</label><div className="cur-input"><span className="pre">FC</span><input className="num" value={f.valueCdf} onChange={(e) => set("valueCdf", e.target.value)} placeholder="0" /></div></div>
              <div className="fg"><label className="field-label">Value — USD</label><div className="cur-input"><span className="pre">$</span><input className="num" value={f.valueUsd} onChange={(e) => set("valueUsd", e.target.value)} placeholder="0" /></div></div>
            </div>
          </section>
          <section className="txf-section">
            <div className="txf-section-head"><h4>Remarks</h4></div>
            <textarea className="field" rows={2} value={f.remarks} onChange={(e) => set("remarks", e.target.value)} placeholder="Stock count notes…" />
          </section>
        </FormWorkspace>
      )}
    </>
  );
}
