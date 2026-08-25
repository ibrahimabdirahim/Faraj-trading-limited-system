"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createSupplierPayment, updateSupplierPayment } from "@/app/actions";
import { fmt } from "@/lib/format";
import SupplierSelect from "./SupplierSelect";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type SupplierOption = { id: string; name: string; balanceCdf: number; balanceUsd: number };
type BranchOption = { id: string; name: string };
type Payment = {
  id: string; version: number; supplierId: string; date: string; amountUsd: number; amountCdf: number;
  usdSettlesCdf: boolean; exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string; branchId: string | null;
};

const today = () => new Date().toISOString().slice(0, 10);
// Strips anything that isn't a digit or a decimal point — a "-" typed by the user is silently
// dropped here, so a negative amount can never actually reach the server in the first place.
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const METHODS = ["Cash", "Bank Transfer", "Mobile Money", "Cheque", "Other"];

export default function PaySupplierForm({ suppliers, branches, payment }: { suppliers: SupplierOption[]; branches: BranchOption[]; payment?: Payment }) {
  const router = useRouter();
  const editing = !!payment;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState(payment?.supplierId ?? suppliers[0]?.id ?? "");
  const [date, setDate] = useState(payment?.date ?? today());
  const [amountUsd, setAmountUsd] = useState(payment?.amountUsd ? String(payment.amountUsd) : "");
  const [amountCdf, setAmountCdf] = useState(payment?.amountCdf ? String(payment.amountCdf) : "");
  // Whether the USD amount above converts into CDF and settles Balance CDF, instead of settling
  // Balance USD directly — the mixed-currency settlement feature. Only meaningful once a USD
  // amount is entered.
  const [usdSettlesCdf, setUsdSettlesCdf] = useState(payment?.usdSettlesCdf ?? false);
  const [exchangeRate, setExchangeRate] = useState(payment?.exchangeRate ? String(payment.exchangeRate) : "");
  const [branchId, setBranchId] = useState(payment?.branchId ?? "");
  const [method, setMethod] = useState(payment?.method ?? "Cash");
  const [referenceNumber, setReferenceNumber] = useState(payment?.referenceNumber ?? "");
  const [notes, setNotes] = useState(payment?.notes ?? "");

  const selectedSupplier = useMemo(() => suppliers.find((s) => s.id === supplierId), [suppliers, supplierId]);
  const usdVal = parseNum(amountUsd), cdfVal = parseNum(amountCdf), rateVal = parseNum(exchangeRate);
  const convertedCdf = usdSettlesCdf && usdVal > 0 && rateVal > 0 ? usdVal * rateVal : 0;
  const totalSettlingCdf = cdfVal + convertedCdf;
  // A payment always settles against the outstanding balance (foldOpeningBalance's
  // opening + purchased − paid − settled) — never blocked or clamped for exceeding it, so this
  // can and should go negative (a genuine overpayment/credit position). When the USD portion is
  // converted toward CDF instead (usdSettlesCdf), the USD side of the balance is untouched.
  const afterCdf = selectedSupplier ? selectedSupplier.balanceCdf - totalSettlingCdf : null;
  const afterUsd = selectedSupplier ? selectedSupplier.balanceUsd - (usdSettlesCdf ? 0 : usdVal) : null;

  function reset() {
    setSupplierId(suppliers[0]?.id ?? ""); setDate(today()); setAmountUsd(""); setAmountCdf("");
    setUsdSettlesCdf(false); setExchangeRate(""); setBranchId("");
    setMethod("Cash"); setReferenceNumber(""); setNotes("");
  }

  async function save() {
    setError(null);
    const usd = parseNum(amountUsd);
    const cdf = parseNum(amountCdf);
    if (!supplierId) { setError("Supplier is required."); return; }
    if (usd <= 0 && cdf <= 0) { setError("Enter a USD amount, a CDF amount, or both — at least one must be greater than zero."); return; }
    if (usdSettlesCdf && usd > 0 && rateVal <= 0) { setError("Enter the exchange rate used to convert the USD payment into CDF."); return; }
    setSaving(true);
    try {
      const input = {
        supplierId, date, amountUsd: usd, amountCdf: cdf,
        usdSettlesCdf: usdSettlesCdf && usd > 0, exchangeRate: usdSettlesCdf && usd > 0 ? rateVal : null,
        method, referenceNumber, notes, branchId: branchId || undefined,
      };
      const res = editing ? await updateSupplierPayment({ id: payment.id, version: payment.version, ...input }) : await createSupplierPayment(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Payment updated" : "Payment recorded", selectedSupplier?.name);
        router.refresh();
      } else setError(res.error ?? "Could not save payment.");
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
      {editing ? (
        <button className="icon-btn" title="Edit payment" aria-label="Edit payment" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      ) : (
        <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Pay supplier</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 480 }}>
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{editing ? "Edit Payment" : "Pay Supplier"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Supplier</label>
                  <SupplierSelect suppliers={suppliers} value={supplierId} onChange={setSupplierId} placeholder="No suppliers yet" />
                </div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Payment date</label>
                  <input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>
              </div>
              {selectedSupplier && (
                <div className="notice" style={{ margin: "0 0 16px" }}>
                  <Icon name="info" className="ico" size={18} />
                  <div>Outstanding balance: <b>{fmt(selectedSupplier.balanceCdf)} FC</b>{selectedSupplier.balanceUsd ? <> · <b>${fmt(selectedSupplier.balanceUsd)}</b></> : ""}</div>
                </div>
              )}
              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>
                AMOUNT PAID — enter USD, CDF, or both in the same payment
              </div>
              <div className="field-row" style={{ marginBottom: usdVal > 0 ? 10 : 16 }}>
                <div className="fg"><label className="field-label">Amount Paid (CDF)</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => setAmountCdf(e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Amount Paid (USD)</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} placeholder="0" /></div></div>
              </div>

              {usdVal > 0 && (
                <div style={{ marginBottom: 16 }}>
                  <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, marginBottom: usdSettlesCdf ? 10 : 0, cursor: "pointer" }}>
                    <input type="checkbox" checked={usdSettlesCdf} onChange={(e) => setUsdSettlesCdf(e.target.checked)} />
                    Convert this USD toward the outstanding CDF balance instead of Balance USD
                  </label>
                  {usdSettlesCdf && (
                    <div className="field-row" style={{ marginTop: 4 }}>
                      <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                        <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} placeholder="e.g. 3000" /></div></div>
                      <div className="fg"><label className="field-label">Converted Amount (CDF)</label>
                        <div className="cur-input" style={{ opacity: 0.75 }}><span className="pre">FC</span><input className="num" value={convertedCdf ? fmt(convertedCdf) : "0"} readOnly disabled /></div></div>
                    </div>
                  )}
                </div>
              )}

              {(cdfVal > 0 || convertedCdf > 0) && (
                <div className="notice" style={{ margin: "0 0 16px", background: "var(--good-soft)", borderColor: "var(--good)" }}>
                  <Icon name="info" className="ico" size={18} style={{ color: "var(--good)" }} />
                  <div>
                    Settling <b>{fmt(totalSettlingCdf)} CDF</b> of the outstanding balance
                    {cdfVal > 0 && convertedCdf > 0 ? ` (${fmt(cdfVal)} CDF + ${fmt(convertedCdf)} CDF converted from $${fmt(usdVal, 2)})` : ""}.
                  </div>
                </div>
              )}

              {/* A payment greater than the outstanding balance is always allowed (see
                  createSupplierPayment in app/actions.ts) — the projected balance below can and
                  should go negative to show that clearly, never clamped/absolute-valued. */}
              {selectedSupplier && (totalSettlingCdf > 0 || (usdVal > 0 && !usdSettlesCdf)) && (
                <div className="review-block" style={{ margin: "0 0 16px" }}>
                  {totalSettlingCdf > 0 && <div className="review-line"><span className="rl">Balance After Payment (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(afterCdf ?? 0)}</span></div>}
                  {usdVal > 0 && !usdSettlesCdf && <div className="review-line"><span className="rl">Balance After Payment (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>${fmt(afterUsd ?? 0, 2)}</span></div>}
                </div>
              )}

              <div className="field-row">
                <div className="fg"><label className="field-label">Payment method</label>
                  <select className="field" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select></div>
                <div className="fg"><label className="field-label">Reference number</label><input className="field" value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} /></div>
              </div>
              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Branch (optional)</label>
                <select className="field" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                  <option value="">No specific branch</option>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </div>
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Pay supplier"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
