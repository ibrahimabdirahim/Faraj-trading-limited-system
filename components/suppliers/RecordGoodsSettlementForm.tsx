"use client";
import { useEffect, useState } from "react";
import { supplierGoodsSettlementAccountSign } from "@/lib/accountSigns";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createSupplierGoodsSettlement, updateSupplierGoodsSettlement, getSupplierBalanceForSettlement, getCentralStockAvailabilityAction } from "@/app/actions";
import { centralStockLineIssue, centralStockLinesIssue, availableText } from "@/lib/centralStockLineCheck";
import { fmt, todayInZone } from "@/lib/format";
import { calculateLineTotal } from "@/lib/calc";
import { defaultCentralPriceIn, centralProductPrice } from "@/lib/productDefaultPrice";
import { convertOneWay } from "@/lib/currencySettlementMath";
import { applyCurrencySettlementDirection } from "@/lib/currencySettlementMath";
import { goodsReturnedValue, settlementEffectAmounts, additionalFromEffect, goodsSettlementError } from "@/lib/goodsSettlementTotals";
import SupplierSelect from "./SupplierSelect";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import DateFieldError from "@/components/shared/DateFieldError";

type Supplier = { id: string; name: string };
// Each line's financial value is Quantity × Unit Value — computed live here for display, but the
// server (app/actions.ts's settlementLineData) independently recalculates and stores the
// authoritative lineTotal; this component's total is never trusted as-is. Quantity and value are
// both required (same convention as Supplier Purchases' unitCost / Branch Dispatch's unitPrice).
// productName is always the source of truth, typed or picked — never required to match the
// Products table. productId is an optional link to a registered product, set only via
// ProductQuickEntry (search/select/quick-create); it never causes an inventory record to be
// created beyond that link. Optional (2026-09-08) — a settlement no longer needs any line items
// at all; when present, they're purely a descriptive "what goods was this" record and no longer
// determine the settlement's own financial effect (amountCdf/amountUsd below do that).
type SettlementLine = { productId: string | null; productName: string; quantity: string; value: string; autoFilled?: boolean };
type Settlement = {
  id: string; version: number; supplierId: string; date: string; currency: string; notes: string;
  amountCdf: number; amountUsd: number; exchangeRate: number | null;
  // true = amountCdf/amountUsd already INCLUDE the goods' value (saved under the 2026-09-27 rule);
  // false = a settlement saved earlier, where the lines were descriptive.
  goodsAccounted?: boolean;
  lines: { productId: string | null; productName: string; quantity: number; value: number }[];
};

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
// Preserves a leading "-" (unlike parseNum above, which strips signs — right for currency
// amounts, wrong for quantity, which must fail validation rather than silently become positive).
const parseQty = (s: string) => { const n = Number(s.replace(/[^0-9.-]/g, "")); return Number.isFinite(n) ? n : 0; };
const EMPTY_LINE: SettlementLine = { productId: null, productName: "", quantity: "", value: "" };

// A supplier takes physical goods instead of a cash payment (2026-09-27 redesign; branch removed the
// same day — a settlement is between the supplier and the company, never a branch). Layout: Supplier
// (+ current outstanding balance) → Date → Goods Settled (registered products, quantity, unit
// value in ONE goods currency — these goods leave Central Stock once approved) → Additional Amount
// Settled (optional CDF and/or USD on top of the goods) + Exchange Rate → Settlement Summary
// (goods value + additional = the reduction to the supplier's balance, and the resulting balances).
// With no goods listed it is a plain cash-style settlement and the amounts are required, as before.
// The totals shown here come from the same lib/goodsSettlementTotals helpers the server uses; the
// server recomputes them and never trusts these numbers.
// Additional amounts shown when re-opening a saved settlement: whatever its stored effect holds
// beyond the goods' own value.
function initialAdditional(s?: Settlement): { cdf: string; usd: string } {
  if (!s) return { cdf: "", usd: "" };
  const goods = goodsReturnedValue(s.lines.map((l) => ({ quantity: l.quantity, unitCost: l.value })));
  const a = s.lines.length > 0
    ? additionalFromEffect(s.amountCdf, s.amountUsd, goods, s.currency === "USD" ? "USD" : "CDF")
    : { additionalCdf: s.amountCdf, additionalUsd: s.amountUsd };
  return { cdf: a.additionalCdf ? String(a.additionalCdf) : "", usd: a.additionalUsd ? String(a.additionalUsd) : "" };
}

export default function RecordGoodsSettlementForm({ suppliers, settlement, products = [], canCreateProduct = false, tz }: {
  suppliers: Supplier[]; settlement?: Settlement; products?: ProductOption[]; canCreateProduct?: boolean; tz: string;
}) {
  const router = useRouter();
  const editing = !!settlement;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState(settlement?.supplierId ?? suppliers[0]?.id ?? "");
  const [date, setDate] = useState(settlement?.date ?? todayInZone(tz));
  const [amountCdf, setAmountCdf] = useState(() => initialAdditional(settlement).cdf);
  const [amountUsd, setAmountUsd] = useState(() => initialAdditional(settlement).usd);
  const [exchangeRate, setExchangeRate] = useState(settlement?.exchangeRate ? String(settlement.exchangeRate) : "");
  const [notes, setNotes] = useState(settlement?.notes ?? "");
  // The goods currency — the currency the unit values (and so the goods' value) are entered in;
  // independent of the additional amounts above, which can be CDF, USD or both.
  const [lineCurrency, setLineCurrency] = useState(settlement?.currency ?? "CDF");
  const [lines, setLines] = useState<SettlementLine[]>(
    settlement?.lines.length ? settlement.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: String(l.quantity), value: String(l.value) })) : [{ ...EMPTY_LINE }]
  );
  // Own copy of the product catalogue, seeded from the `products` prop, so a product quick-
  // created in one line row is immediately selectable in every other row without a page refetch.
  const [productList, setProductList] = useState<ProductOption[]>(products);
  // Keyed by the supplierId it was fetched for, so a stale response can never be shown once the
  // user has already switched to a different supplier (the derived `balance`/`balanceLoading`
  // below discard it instead of a dedicated loading flag — same idiom as NewExpenseForm's
  // `loading` derivation, to avoid setting state synchronously inside the effect body).
  const [balanceData, setBalanceData] = useState<{ supplierId: string; balanceCdf: number; balanceUsd: number; currentRate: number | null } | null>(null);

  // CENTRAL STOCK AVAILABILITY (2026-10-07) — see RecordBranchDispatchForm's identical block: the
  // canonical per-product figure, so each line shows "Available: N" and an exact shortfall before
  // submitting. The server enforces the same rule inside its locked transaction.
  const [central, setCentral] = useState<Record<string, number> | null>(null);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getCentralStockAvailabilityAction().then((m) => { if (!cancelled) setCentral(m); }).catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [open]);
  const stockLines = lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: parseQty(l.quantity) }));
  const stockIssue = centralStockLinesIssue(stockLines, central);

  useEffect(() => {
    if (!open || !supplierId) return;
    let cancelled = false;
    getSupplierBalanceForSettlement(supplierId)
      .then((b) => {
        if (cancelled) return;
        setBalanceData({ supplierId, ...b });
        // Prefill only — a convenience default from the company-wide exchange rate timeline,
        // never forced. Only applies once, when no rate has been typed/loaded yet (editing an
        // existing settlement keeps ITS OWN snapshotted rate, never silently replaced) — same
        // rule RecordBranchPaymentForm's own rate prefill follows.
        if (!editing && !exchangeRate && b.currentRate) setExchangeRate(String(b.currentRate));
      })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, supplierId]);

  const balance = balanceData?.supplierId === supplierId ? balanceData : null;
  const balanceLoading = open && !!supplierId && !balance;
  const cdfVal = parseNum(amountCdf), usdVal = parseNum(amountUsd), rateVal = parseNum(exchangeRate);

  const validLines = lines.filter((l) => l.productId && l.productName.trim() && parseQty(l.quantity) > 0 && parseNum(l.value) > 0);
  const goodsCurrency: "CDF" | "USD" = lineCurrency === "USD" ? "USD" : "CDF";
  // Goods Value = Σ quantity × unit value — the SAME helper the server calls, so this preview is
  // exactly what gets saved (the server recomputes it and never trusts this number).
  const goodsValue = goodsReturnedValue(validLines.map((l) => ({ quantity: parseQty(l.quantity), unitCost: parseNum(l.value) })));
  const hasGoods = validLines.length > 0;
  // The settlement's effect: the goods' value (in the goods currency) + the additional amounts.
  // With no goods it is just the amounts typed — a plain cash-style settlement.
  const effectAmounts = hasGoods ? settlementEffectAmounts(goodsValue, goodsCurrency, cdfVal, usdVal) : { amountCdf: cdfVal, amountUsd: usdVal };
  // Both amounts are real portions of the SAME settlement, each also converting into the other
  // currency via the shared rate — see applyCurrencySettlementDirection's "both" comment.
  // Degrades correctly to a single-currency dual effect when either amount is 0.
  const applied = applyCurrencySettlementDirection(effectAmounts.amountCdf, effectAmounts.amountUsd, "both", rateVal || null);
  // A settlement reduces what we owe — negative = owed, so this ADDS (moves the balance back
  // toward/through zero). The current outstanding balance is informational only; a settlement is
  // never capped by it, so settling more than what's owed simply produces a positive new balance.
  const afterCdf = balance ? balance.balanceCdf + supplierGoodsSettlementAccountSign() * applied.cdf : null;
  const afterUsd = balance ? balance.balanceUsd + supplierGoodsSettlementAccountSign() * applied.usd : null;

  function reset() {
    setSupplierId(suppliers[0]?.id ?? ""); setDate(todayInZone(tz)); setAmountCdf(""); setAmountUsd(""); setExchangeRate("");
    setNotes(""); setLineCurrency("CDF"); setLines([{ ...EMPTY_LINE }]);
    setError(null);
  }

  // Switching the goods currency re-expresses every typed Unit Value in the new currency through
  // the SAME convertOneWay rule the Purchase and Goods Dispatch forms use (2026-10-07) — the real
  // value is preserved, only its currency changes; nothing to convert by (no rate) → values stay
  // as typed for the user to re-enter. Only the live draft is touched, never a saved settlement.
  function handleCurrencyChange(newCurrency: string) {
    if (newCurrency === lineCurrency) return;
    if (rateVal > 0) {
      setLines(lines.map((l) => {
        const n = parseNum(l.value);
        if (n <= 0) return l;
        const converted = convertOneWay(n, lineCurrency as "CDF" | "USD", rateVal);
        return converted != null ? { ...l, value: String(newCurrency === "USD" ? Math.round(converted * 100) / 100 : Math.round(converted)), autoFilled: false } : l;
      }));
    }
    setLineCurrency(newCurrency); setError(null);
  }

  // A row counts as "started" the moment any field has content — a fully blank trailing row
  // (the ever-present "type here to add another") is never an error. Every started row must be a
  // registered product: its quantity leaves Central Stock on approval.
  function validateLines(): string | null {
    for (const l of lines) {
      const hasName = l.productName.trim().length > 0;
      const hasQtyText = l.quantity.trim().length > 0;
      const hasValueText = l.value.trim().length > 0;
      if (!hasName && !hasQtyText && !hasValueText) continue;
      if (!l.productId) return "Choose every product from the product list — the settled goods leave Central Stock.";
      if (!hasQtyText || parseQty(l.quantity) <= 0) return "Quantity must be greater than zero for every product.";
      if (!hasValueText || parseNum(l.value) <= 0) return "Unit value must be greater than zero for every product.";
    }
    // Central Stock availability — the same rule the server enforces (checkCentralStockAvailability).
    return centralStockLinesIssue(stockLines, central);
  }

  async function save() {
    setError(null);
    if (!supplierId) { setError("Supplier is required."); return; }
    const lineError = validateLines();
    if (lineError) { setError(lineError); return; }
    const problem = goodsSettlementError({ goodsValue, hasLines: hasGoods, additionalCdf: cdfVal, additionalUsd: usdVal, rate: rateVal || null, goodsLabel: "goods taken" });
    if (problem) { setError(problem); return; }
    setSaving(true);
    try {
      const input = {
        supplierId, date, currency: lineCurrency, notes,
        amountCdf: cdfVal, amountUsd: usdVal, exchangeRate: rateVal,
        // amountCdf/amountUsd are the ADDITIONAL amounts only — the server adds the goods' value.
        lines: validLines.map((l) => ({ productId: l.productId || undefined, productName: l.productName.trim(), quantity: parseQty(l.quantity), value: parseNum(l.value) })),
      };
      const res = editing ? await updateSupplierGoodsSettlement({ id: settlement.id, version: settlement.version, ...input }) : await createSupplierGoodsSettlement(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Settlement updated" : "Settlement created as draft", "Submit it for approval when ready");
        router.refresh();
      } else setError(res.error ?? "Could not save settlement.");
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
        <button className="icon-btn" title="Edit settlement" aria-label="Edit settlement" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      ) : (
        <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Goods Settlement</button>
      )}
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>{editing ? "Edit Goods Settlement" : "Goods Settlement"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <label className="field-label">Supplier</label>
              <SupplierSelect suppliers={suppliers} value={supplierId} onChange={setSupplierId} placeholder="No suppliers yet" />

              <div style={{ marginTop: 10, marginBottom: 4 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".04em", marginBottom: 6 }}>CURRENT OUTSTANDING BALANCE</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
                    <div style={{ fontSize: 10.5, color: "var(--muted)" }}>CDF</div>
                    <div className="num" style={{ fontSize: 15, fontWeight: 700 }}>
                      {balanceLoading ? "…" : balance ? fmt(balance.balanceCdf) : "—"}
                    </div>
                  </div>
                  <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
                    <div style={{ fontSize: 10.5, color: "var(--muted)" }}>USD</div>
                    <div className="num" style={{ fontSize: 15, fontWeight: 700 }}>
                      {balanceLoading ? "…" : balance ? `$${fmt(balance.balanceUsd, 2)}` : "—"}
                    </div>
                  </div>
                </div>
              </div>

              {/* No branch (2026-09-27): a Goods Settlement is between the supplier and the company —
                  approved goods leave Central Stock only. */}
              <div className="field-row" style={{ marginTop: 14 }}>
                <div className="fg" style={{ maxWidth: 180 }}><label className="field-label">Date</label>
                  <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
                <div className="fg">
                  <div className="notice" style={{ margin: "22px 0 0" }}><Icon name="info" className="ico" size={16} />
                    <div>Settled with the selected supplier. Once approved, the goods are deducted from <b>Central Stock</b> and the supplier&apos;s balance is updated — no branch stock or balance, and no Available Cash or Cash Flow, is affected.</div></div>
                </div>
              </div>

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginTop: 14, marginBottom: 6, letterSpacing: ".04em" }}>
                GOODS SETTLED — leave Central Stock once this settlement is approved
              </div>
                  <div className="field-row">
                    <div className="fg" style={{ maxWidth: 130 }}><label className="field-label">Goods Currency</label>
                      <select className="field" value={lineCurrency} onChange={(e) => handleCurrencyChange(e.target.value)}><option>CDF</option><option>USD</option></select></div>
                  </div>
                  {/* The Purchase form's own product table (txf-table) and column widths: # · Product · Qty · Unit Value · Total · remove. */}
                  <div style={{ marginTop: 4 }}>
                    <div className="card table-wrap txf-table-wrap">
                    <table className="txf-table txf-table-sm">
                      <thead><tr><th style={{ width: 30 }}>#</th><th>Product</th><th className="num" style={{ width: 90 }}>Qty</th><th className="num" style={{ width: 160 }}>Unit Value ({lineCurrency})</th><th className="num" style={{ width: 110 }}>Total</th><th style={{ width: 36 }}></th></tr></thead>
                      <tbody>
                      {lines.map((l, i) => {
                        const rowTotal = calculateLineTotal(parseQty(l.quantity), parseNum(l.value));
                        return (
                        <tr key={i}>
                          <td className="t-sub">{i + 1}</td>
                          <td style={{ minWidth: 200 }}>
                          <ProductQuickEntry
                            products={productList}
                            value={{ productId: l.productId, productName: l.productName }}
                            onChange={(v) => {
                              // Auto-fill from the CURRENT CENTRAL STOCK PRICE (owner rule,
                              // 2026-10-08): the goods the supplier takes leave Central Stock, so
                              // the default unit value is what Central carries them at right now
                              // (centralUnitCost/centralCostCurrency, getCentralStockPrices) —
                              // never the last purchase price or Product.baseCost; no costed
                              // Central history = no default. Same convention Branch Goods
                              // Dispatch, Customer Sale and Branch Goods Settlement use. Only ever
                              // runs when the product SELECTION changes, never on every keystroke —
                              // the user can always override the value afterward by typing over it.
                              const product = v.productId ? productList.find((p) => p.id === v.productId) : undefined;
                              const central = centralProductPrice(product);
                              const savedPrice = central?.amount;
                              const savedCurrency = central?.currency;
                              // Goods Currency is auto-populated too, but ONLY the first time a
                              // product is picked in a brand-new, otherwise still-blank settlement
                              // — once any other line has real content, the settlement's own
                              // goods currency is already established and must never be silently
                              // changed out from under it (mirrors RecordBranchDispatchForm's
                              // identical rule for its own dispatch currency).
                              const otherRowsBlank = lines.every((x, j) => j === i || (!x.productName.trim() && !x.quantity.trim() && !x.value.trim()));
                              const effectiveCurrency = !editing && otherRowsBlank && savedCurrency ? savedCurrency : lineCurrency;
                              if (effectiveCurrency !== lineCurrency) setLineCurrency(effectiveCurrency);
                              // A product saved in the other currency is EXPRESSED in the goods
                              // currency at this form's own rate (defaultUnitPriceIn, 2026-10-07);
                              // with no rate the field is left for manual entry.
                              const price = savedPrice && savedPrice > 0 ? defaultCentralPriceIn(product, effectiveCurrency as "CDF" | "USD", rateVal) : null;
                              setLines(lines.map((x, j) => j === i ? {
                                ...x, productId: v.productId, productName: v.productName,
                                value: price != null ? String(price) : "",
                                autoFilled: price != null,
                              } : x));
                              setError(null);
                            }}
                            onProductCreated={(p) => setProductList((prev) => [...prev, p])}
                            canCreateProduct={canCreateProduct}
                            placeholder="e.g. Bunga, Cement, Diesel…"
                          />
                          {(() => {
                            const unit = l.productId ? productList.find((p) => p.id === l.productId)?.unit : undefined;
                            const issue = centralStockLineIssue(stockLines[i], stockLines, central, unit);
                            if (issue) return <div className="central-stock-hint is-short" role="alert">{issue}</div>;
                            if (l.productId) return <div className="central-stock-hint">{availableText(central?.[l.productId], unit)}</div>;
                            return null;
                          })()}
                          </td>
                          <td className="num"><input className="field num" placeholder="0" aria-label="Quantity" value={l.quantity} onChange={(e) => { setLines(lines.map((x, j) => j === i ? { ...x, quantity: e.target.value } : x)); setError(null); }} /></td>
                          <td className="num">
                            <div className="cur-input">
                              <span className="pre">{lineCurrency === "USD" ? "$" : "FC"}</span>
                              <input className="num" inputMode="numeric" style={{ textAlign: "right" }} value={l.value} onChange={(e) => { setLines(lines.map((x, j) => j === i ? { ...x, value: e.target.value, autoFilled: false } : x)); setError(null); }} placeholder="0" />
                            </div>
                            <UnitValueEquivalent amount={parseNum(l.value)} currency={lineCurrency as "CDF" | "USD"} rate={rateVal} />
                            {l.autoFilled && <div className="txf-cell-note">Auto-filled from Central Stock price</div>}
                          </td>
                          <td className="num" title="Quantity × Unit Value — calculated, not editable">{rowTotal > 0 ? fmt(rowTotal) : "—"}</td>
                          <td><button type="button" className="rm-line" aria-label="Remove product" onClick={() => { setLines(lines.filter((_, j) => j !== i)); setError(null); }}><Icon name="x" size={15} /></button></td>
                        </tr>
                        );
                      })}
                      </tbody>
                    </table>
                    </div>
                    <button className="add-line" onClick={() => setLines([...lines, { ...EMPTY_LINE }])}><Icon name="plus" size={15} stroke={2.2} />Add Product</button>
                  </div>
              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginTop: 14, marginBottom: 6, letterSpacing: ".04em" }}>
                {hasGoods ? "ADDITIONAL AMOUNT SETTLED (optional) — on top of the goods, CDF, USD, or both" : "AMOUNT SETTLED — enter CDF, USD, or both in the same settlement"}
              </div>
              <div className="field-row" style={{ marginBottom: 10 }}>
                <div className="fg"><label className="field-label">{hasGoods ? "Additional Amount (CDF)" : "Amount Settled (CDF)"}</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => { setAmountCdf(e.target.value); setError(null); }} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">{hasGoods ? "Additional Amount (USD)" : "Amount Settled (USD)"}</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => { setAmountUsd(e.target.value); setError(null); }} placeholder="0" /></div></div>
              </div>
              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => { setExchangeRate(e.target.value); setError(null); }} placeholder="e.g. 2900" /></div></div>
                <div />
              </div>

              {/* Settlement summary — goods value + additional amount = the reduction to the supplier's
                  balance. Both currencies' effects are shown live, always — never hidden, never
                  combined into a single blended number. A settlement greater than the outstanding
                  balance is always allowed — the projected balance can and should go positive to
                  show that clearly (see foldOpeningBalance's own sign-convention comment). */}
              {(hasGoods || cdfVal > 0 || usdVal > 0) && (
                <div className="review-block" style={{ margin: "0 0 16px" }}>
                  {hasGoods && <div className="review-line"><span className="rl">Goods Settled Value</span><span className="rv num">{fmt(goodsValue, goodsCurrency === "USD" ? 2 : 0)} {goodsCurrency}</span></div>}
                  {hasGoods && (cdfVal > 0 || usdVal > 0) && <div className="review-line"><span className="rl">Additional Amount</span><span className="rv num">{[cdfVal > 0 ? `${fmt(cdfVal)} FC` : "", usdVal > 0 ? `$${fmt(usdVal, 2)}` : ""].filter(Boolean).join(" + ")}</span></div>}
                  {effectAmounts.amountCdf > 0 && <div className="review-line"><span className="rl" style={{ fontWeight: 700 }}>Total Reduction (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(effectAmounts.amountCdf)}</span></div>}
                  {effectAmounts.amountUsd > 0 && <div className="review-line"><span className="rl" style={{ fontWeight: 700 }}>Total Reduction (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>${fmt(effectAmounts.amountUsd, 2)}</span></div>}
                  {balance && rateVal > 0 && (
                    <>
                      <div className="review-line"><span className="rl">New Outstanding Balance (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(afterCdf ?? 0)}</span></div>
                      <div className="review-line"><span className="rl">New Outstanding Balance (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>${fmt(afterUsd ?? 0, 2)}</span></div>
                    </>
                  )}
                </div>
              )}

              <label className="field-label" style={{ marginTop: 14 }}>Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving || !!stockIssue} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Save as draft"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
