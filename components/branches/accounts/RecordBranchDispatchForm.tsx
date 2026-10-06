"use client";
import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createBranchGoodsDispatch, updateBranchGoodsDispatch, getBranchGoodsBalanceForForm, getCentralStockAvailabilityAction } from "@/app/actions";
import { centralStockLineIssue, centralStockLinesIssue, availableText } from "@/lib/centralStockLineCheck";
import { fmt, fmtDate, todayInZone } from "@/lib/format";
import { calculateLineTotal } from "@/lib/calc";
import { defaultUnitPriceIn } from "@/lib/productDefaultPrice";
import { convertOneWay, applyCurrencySettlementDirection, computeBranchDispatchEffect } from "@/lib/currencySettlementMath";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import DateFieldError from "@/components/shared/DateFieldError";

type Branch = { id: string; name: string };
// Each line's financial value is Quantity × Unit Price — computed live here for display, but the
// server (app/actions.ts's branchDispatchLineData) independently recalculates and stores the
// authoritative lineTotal; this component's total is never trusted as-is. productName is always
// the source of truth, typed or picked — never required to match the Products table. productId
// is an optional link to a registered product, set only via ProductQuickEntry (search/select/
// quick-create); it never causes a Product/inventory record to be created beyond that link.
// autoFilled is purely a UI hint ("Auto-filled from product saved price") — it never changes what
// gets saved. Set the moment a product with a saved price (its own most recent, non-voided
// Supplier Purchase price — ProductOption.lastPurchasePrice/lastPurchaseCurrency — falling back
// to Product.baseCost only if it's never been purchased; see that type's own comment) is
// selected, in the SAME currency as this dispatch line — never silently converted; cleared the
// instant the user types into the price field themselves, so overriding it is always possible and
// never fights the hint. The saved price itself is never written back to — this dispatch line
// stores its own independent unitPrice/lineTotal snapshot (see branchDispatchLineData in
// app/actions.ts), exactly like every other line-item price in this app, and historical dispatch
// lines already saved keep their own original value forever regardless of what a product's
// saved price later becomes.
type DispatchLine = { productId: string | null; productName: string; quantity: string; unitPrice: string; autoFilled: boolean };
type Dispatch = {
  id: string; version: number; branchId: string; date: string; currency: string; notes: string;
  exchangeRate: number | null;
  lines: { productId: string | null; productName: string; quantity: number; unitPrice: number }[];
};

// Daily Report Step 2 ("Stock In") renders THIS SAME component with `embedded` set — same fields,
// same validation, same totals/balance math, same createBranchGoodsDispatch/
// updateBranchGoodsDispatch. The only differences are the ones the wizard forces: no own modal or
// trigger, no own Cancel/Save buttons (the wizard's Continue calls submit() through the ref), and
// Branch/Date are locked to the report's own Step 1 values so the two can never diverge.
export type DispatchSummary = {
  id: string; currency: string; totalValue: number; convertedTotal: number | null; notes: string;
  balanceAfterCdf: number | null; balanceAfterUsd: number | null;
  lines: { productName: string; quantity: number; unitPrice: number; total: number }[];
};
export type EmbeddedDispatch = {
  branchId: string; date: string;
  // null = nothing recorded (every row left blank) — a valid "no goods today".
  onSaved: (summary: DispatchSummary | null) => void;
};
export type DispatchFormHandle = { submit: () => Promise<boolean> };

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
// Preserves a leading "-" (unlike parseNum above, which strips signs — right for currency
// amounts, wrong for quantity, which must fail validation rather than silently become positive).
const parseQty = (s: string) => { const n = Number(s.replace(/[^0-9.-]/g, "")); return Number.isFinite(n) ? n : 0; };
const EMPTY_LINE: DispatchLine = { productId: null, productName: "", quantity: "", unitPrice: "", autoFilled: false };

// Goods sent from Central (Head Office) Stock to a branch — a financial commitment the branch
// now owes for. There is no warehouse to choose (2026-09-07 — see getCentralBranch's own comment
// in lib/distribution.ts): every dispatch always draws from the one canonical Central Stock
// location, resolved server-side. Each line's value is Quantity × Unit Price, calculated live
// for display as the user types (pure local state, no request per keystroke) — the server
// independently recalculates and stores the authoritative total on submit. Deliberately never
// touches Branch Goods Outstanding — see BranchGoodsDispatchLine's schema comment.
const RecordBranchDispatchForm = forwardRef<DispatchFormHandle, {
  branches: Branch[]; dispatch?: Dispatch | null; products?: ProductOption[]; canCreateProduct?: boolean; tz: string; embedded?: EmbeddedDispatch;
  // Branch Manager "Receive Goods" (2026-10-01): the dashboard tile lands on the page with ?new=1 and
  // this SAME form opens at once — no second click. Nothing else about the form changes.
  autoOpen?: boolean;
}>(function RecordBranchDispatchForm({ branches, dispatch, products = [], canCreateProduct = false, tz, embedded, autoOpen = false }, ref) {
  const router = useRouter();
  // Embedded: the dispatch this wizard session already saved (or reopened) — a second Continue
  // updates THAT record, never creates another.
  const [saved, setSaved] = useState<{ id: string; version: number; key: string } | null>(dispatch && embedded ? { id: dispatch.id, version: dispatch.version, key: "" } : null);
  const editing = embedded ? !!saved : !!dispatch;
  // `autoOpen` seeds the initial state (the page derives it from its own URL, so it never changes
  // during the component's life) — opening at mount, no effect needed.
  const [modalOpen, setOpen] = useState(autoOpen && !embedded);
  const open = embedded ? true : modalOpen;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ownBranchId, setBranchId] = useState(dispatch?.branchId ?? branches[0]?.id ?? "");
  const [ownDate, setDate] = useState(dispatch?.date ?? todayInZone(tz));
  const branchId = embedded ? embedded.branchId : ownBranchId;
  const date = embedded ? embedded.date : ownDate;
  const [currency, setCurrency] = useState(dispatch?.currency ?? "CDF");
  // Purely informational (2026-09-03) — never affects totalValue/currency or Branch Goods
  // Outstanding, which stay derived from those two exactly as before (see
  // validateBranchDispatchInput in app/actions.ts).
  const [exchangeRate, setExchangeRate] = useState(dispatch?.exchangeRate ? String(dispatch.exchangeRate) : "");
  const [notes, setNotes] = useState(dispatch?.notes ?? "");
  const [lines, setLines] = useState<DispatchLine[]>(
    // Editing an existing dispatch seeds its own already-saved historical prices — never shown
    // as "auto-filled" (that hint only means "this session just pulled it from the product's
    // current saved price", not "this is what the product happens to cost today").
    dispatch?.lines.length ? dispatch.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: String(l.quantity), unitPrice: String(l.unitPrice), autoFilled: false })) : [{ ...EMPTY_LINE }]
  );
  // Own copy of the product catalogue, seeded from the `products` prop, so a product quick-
  // created in one line row is immediately selectable in every other row without a page refetch.
  const [productList, setProductList] = useState<ProductOption[]>(products);
  const [balanceData, setBalanceData] = useState<{ branchId: string; balanceCdf: number; balanceUsd: number } | null>(null);
  // CENTRAL STOCK AVAILABILITY (2026-10-07): the canonical per-product Central Stock quantity,
  // fetched when the form opens (and again after a save), so each line can show "Available: N"
  // and an exact shortfall before submitting. The server enforces the same rule inside its
  // locked transaction — this is the courtesy, never the protection.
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
    if (!open || !branchId) return;
    let cancelled = false;
    getBranchGoodsBalanceForForm(branchId)
      .then((b) => {
        if (cancelled) return;
        setBalanceData({ branchId, balanceCdf: b.balanceCdf, balanceUsd: b.balanceUsd });
        // Prefill only — a convenience default from the company-wide exchange rate timeline,
        // never forced. Only applies once, when no rate has been typed/loaded yet (editing an
        // existing dispatch keeps ITS OWN snapshotted rate, never silently replaced) — same rule
        // RecordBranchPaymentForm's own rate prefill follows.
        if (!editing && !exchangeRate && b.currentRate) setExchangeRate(String(b.currentRate));
      })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, branchId]);

  const balance = balanceData?.branchId === branchId ? balanceData : null;
  const balanceLoading = open && !!branchId && !balance;

  const validLines = lines.filter((l) => l.productName.trim() && parseQty(l.quantity) > 0 && parseNum(l.unitPrice) > 0);
  // Goods Dispatched Total = SUM(quantity × unitPrice) — live preview only; the server
  // independently recomputes and stores the authoritative total, never trusting this value.
  const totalValue = validLines.reduce((a, l) => a + calculateLineTotal(parseQty(l.quantity), parseNum(l.unitPrice)), 0);
  const rateNum = parseNum(exchangeRate);
  // Goods Dispatched INCREASES what the branch owes (positive = owes Faraj) — in BOTH currencies:
  // the dispatch's own native amount adds to its own currency, AND its converted equivalent (via
  // the rate entered above) adds to the OTHER currency too — exactly how foldBranchGoodsBalance
  // folds every approved dispatch. No rate entered yet = no cross-currency effect, so the other
  // currency simply carries the current balance forward until a rate is typed. Both starting
  // points come from the same canonical `balance` object (getBranchGoodsBalanceForForm →
  // getBranchGoodsBalanceOnly → foldBranchGoodsBalance) — never a second formula.
  const dispatchApplied = applyCurrencySettlementDirection(currency === "CDF" ? totalValue : 0, currency === "USD" ? totalValue : 0, "both", rateNum || null);
  // ALWAYS the real signed figure — positive = the branch owes Faraj, negative = Faraj owes the
  // branch, zero = settled — exactly matching foldBranchGoodsBalance and the Branch Statement.
  const dispatchEffect = balance ? computeBranchDispatchEffect(balance.balanceCdf, balance.balanceUsd, dispatchApplied) : null;
  const balanceAfterCdf = dispatchEffect ? dispatchEffect.afterCdf : null;
  const balanceAfterUsd = dispatchEffect ? dispatchEffect.afterUsd : null;
  // Purely informational — never feeds balanceAfterCdf/balanceAfterUsd/totalValue above.
  const convertedTotal = totalValue > 0 ? convertOneWay(totalValue, currency as "CDF" | "USD", rateNum || null) : null;

  function reset() {
    setBranchId(branches[0]?.id ?? ""); setDate(todayInZone(tz)); setCurrency("CDF"); setExchangeRate(""); setNotes(""); setLines([{ ...EMPTY_LINE }]);
    setError(null);
  }

  // 2026-09-20 "Goods Dispatch and Supplier Purchases must show prices in selected currency" —
  // switching currency now reconverts every already-typed Unit Price using the SAME
  // exchange-rate utility (convertOneWay) the rest of this form already relies on, so the real
  // value is preserved and just re-expressed in the new currency — never a new FX formula. This
  // only ever touches the live in-progress draft; a saved dispatch keeps its own stored currency/
  // exchangeRate/unitPrice forever, exactly as before. Silently does nothing if no exchange rate
  // is entered yet — there's nothing safe to convert by.
  function handleCurrencyChange(newCurrency: string) {
    if (newCurrency === currency) return;
    if (rateNum > 0) {
      setLines(lines.map((l) => {
        const n = parseNum(l.unitPrice);
        if (n <= 0) return l;
        const converted = convertOneWay(n, currency as "CDF" | "USD", rateNum);
        return converted != null ? { ...l, unitPrice: String(converted) } : l;
      }));
    }
    setCurrency(newCurrency);
  }

  // A row counts as "started" the moment either field has content — a fully blank trailing row
  // (the ever-present "type here to add another") is never an error. No product lookup here at
  // all — productName is free text, never checked against the Products table.
  function validateLines(): string | null {
    for (const l of lines) {
      const hasName = l.productName.trim().length > 0;
      const hasQtyText = l.quantity.trim().length > 0;
      const hasPriceText = l.unitPrice.trim().length > 0;
      if (!hasName && !hasQtyText && !hasPriceText) continue;
      if (!hasName) return "Enter a product or description for every row.";
      if (!hasQtyText || parseQty(l.quantity) <= 0) return "Quantity must be greater than zero for every product.";
      if (!hasPriceText || parseNum(l.unitPrice) <= 0) return "Unit price must be greater than zero for every product.";
    }
    // Central Stock availability — the same rule the server enforces (checkCentralStockAvailability).
    return centralStockLinesIssue(stockLines, central);
  }

  // Returns true once the dispatch is safely recorded (or, embedded only, there was nothing to
  // record). One code path for both the standalone "Save as draft" button and the wizard's Continue.
  async function save(): Promise<boolean> {
    setError(null);
    if (saving) return false;
    const untouched = lines.every((l) => !l.productName.trim() && !l.quantity.trim() && !l.unitPrice.trim());
    if (embedded && !saved && untouched) { embedded.onSaved(null); return true; }
    if (!branchId) { setError("Branch is required."); return false; }
    const lineError = validateLines();
    if (lineError) { setError(lineError); return false; }
    if (validLines.length === 0) { setError("Add at least one product."); return false; }
    const input = {
      branchId, date, currency, notes,
      exchangeRate: rateNum > 0 ? rateNum : undefined,
      lines: validLines.map((l) => ({ productId: l.productId || undefined, productName: l.productName.trim(), quantity: parseQty(l.quantity), unitPrice: parseNum(l.unitPrice) })),
    };
    const summaryOf = (id: string): DispatchSummary => ({
      id, currency, totalValue, convertedTotal, notes, balanceAfterCdf, balanceAfterUsd,
      lines: input.lines.map((l) => ({ productName: l.productName, quantity: l.quantity, unitPrice: l.unitPrice, total: calculateLineTotal(l.quantity, l.unitPrice) })),
    });
    const key = JSON.stringify(input);
    // Back then Continue with nothing changed — already saved, no second write.
    if (embedded && saved && saved.key === key) { embedded.onSaved(summaryOf(saved.id)); return true; }
    const target = embedded ? saved : dispatch;
    setSaving(true);
    try {
      const res = target ? await updateBranchGoodsDispatch({ id: target.id, version: target.version, ...input }) : await createBranchGoodsDispatch(input);
      if (res.ok) {
        if (embedded) {
          const id = "id" in res && res.id ? res.id : target!.id;
          // updateBranchGoodsDispatch bumps version by exactly 1 per successful claim.
          setSaved({ id, version: target ? target.version + 1 : 1, key });
          embedded.onSaved(summaryOf(id));
          router.refresh();
          return true;
        }
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Dispatch updated" : "Dispatch created as draft", "Submit it for approval when ready");
        router.refresh();
        return true;
      }
      setError(res.error ?? "Could not save dispatch.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) { reloadForStaleAction(); return false; }
      setError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
    return false;
  }

  useImperativeHandle(ref, () => ({ submit: save }));

  const title = <><Icon name="truck" size={20} stroke={2} /><h3>{editing && !embedded ? "Edit Goods Dispatch" : "Goods Dispatched"}</h3></>;

  // The form itself — rendered unchanged in both places.
  const body = (
    <>
              <section className="ws-section">
              <div className="ws-section-head"><span className="ws-section-ico tone-good"><Icon name="branch" size={18} /></span><div><h4>Branch &amp; Date</h4><p>Destination branch, business date and the dispatch currency</p></div></div>
              <div className="field-row">
                <div className="fg" style={{ flex: 1.4 }}><label className="field-label">Branch</label>
                  <select className="field" value={branchId} disabled={!!embedded || branches.length <= 1} onChange={(e) => setBranchId(e.target.value)}>
                    {branches.length === 0 && <option value="">No branches available</option>}
                    {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
                <div className="fg" style={{ maxWidth: 150 }}><label className="field-label">Date</label>
                  <input type="date" className="field num" value={date} max={todayInZone(tz)} disabled={!!embedded} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
                <div className="fg" style={{ maxWidth: 110 }}><label className="field-label">Currency</label>
                  <select className="field" value={currency} onChange={(e) => handleCurrencyChange(e.target.value)}><option>CDF</option><option>USD</option></select></div>
              </div>
              </section>

              {/* Same canonical values as before (getBranchGoodsBalanceForForm), in the design system's
                  financial band — "…" while loading, "—" when unavailable, never a fabricated 0. */}
              <section className="ws-balance">
                <div className="ws-section-head"><span className="ws-section-ico tone-warn"><Icon name="coins" size={18} /></span><div><h4>CURRENT OUTSTANDING BALANCE</h4><p>Current outstanding balance for this branch (before this dispatch)</p></div></div>
                <div className="ws-tile"><span>CDF</span><b className="num">{balanceLoading ? "…" : balance ? fmt(balance.balanceCdf) : "—"}</b></div>
                <div className="ws-tile"><span>USD</span><b className="num">{balanceLoading ? "…" : balance ? `$${fmt(balance.balanceUsd, 2)}` : "—"}</b></div>
              </section>

              <section className="ws-section">
              <div className="ws-section-head"><span className="ws-section-ico tone-info"><Icon name="inventory" size={18} /></span><div><h4>Products</h4><p>Product / Description · Qty · Unit Price · Total</p></div></div>
              <div style={{ marginTop: 4 }}>
                <div className="bd-line-row bd-line-head">
                  <div>PRODUCT / DESCRIPTION</div><div>QTY</div><div>UNIT PRICE ({currency})</div><div>TOTAL</div><div />
                </div>
                <div className="bd-line-rows-scroll">
                  {lines.map((l, i) => {
                    const rowTotal = calculateLineTotal(parseQty(l.quantity), parseNum(l.unitPrice));
                    return (
                      <div key={i} className="bd-line-row">
                        <div>
                        <ProductQuickEntry
                          products={productList}
                          value={{ productId: l.productId, productName: l.productName }}
                          onChange={(v) => {
                            // Saved-price auto-fill — prefers the product's own most recent,
                            // non-voided Supplier Purchase price (lastPurchasePrice/
                            // lastPurchaseCurrency, see the dispatch page's own query and
                            // ProductOption's comment), the actual saved transaction data this
                            // ticket requires — falling back to Product.baseCost only for a
                            // product that has genuinely never been purchased from a supplier.
                            const product = v.productId ? productList.find((p) => p.id === v.productId) : undefined;
                            const savedPrice = product?.lastPurchasePrice ?? product?.baseCost;
                            const savedCurrency = product?.lastPurchasePrice != null ? product.lastPurchaseCurrency : product?.currency;
                            // Currency is auto-populated too (per this ticket's own dispatch UI
                            // requirement) — but ONLY the first time a product is picked in a
                            // brand-new, otherwise still-blank dispatch. Once any other line has
                            // real content, the dispatch's currency is already established and
                            // must never be silently changed out from under it (a dispatch has
                            // ONE currency for every line — see the schema's own comment) — a
                            // later product saved in the other currency is EXPRESSED in the
                            // dispatch's currency at this form's own rate (defaultUnitPriceIn —
                            // the same convertOneWay rule the currency switch uses, 2026-10-07);
                            // with no rate the field is left for manual entry, never the other
                            // currency's bare number under this currency's symbol.
                            const otherRowsBlank = lines.every((x, j) => j === i || (!x.productName.trim() && !x.quantity.trim() && !x.unitPrice.trim()));
                            const effectiveCurrency = !editing && otherRowsBlank && savedCurrency ? savedCurrency : currency;
                            if (effectiveCurrency !== currency) setCurrency(effectiveCurrency);
                            const price = savedPrice && savedPrice > 0 ? defaultUnitPriceIn(product, effectiveCurrency as "CDF" | "USD", rateNum) : null;
                            setLines(lines.map((x, j) => j === i ? {
                              ...x, productId: v.productId, productName: v.productName,
                              unitPrice: price != null ? String(price) : "",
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
                        </div>
                        <input className="field num" placeholder="Qty" value={l.quantity} onChange={(e) => { setLines(lines.map((x, j) => j === i ? { ...x, quantity: e.target.value } : x)); setError(null); }} />
                        <div>
                          <div className="cur-input">
                            <span className="pre">{currency === "USD" ? "$" : "FC"}</span>
                            {/* User can always override — typing here immediately clears the
                                "auto-filled" hint below, since the price is no longer just the
                                product's saved one. The saved product price itself is never
                                touched by this; only this dispatch line's own value changes.
                                Raw passthrough, no live-formatting (2026-09-08 fix — matches
                                RecordPurchaseForm's own unitCost field exactly): a unit price is
                                a per-unit decimal value (0.50, 12.75, ...), unlike a thousands-
                                grouped whole total, so it must never route through a digit-only
                                stripping formatter — parseNum (which keeps the decimal point)
                                reads this string on every calculation/submit. */}
                            <input
                              className="num" inputMode="numeric" style={{ textAlign: "right" }} value={l.unitPrice}
                              onChange={(e) => { setLines(lines.map((x, j) => j === i ? { ...x, unitPrice: e.target.value, autoFilled: false } : x)); setError(null); }}
                              placeholder="Enter price manually"
                            />
                          </div>
                          <UnitValueEquivalent amount={parseNum(l.unitPrice)} currency={currency as "CDF" | "USD"} rate={rateNum} />
                          {l.autoFilled && <div style={{ fontSize: 10, color: "var(--muted)", marginTop: 2 }}>Auto-filled from product saved price</div>}
                        </div>
                        <div className="num bd-line-total" title="Quantity × Unit Price — calculated, not editable">{rowTotal > 0 ? fmt(rowTotal) : "—"}</div>
                        <button className="rm-line" onClick={() => { setLines(lines.filter((_, j) => j !== i)); setError(null); }}><Icon name="x" size={15} /></button>
                      </div>
                    );
                  })}
                </div>
                <button className="add-line" onClick={() => setLines([...lines, { ...EMPTY_LINE }])}><Icon name="plus" size={15} stroke={2.2} />Add another product</button>
              </div>
              </section>

              <section className="ws-section">
              <div className="ws-section-head"><span className="ws-section-ico tone-warn"><Icon name="chart" size={18} /></span><div><h4>Total Goods Dispatched &amp; New Outstanding Balance</h4><p>Calculated live from the products above — Current Balance + this dispatch</p></div></div>
              {totalValue > 0 && (
                <div className="field-row" style={{ marginTop: 4 }}>
                  <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                    <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} placeholder="e.g. 3000" /></div></div>
                  <div className="fg"><label className="field-label">Converted Total ({currency === "USD" ? "CDF" : "USD"})</label>
                    <div className="cur-input" style={{ opacity: 0.75 }}>
                      <span className="pre">{currency === "USD" ? "FC" : "$"}</span>
                      <input className="num" value={convertedTotal ? fmt(convertedTotal, currency === "USD" ? 0 : 2) : "0"} readOnly disabled />
                    </div>
                  </div>
                </div>
              )}

              <div className="review-block" style={{ marginTop: 14 }}>
                <div className="review-line"><span className="rl">Total Goods Dispatched</span><span className="rv num">{fmt(totalValue)} {currency}</span></div>
                {convertedTotal !== null && (
                  <div className="review-line">
                    <span className="rl">Converted Total ({currency === "USD" ? "CDF" : "USD"})</span>
                    <span className="rv num">{currency === "USD" ? "FC" : "$"}{fmt(convertedTotal, currency === "USD" ? 0 : 2)}</span>
                  </div>
                )}
                <div className="review-line"><span className="rl">New Outstanding Balance (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{balanceAfterCdf !== null ? fmt(balanceAfterCdf) : "—"}</span></div>
                <div className="review-line"><span className="rl">New Outstanding Balance (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>{balanceAfterUsd !== null ? `$${fmt(balanceAfterUsd, 2)}` : "—"}</span></div>
              </div>
              </section>

              <section className="ws-section">
              <div className="ws-section-head"><span className="ws-section-ico tone-purple"><Icon name="edit" size={18} /></span><div><h4>Notes</h4><p>Add any notes about this dispatch (optional)</p></div></div>
              <label className="field-label" style={{ marginTop: 14 }}>Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </section>
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
    </>
  );

  if (embedded) {
    return (
      <div className="embedded-dispatch">
        <div className="modal-head" style={{ padding: "0 0 12px", border: "none" }}>{title}</div>
        {body}
      </div>
    );
  }

  return (
    <>
      {editing ? (
        <button className="icon-btn" title="Edit dispatch" aria-label="Edit dispatch" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      ) : (
        <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Goods Dispatch</button>
      )}
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head">{title}
              <div className="ws-meta"><Icon name="history" size={18} /><div><b>Business Date: {fmtDate(date)}</b><span>{tz}</span></div></div>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              {body}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving || !!stockIssue} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Save as draft"}</button></div>
          </div>
        </div>
      )}
    </>
  );
});

export default RecordBranchDispatchForm;
