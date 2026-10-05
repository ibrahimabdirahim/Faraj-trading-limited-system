"use client";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createCustomerPayment, updateCustomerPayment, getCurrentExchangeRateForForm, getCustomerSaleOptionsAction } from "@/app/actions";
import { fmt, todayInZone, money } from "@/lib/format";
import { applyCurrencySettlementDirection, computeCustomerPaymentEffect } from "@/lib/currencySettlementMath";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import DateFieldError from "@/components/shared/DateFieldError";

type CustomerOption = { id: string; name: string; balanceCdf: number; balanceUsd: number; openingCdf?: number; openingUsd?: number };
type BranchOption = { id: string; name: string };
type SaleLine = { productId: string | null; productName: string; quantity: number; unit: string; unitPrice: number; lineTotal: number };
type SaleOption = { id: string; referenceNumber: string; date: string; currency: string; exchangeRate: number | null; amountCdf: number; amountUsd: number; lines: SaleLine[] };
type Payment = {
  id: string; version: number; customerId: string; date: string; amountUsd: number; amountCdf: number;
  exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string; branchId: string | null; saleId: string | null;
};

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const METHODS = ["Cash", "Bank Transfer", "Mobile Money", "Cheque", "Other"];

// Mirrors PaySupplierForm/PayDeclarerForm exactly (§9-12 of the Customers feature spec — the
// three forms must be visually/behaviorally consistent, never a second currency formula). Unlike
// Declarer (which SUBTRACTS a payment from its balance — foldDeclarerBalance's own opposite
// convention), Customer follows Supplier's "opening − sold + paid" shape: a payment ADDS,
// confirmed against the spec's own worked example (Outstanding -$2,500 + Payment effect $850 =
// -$1,650) — see foldCustomerBalance's own comment. The "Related Sale" picker (§9) and its Sale
// Details breakdown (§12) mirror PayDeclarerForm's "Related Purchase/Declaration" picker exactly.
export default function ReceiveCustomerPaymentForm({ customers, branches = [], payment, trigger, tz }: { customers: CustomerOption[]; branches?: BranchOption[]; payment?: Payment; trigger?: React.ReactNode; tz: string }) {
  const router = useRouter();
  const editing = !!payment;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [customerId, setCustomerId] = useState(payment?.customerId ?? customers[0]?.id ?? "");
  const [date, setDate] = useState(payment?.date ?? todayInZone(tz));
  const [amountUsd, setAmountUsd] = useState(payment?.amountUsd ? String(payment.amountUsd) : "");
  const [amountCdf, setAmountCdf] = useState(payment?.amountCdf ? String(payment.amountCdf) : "");
  const [exchangeRate, setExchangeRate] = useState(payment?.exchangeRate ? String(payment.exchangeRate) : "");
  const [branchId, setBranchId] = useState(payment?.branchId ?? "");
  const [method, setMethod] = useState(payment?.method ?? "Cash");
  const [referenceNumber, setReferenceNumber] = useState(payment?.referenceNumber ?? "");
  const [notes, setNotes] = useState(payment?.notes ?? "");
  const [saleId, setSaleId] = useState(payment?.saleId ?? "");
  const [saleOptions, setSaleOptions] = useState<SaleOption[]>([]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    if (!editing && !exchangeRate) {
      getCurrentExchangeRateForForm()
        .then((r) => { if (!cancelled && r.currentRate) setExchangeRate(String(r.currentRate)); })
        .catch((err) => { if (isNextRedirectError(err)) throw err; });
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Only THIS customer's own sales — reloaded every time the Customer selection changes, never a
  // client-side filter of a global list.
  useEffect(() => {
    if (!open || !customerId) return;
    let cancelled = false;
    getCustomerSaleOptionsAction(customerId)
      .then((opts) => { if (!cancelled) setSaleOptions(opts); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [open, customerId]);

  const selectedCustomer = useMemo(() => customers.find((c) => c.id === customerId), [customers, customerId]);
  const selectedSale = useMemo(() => saleOptions.find((s) => s.id === saleId) ?? null, [saleOptions, saleId]);
  const usdVal = parseNum(amountUsd), cdfVal = parseNum(amountCdf), rateVal = parseNum(exchangeRate);
  const applied = applyCurrencySettlementDirection(cdfVal, usdVal, "both", rateVal || null);
  // A Customer Payment REDUCES what the customer owes (positive = owes Faraj): +120 − 50 = +70.
  const effect = selectedCustomer ? computeCustomerPaymentEffect(selectedCustomer.balanceCdf, selectedCustomer.balanceUsd, applied) : null;
  const afterCdf = effect ? effect.afterCdf : null;
  const afterUsd = effect ? effect.afterUsd : null;

  function reset() {
    setCustomerId(customers[0]?.id ?? ""); setDate(todayInZone(tz)); setAmountUsd(""); setAmountCdf("");
    setExchangeRate(""); setBranchId(""); setMethod("Cash"); setReferenceNumber(""); setNotes(""); setSaleId("");
  }

  async function save() {
    setError(null);
    const usd = parseNum(amountUsd);
    const cdf = parseNum(amountCdf);
    if (!customerId) { setError("Customer is required."); return; }
    if (usd <= 0 && cdf <= 0) { setError("Enter a USD amount, a CDF amount, or both — at least one must be greater than zero."); return; }
    if (rateVal <= 0) { setError("Enter the exchange rate."); return; }
    setSaving(true);
    try {
      const input = { customerId, date, amountUsd: usd, amountCdf: cdf, exchangeRate: rateVal, method, referenceNumber, notes, branchId: branchId || undefined, saleId: saleId || undefined };
      const res = editing ? await updateCustomerPayment({ id: payment.id, version: payment.version, ...input }) : await createCustomerPayment(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Payment updated" : "Payment received", selectedCustomer?.name);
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
      {trigger ? (
        <span onClick={() => setOpen(true)}>{trigger}</span>
      ) : editing ? (
        <button className="icon-btn" title="Edit payment" aria-label="Edit payment" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      ) : (
        <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Receive Payment</button>
      )}
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{editing ? "Edit Payment" : "Receive Payment"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Customer</label>
                  <select
                    className="field" value={customerId}
                    onChange={(e) => {
                      const next = e.target.value;
                      // Only clear the Related Sale selection/list when the customer ACTUALLY
                      // changes — mirrors PayDeclarerForm's own fix for a redundant reselect
                      // silently wiping saleOptions with nothing left to re-trigger the fetch.
                      if (next !== customerId) { setSaleId(""); setSaleOptions([]); }
                      setCustomerId(next);
                    }}
                  >
                    {customers.length === 0 && <option value="">No customers yet</option>}
                    {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Payment date</label>
                  <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
              </div>
              {selectedCustomer && (
                <div className="notice" style={{ margin: "0 0 16px", flexDirection: "column", alignItems: "flex-start", gap: 4 }}>
                  <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                    <Icon name="info" className="ico" size={18} />
                    <div>Outstanding balance: <b>{fmt(selectedCustomer.balanceCdf)} FC</b>{selectedCustomer.balanceUsd ? <> · <b>${fmt(selectedCustomer.balanceUsd)}</b></> : ""}</div>
                  </div>
                  {(!!selectedCustomer.openingCdf || !!selectedCustomer.openingUsd) && (
                    <div style={{ fontSize: 12, color: "var(--muted)", marginLeft: 26 }}>
                      Opening balance: {fmt(selectedCustomer.openingCdf ?? 0)} FC · ${fmt(selectedCustomer.openingUsd ?? 0)}
                    </div>
                  )}
                </div>
              )}

              {selectedCustomer && saleOptions.length > 0 && (
                <div className="fg" style={{ marginBottom: 12 }}>
                  <label className="field-label">Related Sale (optional)</label>
                  <select className="field" value={saleId} onChange={(e) => setSaleId(e.target.value)}>
                    <option value="">Not linked to a specific sale</option>
                    {saleOptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.referenceNumber || s.date} · Sale: {[s.amountUsd > 0 ? `$${fmt(s.amountUsd, 2)}` : null, s.amountCdf > 0 ? `${fmt(s.amountCdf)} CDF` : null].filter(Boolean).join(" · ")}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {selectedSale && (
                <div style={{ marginBottom: 16 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>SALE DETAILS</div>
                  <div className="card table-wrap">
                    <table>
                      <thead><tr><th>Product</th><th className="num">Qty</th><th className="num">Unit Price</th><th className="num">Sale Amount</th></tr></thead>
                      <tbody>
                        {selectedSale.lines.map((l, i) => (
                          <tr key={i}>
                            <td>{l.productName}</td>
                            <td className="num">{fmt(l.quantity)}</td>
                            <td className="num">{money(l.unitPrice, selectedSale.currency as "CDF" | "USD")}<UnitValueEquivalent amount={l.unitPrice} currency={selectedSale.currency as "CDF" | "USD"} rate={selectedSale.exchangeRate} /></td>
                            <td className="num">{money(l.lineTotal, selectedSale.currency as "CDF" | "USD")}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot><tr className="report-totals-row">
                        <td colSpan={3}>TOTAL</td>
                        <td className="num">{money(selectedSale.currency === "USD" ? selectedSale.amountUsd : selectedSale.amountCdf, selectedSale.currency as "CDF" | "USD")}</td>
                      </tr></tfoot>
                    </table>
                  </div>
                </div>
              )}

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>
                AMOUNT RECEIVED — enter USD, CDF, or both in the same payment
              </div>
              <div className="field-row" style={{ marginBottom: 10 }}>
                <div className="fg"><label className="field-label">Amount Received (CDF)</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => setAmountCdf(e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Amount Received (USD)</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} placeholder="0" /></div></div>
              </div>
              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} placeholder="e.g. 2290" /></div></div>
                <div />
              </div>

              {selectedCustomer && (cdfVal > 0 || usdVal > 0) && rateVal > 0 && (
                <div className="review-block" style={{ margin: "0 0 16px" }}>
                  <div className="review-line"><span className="rl">Balance After Payment (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(afterCdf ?? 0)}</span></div>
                  <div className="review-line"><span className="rl">Balance After Payment (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>${fmt(afterUsd ?? 0, 2)}</span></div>
                </div>
              )}

              <div className="field-row">
                <div className="fg"><label className="field-label">Payment method</label>
                  <select className="field" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select></div>
                <div className="fg"><label className="field-label">Reference number</label><input className="field" value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} /></div>
              </div>
              {branches.length > 0 && (
                <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Branch (optional)</label>
                  <select className="field" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                    <option value="">No specific branch</option>
                    {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
              )}
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Receive Payment"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
