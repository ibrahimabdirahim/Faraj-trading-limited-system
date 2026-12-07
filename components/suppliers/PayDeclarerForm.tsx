"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createDeclarerPayment, updateDeclarerPayment, getCurrentExchangeRateForForm, getDeclarerPurchaseOptionsAction } from "@/app/actions";
import { editedBranchTreatment, BRANCH_MONEY_NOTE, COMPANY_CASH_KEPT_NOTE } from "@/lib/paymentTreatment";
import { fmt, todayInZone, money } from "@/lib/format";
import { applyCurrencySettlementDirection } from "@/lib/currencySettlementMath";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import DateFieldError from "@/components/shared/DateFieldError";
import PaymentChargesField from "@/components/shared/PaymentChargesField";
import { defaultChargeCurrency, paymentCurrencies, type ChargeCurrency } from "@/lib/paymentChargesMath";

type DeclarerOption = { id: string; name: string; balanceCdf: number; balanceUsd: number; openingCdf?: number; openingUsd?: number };
type BranchOption = { id: string; name: string };
type DeclarationLine = { productId: string | null; productName: string; quantity: number; declarationFee: number; declarationAmount: number };
type PurchaseOption = { id: string; invoiceNumber: string; date: string; supplierId: string; supplierName: string; currency: string; exchangeRate: number | null; declarationTotal: number; lines: DeclarationLine[] };
type Payment = {
  id: string; version: number; declarerId: string; date: string; amountUsd: number; amountCdf: number;
  exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string; branchId: string | null; affectsBranchBalance: boolean; purchaseId: string | null;
  charges?: number; chargesCurrency?: string; // optional bank / transaction charges (2026-10-30)
};

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const METHODS = ["Cash", "Bank Transfer", "Mobile Money", "Cheque", "Other"];

// Mirrors PaySupplierForm exactly (§1/§19 of the 2026-09-12 Declarer accounting spec — the two
// forms must be visually/behaviorally consistent, never a second currency formula). The Declarer
// picker itself stays a plain native <select> (not the searchable SupplierSelect combobox), same
// convention already used for Declarer pickers throughout this app. New in this pass: the
// "Related Purchase / Declaration" picker (§6) and its Declaration Details breakdown (§7) — a
// payment can trace back to exactly which goods generated the amount being paid, never just a
// bare figure. §8: one Purchase per payment — no multi-purchase allocation engine exists yet.
export default function PayDeclarerForm({ declarers, branches, payment, trigger, tz }: { declarers: DeclarerOption[]; branches: BranchOption[]; payment?: Payment; trigger?: React.ReactNode; tz: string }) {
  const router = useRouter();
  const editing = !!payment;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [declarerId, setDeclarerId] = useState(payment?.declarerId ?? declarers[0]?.id ?? "");
  const [date, setDate] = useState(payment?.date ?? todayInZone(tz));
  const [amountUsd, setAmountUsd] = useState(payment?.amountUsd ? String(payment.amountUsd) : "");
  const [amountCdf, setAmountCdf] = useState(payment?.amountCdf ? String(payment.amountCdf) : "");
  const [exchangeRate, setExchangeRate] = useState(payment?.exchangeRate ? String(payment.exchangeRate) : "");
  const [branchId, setBranchId] = useState(payment?.branchId ?? "");
  const [method, setMethod] = useState(payment?.method ?? "Cash");
  const [referenceNumber, setReferenceNumber] = useState(payment?.referenceNumber ?? "");
  const [notes, setNotes] = useState(payment?.notes ?? "");
  const [purchaseId, setPurchaseId] = useState(payment?.purchaseId ?? "");
  const [charges, setCharges] = useState(payment?.charges ? String(payment.charges) : "");
  const [chargesCurrencyPick, setChargesCurrencyPick] = useState<ChargeCurrency>(payment?.chargesCurrency === "USD" ? "USD" : "CDF");
  const [purchaseOptions, setPurchaseOptions] = useState<PurchaseOption[]>([]);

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

  // §6: only THIS declarer's own purchases/declarations — reloaded every time the Declarer
  // selection changes, never a client-side filter of a global list (a declarer can have many
  // purchases across many suppliers; the server is the one source of truth here, same as the
  // Outstanding Balance itself).
  useEffect(() => {
    if (!open || !declarerId) return;
    let cancelled = false;
    getDeclarerPurchaseOptionsAction(declarerId)
      .then((opts) => { if (!cancelled) setPurchaseOptions(opts); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [open, declarerId]);

  const selectedDeclarer = useMemo(() => declarers.find((d) => d.id === declarerId), [declarers, declarerId]);
  const selectedPurchase = useMemo(() => purchaseOptions.find((p) => p.id === purchaseId) ?? null, [purchaseOptions, purchaseId]);
  const usdVal = parseNum(amountUsd), cdfVal = parseNum(amountCdf), rateVal = parseNum(exchangeRate);
  const chargeCurrencies = paymentCurrencies(cdfVal, usdVal);
  const chargesCurrency: ChargeCurrency = chargeCurrencies.includes(chargesCurrencyPick) ? chargesCurrencyPick : defaultChargeCurrency(cdfVal, usdVal);
  // Same shared "both" cross-currency EFFECT formula as PaySupplierForm/RecordBranchPaymentForm —
  // never a second one. foldDeclarerBalance (lib/declarers.ts) folds a Declarer as
  // `opening - fees + paid` (2026-09-14 accounting fix) — same shape as Supplier's own
  // foldOpeningBalance (`opening - purchased + paid`) — so a payment here ADDS, same as Supplier.
  const applied = applyCurrencySettlementDirection(cdfVal, usdVal, "both", rateVal || null);
  const afterCdf = selectedDeclarer ? selectedDeclarer.balanceCdf + applied.cdf : null;
  const afterUsd = selectedDeclarer ? selectedDeclarer.balanceUsd + applied.usd : null;

  function reset() {
    setDeclarerId(declarers[0]?.id ?? ""); setDate(todayInZone(tz)); setAmountUsd(""); setAmountCdf("");
    setExchangeRate(""); setBranchId(""); setMethod("Cash"); setReferenceNumber(""); setNotes(""); setPurchaseId(""); setCharges("");
  }

  async function save() {
    setError(null);
    const usd = parseNum(amountUsd);
    const cdf = parseNum(amountCdf);
    if (!declarerId) { setError("Declarer is required."); return; }
    if (usd <= 0 && cdf <= 0) { setError("Enter a USD amount, a CDF amount, or both — at least one must be greater than zero."); return; }
    if (rateVal <= 0) { setError("Enter the exchange rate."); return; }
    setSaving(true);
    try {
      const input = { declarerId, date, amountUsd: usd, amountCdf: cdf, exchangeRate: rateVal, method, referenceNumber, notes, branchId: branchId || undefined, purchaseId: purchaseId || undefined, charges: parseNum(charges), chargesCurrency };
      const res = editing ? await updateDeclarerPayment({ id: payment.id, version: payment.version, ...input }) : await createDeclarerPayment(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Payment updated" : "Payment recorded", selectedDeclarer?.name);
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

  // Every open starts from the saved record (2026-12-07). The component stays mounted in its row, so values abandoned with Cancel, or loaded before the record changed, must never be saved back.
  const openForm = () => {
    if (payment) { setDeclarerId(payment.declarerId); setDate(payment.date); setAmountUsd(payment.amountUsd ? String(payment.amountUsd) : ""); setAmountCdf(payment.amountCdf ? String(payment.amountCdf) : ""); setExchangeRate(payment.exchangeRate ? String(payment.exchangeRate) : ""); setBranchId(payment.branchId ?? ""); setMethod(payment.method); setReferenceNumber(payment.referenceNumber); setNotes(payment.notes); setPurchaseId(payment.purchaseId ?? ""); setCharges(payment.charges ? String(payment.charges) : ""); setChargesCurrencyPick(payment.chargesCurrency === "USD" ? "USD" : "CDF"); }
    setError(null); setOpen(true);
  };
  return (
    <>
      {trigger ? (
        <span onClick={openForm}>{trigger}</span>
      ) : editing ? (
        <button className="icon-btn" title="Edit payment" aria-label="Edit payment" onClick={openForm}><Icon name="edit" size={15} /></button>
      ) : (
        <button className="btn btn-primary" onClick={openForm}><Icon name="plus" className="ico" size={16} />Pay declarer</button>
      )}
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{editing ? "Edit Payment" : "Pay Declarer"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Declarer</label>
                  <select
                    className="field" value={declarerId}
                    onChange={(e) => {
                      const next = e.target.value;
                      // Only clear the Related Purchase selection/list when the declarer
                      // ACTUALLY changes — a redundant onChange for the already-selected value
                      // (browsers fire this in some interactions) must never wipe purchaseOptions,
                      // since with an unchanged declarerId the dependent-fetch effect below has no
                      // reason to re-run and repopulate it (was a real bug: found via Playwright
                      // reproducing exactly this "re-select the same option" case).
                      if (next !== declarerId) { setPurchaseId(""); setPurchaseOptions([]); }
                      setDeclarerId(next);
                    }}
                  >
                    {declarers.length === 0 && <option value="">No declarers yet</option>}
                    {declarers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Payment date</label>
                  <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
              </div>
              {selectedDeclarer && (
                <div className="notice" style={{ margin: "0 0 16px", flexDirection: "column", alignItems: "flex-start", gap: 4 }}>
                  <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                    <Icon name="info" className="ico" size={18} />
                    <div>Outstanding balance: <b>{fmt(selectedDeclarer.balanceCdf)} FC</b>{selectedDeclarer.balanceUsd ? <> · <b>${fmt(selectedDeclarer.balanceUsd)}</b></> : ""}</div>
                  </div>
                  {(!!selectedDeclarer.openingCdf || !!selectedDeclarer.openingUsd) && (
                    <div style={{ fontSize: 12, color: "var(--muted)", marginLeft: 26 }}>
                      Opening balance: {fmt(selectedDeclarer.openingCdf ?? 0)} FC · ${fmt(selectedDeclarer.openingUsd ?? 0)}
                    </div>
                  )}
                </div>
              )}

              {/* §6/§8 — one Purchase/Declaration per payment. Only listed once a declarer is
                  picked; empty for a declarer with no purchases yet (the payment can still be
                  recorded — it just won't carry a Purchase reference). */}
              {selectedDeclarer && purchaseOptions.length > 0 && (
                <div className="fg" style={{ marginBottom: 12 }}>
                  <label className="field-label">Related Purchase / Declaration (optional)</label>
                  <select className="field" value={purchaseId} onChange={(e) => setPurchaseId(e.target.value)}>
                    <option value="">Not linked to a specific purchase</option>
                    {purchaseOptions.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.invoiceNumber || p.date} · {p.supplierName} · Declaration: {money(p.declarationTotal, p.currency as "CDF" | "USD")}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* §7 — the payment must never just say "Paid $4,332": show exactly what goods
                  generated that declaration amount. */}
              {selectedPurchase && (
                <div style={{ marginBottom: 16 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>DECLARATION DETAILS</div>
                  <div className="card table-wrap">
                    <table>
                      <thead><tr><th>Product</th><th className="num">Qty</th><th className="num">Declaration Fee</th><th className="num">Declaration Amount</th></tr></thead>
                      <tbody>
                        {selectedPurchase.lines.map((l, i) => (
                          <tr key={i}>
                            <td>{l.productName}</td>
                            <td className="num">{fmt(l.quantity)}</td>
                            <td className="num">{money(l.declarationFee, selectedPurchase.currency as "CDF" | "USD")}</td>
                            <td className="num">{money(l.declarationAmount, selectedPurchase.currency as "CDF" | "USD")}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot><tr className="report-totals-row">
                        <td colSpan={3}>TOTAL</td>
                        <td className="num">{money(selectedPurchase.declarationTotal, selectedPurchase.currency as "CDF" | "USD")}</td>
                      </tr></tfoot>
                    </table>
                  </div>
                </div>
              )}

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>
                AMOUNT PAID — enter USD, CDF, or both in the same payment
              </div>
              <div className="field-row" style={{ marginBottom: 10 }}>
                <div className="fg"><label className="field-label">Amount Paid (CDF)</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => setAmountCdf(e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Amount Paid (USD)</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} placeholder="0" /></div></div>
              </div>
              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} placeholder="e.g. 2290" /></div></div>
                <div />
              </div>

              {selectedDeclarer && (cdfVal > 0 || usdVal > 0) && rateVal > 0 && (
                <div className="review-block" style={{ margin: "0 0 16px" }}>
                  <div className="review-line"><span className="rl">Balance After Payment (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(afterCdf ?? 0)}</span></div>
                  <div className="review-line"><span className="rl">Balance After Payment (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>${fmt(afterUsd ?? 0, 2)}</span></div>
                </div>
              )}

              <PaymentChargesField branchPaid={!!branchId && (!payment || editedBranchTreatment(payment, branchId))} charges={charges} onCharges={setCharges} currency={chargesCurrency} onCurrency={setChargesCurrencyPick} currencies={chargeCurrencies} principal={{ cdf: cdfVal, usd: usdVal }} />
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
                  {branchId && <div className="t-sub" style={{ marginTop: 6 }} data-testid="branch-attribution-note">{!payment || editedBranchTreatment(payment, branchId) ? BRANCH_MONEY_NOTE : COMPANY_CASH_KEPT_NOTE}</div>}
                </div>
              )}
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Pay declarer"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
