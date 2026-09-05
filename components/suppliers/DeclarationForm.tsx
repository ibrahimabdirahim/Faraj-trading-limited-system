"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createDeclaration, updateDeclaration, getCurrentExchangeRateForForm } from "@/app/actions";
import { fmt, fmtDateInput } from "@/lib/format";
import { convertOneWay } from "@/lib/currencySettlementMath";
import SupplierSelect from "./SupplierSelect";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Supplier = { id: string; name: string };
type EditingDeclaration = {
  id: string; version: number; declarationNumber: string; supplierId: string; date: string;
  reference: string; currency: string; totalAmount: number; exchangeRate: number | null; notes: string; status: string;
};

const today = () => fmtDateInput(new Date());
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// Create/edit modal for a Declaration — a supplier import/customs/shipment declaration, tracked
// as its OWN payable obligation (Total/Paid/Outstanding), separate from Supplier Outstanding.
// See the Declaration model's own schema comment for why. Paid/Outstanding are never entered
// here — they're always computed live from approved Declaration Payments (see
// foldDeclarationBalance in lib/declarations.ts).
export default function DeclarationForm({
  suppliers, declaration, trigger,
}: {
  suppliers: Supplier[]; declaration?: EditingDeclaration; trigger?: React.ReactNode;
}) {
  const router = useRouter();
  const editing = !!declaration;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [declarationNumber, setDeclarationNumber] = useState(declaration?.declarationNumber ?? "");
  const [supplierId, setSupplierId] = useState(declaration?.supplierId ?? "");
  const [date, setDate] = useState(declaration?.date ?? today());
  const [reference, setReference] = useState(declaration?.reference ?? "");
  const [currency, setCurrency] = useState(declaration?.currency ?? "USD");
  const [totalAmount, setTotalAmount] = useState(declaration ? String(declaration.totalAmount) : "");
  // Purely informational (2026-09-03) — never affects totalAmount/currency or Declaration/
  // Supplier Outstanding, which stay derived from those two exactly as before.
  const [exchangeRate, setExchangeRate] = useState(declaration?.exchangeRate ? String(declaration.exchangeRate) : "");
  const [notes, setNotes] = useState(declaration?.notes ?? "");
  const [closed, setClosed] = useState(declaration?.status === "closed");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getCurrentExchangeRateForForm()
      .then((r) => { if (!cancelled && !exchangeRate && r.currentRate) setExchangeRate(String(r.currentRate)); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const amountNum = parseNum(totalAmount);
  const rateNum = parseNum(exchangeRate);
  const converted = amountNum > 0 ? convertOneWay(amountNum, currency as "CDF" | "USD", rateNum || null) : null;

  function reset() {
    setDeclarationNumber(""); setSupplierId(""); setDate(today()); setReference(""); setCurrency("USD"); setTotalAmount(""); setExchangeRate(""); setNotes(""); setClosed(false);
  }

  async function save() {
    setError(null);
    if (!declarationNumber.trim()) { setError("Declaration number is required."); return; }
    if (!supplierId) { setError("Supplier is required."); return; }
    const amount = parseNum(totalAmount);
    if (amount <= 0) { setError("Total declaration amount must be greater than zero."); return; }
    setSaving(true);
    try {
      const input = {
        declarationNumber: declarationNumber.trim(), supplierId, date, reference, currency, totalAmount: amount,
        exchangeRate: rateNum > 0 ? rateNum : undefined,
        notes, status: closed ? "closed" : "open",
      };
      const res = editing
        ? await updateDeclaration({ id: declaration.id, version: declaration.version, ...input })
        : await createDeclaration(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Declaration updated" : "Declaration created", declarationNumber.trim());
        router.refresh();
      } else setError(res.error ?? "Could not save declaration.");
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
        <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />New Declaration</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 500 }}>
            <div className="modal-head"><Icon name="file" size={20} stroke={2} /><h3>{editing ? "Edit Declaration" : "New Declaration"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Declaration Number</label>
                  <input className="field" placeholder="e.g. DEC-2026-001" value={declarationNumber} onChange={(e) => setDeclarationNumber(e.target.value)} /></div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Date</label>
                  <input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>
              </div>
              <div className="fg"><label className="field-label">Supplier</label>
                <SupplierSelect suppliers={suppliers} value={supplierId} onChange={setSupplierId} />
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Currency</label>
                  <select className="field" value={currency} onChange={(e) => setCurrency(e.target.value)}>
                    <option value="USD">USD</option><option value="CDF">CDF</option>
                  </select>
                </div>
                <div className="fg"><label className="field-label">Total Declaration Amount</label>
                  <div className="cur-input"><span className="pre">{currency === "USD" ? "$" : "FC"}</span>
                    <input className="num" inputMode="numeric" value={totalAmount} onChange={(e) => setTotalAmount(e.target.value)} placeholder="0" /></div>
                </div>
              </div>
              {amountNum > 0 && (
                <div className="field-row">
                  <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                    <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} placeholder="e.g. 3000" /></div></div>
                  <div className="fg"><label className="field-label">Converted Value ({currency === "USD" ? "CDF" : "USD"})</label>
                    <div className="cur-input" style={{ opacity: 0.75 }}>
                      <span className="pre">{currency === "USD" ? "FC" : "$"}</span>
                      <input className="num" value={converted ? fmt(converted, currency === "USD" ? 0 : 2) : "0"} readOnly disabled />
                    </div>
                  </div>
                </div>
              )}
              <label className="field-label">Description / Reference</label>
              <input className="field" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Optional — shipment/customs reference" />

              <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, margin: "14px 0 0", cursor: "pointer" }}>
                <input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} />
                Mark as closed — no more shipments expected under this declaration
              </label>

              <label className="field-label" style={{ marginTop: 14 }}>Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Create Declaration"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
