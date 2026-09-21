"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createCustomer, updateCustomer } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const EMPTY = { name: "", company: "", phone: "", email: "", address: "", customerType: "Individual", status: "Active", notes: "", openingBalanceCdf: "", openingBalanceUsd: "", openingBalanceEffectiveDate: "", openingBalanceNote: "" };
type Customer = {
  id: string; name: string; company: string; phone: string; email: string; address: string; customerType: string; status: string; notes: string;
  openingCdf?: number; openingUsd?: number; openingEffectiveDate?: string | null; openingNote?: string;
};

// Account convention (2026-09-21): a POSITIVE opening balance = the customer owes Faraj. It can
// legitimately be negative too (Faraj owes the customer — a credit carried forward).
function parseNum(s: string): number {
  const str = String(s).trim();
  const negative = str.startsWith("-");
  const digits = str.replace(/[^0-9.]/g, "");
  const n = Number(digits) || 0;
  return negative ? -n : n;
}

// Create/edit for a Customer — mirrors DeclarerForm's own unified create/edit shape (including
// the opening-balance section), adapted for Customer's own fields (Email/Address/Customer Type
// instead of Company/Contact Person).
export default function CustomerForm({ customer, trigger }: { customer?: Customer; trigger?: React.ReactNode }) {
  const router = useRouter();
  const editing = !!customer;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState(customer ? {
    name: customer.name, company: customer.company, phone: customer.phone, email: customer.email, address: customer.address,
    customerType: customer.customerType, status: customer.status, notes: customer.notes,
    openingBalanceCdf: customer.openingCdf ? String(customer.openingCdf) : "", openingBalanceUsd: customer.openingUsd ? String(customer.openingUsd) : "",
    openingBalanceEffectiveDate: customer.openingEffectiveDate ?? "", openingBalanceNote: customer.openingNote ?? "",
  } : EMPTY);
  const set = (k: keyof typeof EMPTY, v: string) => setF((p) => ({ ...p, [k]: v }));

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const input = {
        name: f.name, company: f.company, phone: f.phone, email: f.email, address: f.address, customerType: f.customerType, status: f.status, notes: f.notes,
        openingBalanceCdf: parseNum(f.openingBalanceCdf), openingBalanceUsd: parseNum(f.openingBalanceUsd),
        openingBalanceEffectiveDate: f.openingBalanceEffectiveDate, openingBalanceNote: f.openingBalanceNote,
      };
      const res = editing ? await updateCustomer({ id: customer.id, ...input }) : await createCustomer(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) setF(EMPTY);
        toast(editing ? "Customer updated" : "Customer added", f.name);
        router.refresh();
      } else setError(res.error ?? "Could not save customer.");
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
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Add Customer</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 460 }}>
            <div className="modal-head"><Icon name="users" size={20} stroke={2} /><h3>{editing ? "Edit Customer" : "Add Customer"}</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Customer name</label><input className="field" value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Ahmed Hassan" autoFocus /></div>
                <div className="fg" style={{ maxWidth: 150 }}><label className="field-label">Customer Type</label>
                  <select className="field" value={f.customerType} onChange={(e) => set("customerType", e.target.value)}><option>Individual</option><option>Business</option></select></div>
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Phone</label><input className="field" value={f.phone} onChange={(e) => set("phone", e.target.value)} /></div>
                <div className="fg"><label className="field-label">Email</label><input className="field" type="email" value={f.email} onChange={(e) => set("email", e.target.value)} /></div>
              </div>
              <label className="field-label">Address</label>
              <input className="field" value={f.address} onChange={(e) => set("address", e.target.value)} />
              {f.customerType === "Business" && (
                <>
                  <label className="field-label" style={{ marginTop: 10 }}>Company</label>
                  <input className="field" value={f.company} onChange={(e) => set("company", e.target.value)} placeholder="Business name" />
                </>
              )}
              <div className="field-row" style={{ marginTop: 10 }}>
                <div className="fg" style={{ maxWidth: 150 }}><label className="field-label">Status</label>
                  <select className="field" value={f.status} onChange={(e) => set("status", e.target.value)}><option>Active</option><option>Inactive</option></select></div>
              </div>
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} />

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "16px 0 6px", letterSpacing: ".04em" }}>
                OPENING BALANCE (optional) — what this customer already owed Faraj before being entered into Faraj OS (a positive amount = the customer owes Faraj; type a leading “-” only if Faraj owes the customer)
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
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving || !f.name.trim()} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Add Customer"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
