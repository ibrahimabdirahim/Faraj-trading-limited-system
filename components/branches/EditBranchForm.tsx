"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { updateBranch } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import FormWorkspace from "@/components/shared/FormWorkspace";

const COLORS = ["#0E7C6B", "#DC2626", "#0EA5E9", "#C77300", "#DB2777", "#7C5CE0", "#0A5D50"];

export default function EditBranchForm({ branch }: { branch: { id: string; name: string; manager: string; color: string; type: string } }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState({ name: branch.name, manager: branch.manager, color: branch.color, type: branch.type });
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const res = await updateBranch({ id: branch.id, ...f });
      if (res.ok) {
        setOpen(false);
        toast("Branch updated", f.name);
        router.refresh();
      } else setError(res.error ?? "Could not update branch.");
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
      <button className="icon-btn" title="Edit branch" aria-label="Edit branch" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      {open && (
        <FormWorkspace icon="branch" title="Edit Branch" subtitle="Update this branch&apos;s details" onClose={() => setOpen(false)} bodyClassName="txf"
          footer={<><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving || !f.name.trim()} onClick={save}>{saving ? "Saving…" : "Save changes"}</button></>}>
          <section className="txf-section">
            <div className="txf-section-head"><h4>Branch Information</h4></div>
            <div className="field-row txf-grid">
              <div className="fg"><label className="field-label">Branch name</label><input className="field" value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Kolwezi 1" /></div>
              <div className="fg"><label className="field-label">Manager</label><input className="field" value={f.manager} onChange={(e) => set("manager", e.target.value)} placeholder="Manager name" /></div>
              <div className="fg"><label className="field-label">Type</label><select className="field" value={f.type} onChange={(e) => set("type", e.target.value)}><option value="branch">Branch</option><option value="warehouse">Warehouse</option></select></div>
            </div>
          </section>
          <section className="txf-section">
            <div className="txf-section-head"><h4>Colour</h4></div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {COLORS.map((c) => (
                <button key={c} type="button" aria-label={`Colour ${c}`} onClick={() => set("color", c)} style={{ width: 26, height: 26, borderRadius: 6, background: c, border: f.color === c ? "2px solid var(--text)" : "2px solid transparent", cursor: "pointer" }} />
              ))}
            </div>
          </section>
          {error && <p className="txf-error">{error}</p>}
        </FormWorkspace>
      )}
    </>
  );
}
