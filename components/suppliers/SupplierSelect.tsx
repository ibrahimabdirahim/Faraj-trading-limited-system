"use client";
import { useState } from "react";
import { toast } from "@/lib/toast";
import { createSupplier } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Option = { id: string; name: string };

// A supplier <select> with an inline "+ Add new supplier…" escape hatch — same idea as the
// Daily Report wizard's inline product creation, so recording a purchase/payment/goods receipt
// for a brand-new supplier never requires leaving the form. Keeps its own copy of the supplier
// list (seeded from the `suppliers` prop) so a freshly-created supplier is selectable
// immediately without a full page refetch.
export default function SupplierSelect({
  suppliers, value, onChange, placeholder = "Select supplier…",
}: {
  suppliers: Option[]; value: string; onChange: (id: string) => void; placeholder?: string;
}) {
  const [options, setOptions] = useState<Option[]>(suppliers);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);

  const ADD_NEW = "__add_new__";

  function handleSelect(v: string) {
    if (v === ADD_NEW) { setAdding(true); return; }
    onChange(v);
  }

  async function createInline() {
    if (!newName.trim()) { toast("Name required", "Enter a supplier name", "err"); return; }
    setCreating(true);
    try {
      const res = await createSupplier({ name: newName.trim(), company: "", contactPerson: "", phone: "", status: "Active", notes: "" });
      if (res.ok && res.id) {
        const created = { id: res.id, name: newName.trim() };
        setOptions((p) => [...p, created]);
        onChange(created.id);
        setAdding(false); setNewName("");
        toast("Supplier added", created.name);
      } else {
        toast("Could not add supplier", res.error, "err");
      }
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not add supplier", "Something went wrong. Please try again.", "err");
    } finally {
      setCreating(false);
    }
  }

  if (adding) {
    return (
      <div style={{ display: "grid", gridTemplateColumns: "1fr auto auto", gap: 6, alignItems: "center" }}>
        <input className="field" placeholder="New supplier name" value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus />
        <button type="button" className="btn btn-primary" disabled={creating || !newName.trim()} onClick={createInline}>{creating ? "Adding…" : "Add"}</button>
        <button type="button" className="btn" onClick={() => { setAdding(false); setNewName(""); }}>Cancel</button>
      </div>
    );
  }

  return (
    <select className="field" value={value} onChange={(e) => handleSelect(e.target.value)}>
      {options.length === 0 && <option value="">{placeholder}</option>}
      {value === "" && options.length > 0 && <option value="">{placeholder}</option>}
      {options.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      <option value={ADD_NEW}>+ Add new supplier…</option>
    </select>
  );
}
