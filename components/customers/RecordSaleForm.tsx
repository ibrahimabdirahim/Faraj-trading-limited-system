"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createCustomerSale, updateCustomerSale, getCurrentExchangeRateForForm } from "@/app/actions";
import { fmt, todayInZone } from "@/lib/format";
import { applyCurrencySettlementDirection, computeCustomerSaleEffect } from "@/lib/currencySettlementMath";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";
import SaleProductLines, { type SaleLine, EMPTY_SALE_LINE, parseLineNum, saleLineTotal } from "./SaleProductLines";
import DateFieldError from "@/components/shared/DateFieldError";

type Customer = { id: string; name: string; balanceCdf: number; balanceUsd: number; openingCdf?: number; openingUsd?: number };
type Sale = {
  id: string; version: number; customerId: string; date: string; referenceNumber: string; currency: string;
  amountCdf: number; amountUsd: number; exchangeRate: number | null; notes: string;
  lines: { productId: string | null; productName: string; quantity: number; unit: string; unitPrice: number }[];
};

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// New Sale form — full dual-currency redesign (2026-09-13): mirrors ReceiveCustomerPaymentForm's
// own "always-visible Amount CDF + Amount USD + Rate" shape exactly, plus RecordPurchaseForm's
// own "product lines drive the amount" auto-sync — a sale is no longer a single totalAmount in
// one currency, it's a genuine dual amount like a Payment (see CustomerSale's own schema comment
// for the full reasoning). `lineCurrency` is ONLY which currency the product table's own Unit
// Price/Total are denominated in (a small pill choice, never a "Currency: CDF ▼" dropdown that
// hides the other Sale Amount field — both CDF/USD Sale Amount inputs stay visible always) — it
// drives which of the two Sale Amount fields auto-syncs from the running product total; the OTHER
// field stays a normal, independently-editable amount, exactly like a Payment's own second
// currency. The Customer Outstanding / Balance After Sale sections reuse the exact same
// applyCurrencySettlementDirection the server uses (never re-derived), and when EDITING an
// existing (always-live, never-pending) sale, the preview first adds back that sale's OWN current
// effect before applying the newly-typed one, so it can never double-count.
export default function RecordSaleForm({ customers, sale, products = [], canCreateProduct = false, tz }: {
  customers: Customer[]; sale?: Sale; products?: ProductOption[]; canCreateProduct?: boolean; tz: string;
}) {
  const router = useRouter();
  const editing = !!sale;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [customerId, setCustomerId] = useState(sale?.customerId ?? customers[0]?.id ?? "");
  const [date, setDate] = useState(sale?.date ?? todayInZone(tz));
  const [referenceNumber, setReferenceNumber] = useState(sale?.referenceNumber ?? "");
  const [lineCurrency, setLineCurrency] = useState<"CDF" | "USD">((sale?.currency as "CDF" | "USD") ?? "CDF");
  const [amountCdf, setAmountCdf] = useState(sale ? String(sale.amountCdf) : "");
  const [amountUsd, setAmountUsd] = useState(sale ? String(sale.amountUsd) : "");
  const [exchangeRate, setExchangeRate] = useState(sale?.exchangeRate ? String(sale.exchangeRate) : "");
  const [notes, setNotes] = useState(sale?.notes ?? "");
  const [lines, setLines] = useState<SaleLine[]>(
    sale?.lines.length
      ? sale.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: String(l.quantity), unit: l.unit, unitPrice: String(l.unitPrice) }))
      : [{ ...EMPTY_SALE_LINE }]
  );
  const [productList, setProductList] = useState<ProductOption[]>(products);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getCurrentExchangeRateForForm()
      .then((r) => { if (!cancelled && !exchangeRate && r.currentRate) setExchangeRate(String(r.currentRate)); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // §11: "the product lines determine/validate the sale total" — the LINE-priced currency's own
  // Sale Amount field always auto-syncs from the running product total (never independently
  // typed for that side); the other currency's field is left exactly as the user set it.
  function updateLines(next: SaleLine[]) {
    setLines(next);
    setError(null);
    const total = saleLineTotal(next);
    if (lineCurrency === "CDF") setAmountCdf(String(total)); else setAmountUsd(String(total));
  }

  // Switching which currency the products are priced in re-syncs the total onto the NEW field
  // and clears the old one (it no longer represents these lines).
  function changeLineCurrency(next: "CDF" | "USD") {
    if (next === lineCurrency) return;
    setLineCurrency(next);
    const total = saleLineTotal(lines);
    if (next === "CDF") { setAmountCdf(String(total)); setAmountUsd("0"); } else { setAmountUsd(String(total)); setAmountCdf("0"); }
  }

  const selectedCustomer = useMemo(() => customers.find((c) => c.id === customerId), [customers, customerId]);
  const cdfVal = parseNum(amountCdf), usdVal = parseNum(amountUsd), rateVal = parseNum(exchangeRate);
  const applied = applyCurrencySettlementDirection(cdfVal, usdVal, "both", rateVal || null);
  // Editing an existing (always-live) sale: first add back ITS OWN current effect so the preview
  // reflects "balance excluding this sale," never double-counting the old amount underneath the
  // newly-typed one.
  const oldApplied = editing ? applyCurrencySettlementDirection(sale.amountCdf, sale.amountUsd, "both", sale.exchangeRate) : { cdf: 0, usd: 0 };
  // "Balance excluding this sale" = the current balance with this sale's own effect taken back
  // out — computeCustomerSaleEffect of the NEGATED old amounts, so the sign is never re-typed here.
  const excluded = selectedCustomer ? computeCustomerSaleEffect(selectedCustomer.balanceCdf, selectedCustomer.balanceUsd, { cdf: -oldApplied.cdf, usd: -oldApplied.usd }) : null;
  const beforeCdf = excluded ? excluded.afterCdf : null;
  const beforeUsd = excluded ? excluded.afterUsd : null;
  // A Sale INCREASES what the customer owes (positive = owes Faraj): 0 + 120 = +120. Same helper
  // and sign as foldCustomerBalance — never invented here.
  const effect = beforeCdf !== null && beforeUsd !== null ? computeCustomerSaleEffect(beforeCdf, beforeUsd, applied) : null;
  const afterCdf = effect ? effect.afterCdf : null;
  const afterUsd = effect ? effect.afterUsd : null;

  function validateLines(): string | null {
    for (const l of lines) {
      const hasName = l.productName.trim().length > 0;
      const hasQtyText = l.quantity.trim().length > 0;
      if (!hasName && !hasQtyText) continue;
      if (!hasName) return "Enter a product for every line item.";
      if (!hasQtyText || parseLineNum(l.quantity) <= 0) return "Quantity must be greater than 0 for every line item.";
    }
    if (!lines.some((l) => l.productName.trim() && parseLineNum(l.quantity) > 0)) return "Add at least one product line.";
    return null;
  }

  function reset() {
    setCustomerId(customers[0]?.id ?? ""); setDate(todayInZone(tz)); setReferenceNumber(""); setLineCurrency("CDF");
    setAmountCdf(""); setAmountUsd(""); setExchangeRate(""); setNotes("");
    setLines([{ ...EMPTY_SALE_LINE }]);
  }

  async function save() {
    setError(null);
    if (!customerId) { setError("Customer is required."); return; }
    const lineError = validateLines();
    if (lineError) { setError(lineError); return; }
    if (cdfVal <= 0 && usdVal <= 0) { setError("Enter a CDF amount, a USD amount, or both — at least one must be greater than zero."); return; }

    setSaving(true);
    try {
      const input = {
        customerId, date, referenceNumber, currency: lineCurrency, notes,
        exchangeRate: rateVal > 0 ? rateVal : undefined,
        amountCdf: cdfVal, amountUsd: usdVal,
        lines: lines.filter((l) => l.productName.trim() && parseLineNum(l.quantity) > 0).map((l) => ({ productId: l.productId || undefined, productName: l.productName.trim(), quantity: parseLineNum(l.quantity), unit: l.unit || undefined, unitPrice: parseLineNum(l.unitPrice) })),
      };
      const res = editing ? await updateCustomerSale({ id: sale.id, version: sale.version, ...input }) : await createCustomerSale(input);
      if (!res.ok) { setError(res.error ?? "Could not save sale."); return; }

      setOpen(false);
      if (!editing) reset();
      toast(editing ? "Sale updated" : "Sale recorded", referenceNumber || undefined);
      router.refresh();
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
        <button type="button" className="icon-btn" title="Edit sale" aria-label="Edit sale" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />New Sale</button>
      )}
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="finance" size={20} stroke={2} /><h3>{editing ? "Edit Sale" : "New Sale"}</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Customer</label>
                  <select className="field" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                    {customers.length === 0 && <option value="">No customers yet</option>}
                    {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Sale date</label>
                  <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
              </div>

              {/* CUSTOMER OUTSTANDING — always the canonical live balance, never a UI-only figure. */}
              {selectedCustomer && (
                <div className="notice" style={{ margin: "0 0 16px", flexDirection: "column", alignItems: "flex-start", gap: 4 }}>
                  <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                    <Icon name="info" className="ico" size={18} />
                    <div>Customer Outstanding: <b>${fmt(beforeUsd ?? 0, 2)}</b> · <b>{fmt(beforeCdf ?? 0)} FC</b></div>
                  </div>
                  {(!!selectedCustomer.openingCdf || !!selectedCustomer.openingUsd) && (
                    <div style={{ fontSize: 12, color: "var(--muted)", marginLeft: 26 }}>
                      Opening balance: ${fmt(selectedCustomer.openingUsd ?? 0)} · {fmt(selectedCustomer.openingCdf ?? 0)} FC
                    </div>
                  )}
                </div>
              )}

              <div className="field-row">
                <div className="fg"><label className="field-label">Invoice / Reference</label><input className="field" value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} /></div>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", margin: "0 0 6px" }}>
                <div className="choice-row">
                  <div className={`choice ${lineCurrency === "CDF" ? "sel" : ""}`} onClick={() => changeLineCurrency("CDF")}>Priced in CDF</div>
                  <div className={`choice ${lineCurrency === "USD" ? "sel" : ""}`} onClick={() => changeLineCurrency("USD")}>Priced in USD</div>
                </div>
              </div>
              <SaleProductLines
                lines={lines}
                onChange={updateLines}
                products={productList}
                onProductCreated={(p) => setProductList((prev) => [...prev, p])}
                canCreateProduct={canCreateProduct}
                currency={lineCurrency}
                exchangeRate={rateVal || null}
                onCurrencySuggested={editing ? undefined : (next, nextLines) => {
                  setLines(nextLines); setError(null); setLineCurrency(next);
                  const total = saleLineTotal(nextLines);
                  if (next === "CDF") { setAmountCdf(String(total)); setAmountUsd("0"); } else { setAmountUsd(String(total)); setAmountCdf("0"); }
                }}
              />

              {/* SALE AMOUNT — both currencies always visible, never a toggle that hides one
                  (§1). The line-priced side auto-syncs from the products above; the other side
                  is a genuinely independent amount, same as a Payment's own dual amounts. */}
              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "16px 0 6px", letterSpacing: ".04em" }}>
                SALE AMOUNT — auto-filled from products above in their own currency; enter the other currency too if this sale genuinely carries both
              </div>
              <div className="field-row" style={{ marginBottom: 10 }}>
                <div className="fg"><label className="field-label">Amount CDF</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => setAmountCdf(e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Amount USD</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} placeholder="0" /></div></div>
              </div>
              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} placeholder="e.g. 2900" /></div></div>
                <div />
              </div>

              {/* BALANCE AFTER SALE — live, client-side, via the SAME canonical
                  applyCurrencySettlementDirection the server uses; never saved just to preview. */}
              {selectedCustomer && (
                <div className="review-block" style={{ margin: "0 0 16px" }}>
                  <div className="review-line"><span className="rl">Balance After Sale (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>${fmt(afterUsd ?? 0, 2)}</span></div>
                  <div className="review-line"><span className="rl">Balance After Sale (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(afterCdf ?? 0)}</span></div>
                </div>
              )}

              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button>
              <div className="spacer" />
              <button type="button" className="btn btn-primary" disabled={saving || (cdfVal <= 0 && usdVal <= 0)} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Record Sale"}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
