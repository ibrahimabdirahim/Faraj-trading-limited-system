"use client";
import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createBranchGoodsDispatch, updateBranchGoodsDispatch, getBranchGoodsBalanceForForm, getCentralStockAvailabilityAction } from "@/app/actions";
import { centralStockLineIssue, centralStockLinesIssue, availableText } from "@/lib/centralStockLineCheck";
import { fmt, fmtDate, todayInZone } from "@/lib/format";
import { calculateLineTotal } from "@/lib/calc";
import { defaultCentralPriceIn, centralProductPrice } from "@/lib/productDefaultPrice";
import { convertOneWay, applyCurrencySettlementDirection, computeBranchDispatchEffect } from "@/lib/currencySettlementMath";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import DateFieldError from "@/components/shared/DateFieldError";
import FormWorkspace from "@/components/shared/FormWorkspace";

type Branch = { id: string; name: string };
// Each line's financial value is Quantity × Unit Price — computed live here for display, but the
// server (app/actions.ts's branchDispatchLineData) independently recalculates and stores the
// authoritative lineTotal; this component's total is never trusted as-is. productName is always
// the source of truth, typed or picked — never required to match the Products table. productId
// is an optional link to a registered product, set only via ProductQuickEntry (search/select/
// quick-create); it never causes a Product/inventory record to be created beyond that link.
// autoFilled is purely a UI flag (no visible note since the 2026-10-19 text cleanup) — it never changes what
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
  // BRANCH MANAGER PRICE LOCK (2026-10-17): the Branch Manager pages pass true — the unit price is
  // Head Office's figure (the price stored on the record, else the current Central Stock price): shown
  // read-only, never typed. The server enforces the same for a Branch Manager caller
  // (applyHeadOfficePricesForBranchManager, app/actions.ts), so this is presentation, not the guard.
  lockPrices?: boolean;
}>(function RecordBranchDispatchForm({ branches, dispatch, products = [], canCreateProduct = false, tz, embedded, autoOpen = false, lockPrices = false }, ref) {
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
  // Branch Manager (lockPrices, 2026-10-23): Central Stock availability does NOT block recording or submitting — it is
  // enforced when the dispatch is APPROVED (server). The line still shows the figure, as information.
  const blockOnCentralStock = !lockPrices;
  const stockIssue = blockOnCentralStock ? centralStockLinesIssue(stockLines, central) : null;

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
      if (!hasPriceText || parseNum(l.unitPrice) <= 0) return lockPrices ? `${l.productName.trim()} has no Head Office price yet — Head Office must set its price before it can be received.` : "Unit price must be greater than zero for every product.";
    }
    // Central Stock availability — the same rule the server enforces (checkCentralStockAvailability).
    return blockOnCentralStock ? centralStockLinesIssue(stockLines, central) : null;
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

  const heading = editing && !embedded ? "Edit Goods Dispatch" : "Goods Dispatched";
  const title = <><Icon name="truck" size={20} stroke={2} /><div className="ws-title"><h3>{heading}</h3></div></>;

  // The form itself — rendered unchanged in both places (the transaction-form design:
  // section cards, compact fields, the lined product grid — see .txf in app/globals.css).
  const body = (
    <>
      <section className="txf-section">
        <div className="txf-section-head"><h4>Branch &amp; Date</h4></div>
        <div className="field-row txf-grid">
          <div className="fg"><label className="field-label">Branch</label>
            <select className="field" value={branchId} disabled={!!embedded || branches.length <= 1} onChange={(e) => setBranchId(e.target.value)}>
              {branches.length === 0 && <option value="">No branches available</option>}
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
          <div className="fg"><label className="field-label">Date</label>
            <input type="date" className="field num" value={date} max={todayInZone(tz)} disabled={!!embedded} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
          <div className="fg"><label className="field-label">Currency</label>
            <select className="field" value={currency} onChange={(e) => handleCurrencyChange(e.target.value)}><option>CDF</option><option>USD</option></select></div>
        </div>
      </section>

      {/* Same canonical values as before (getBranchGoodsBalanceForForm) — "…" while loading, "—" when
          unavailable, never a fabricated 0. */}
      <section className="txf-section">
        <div className="txf-section-head"><h4>CURRENT OUTSTANDING BALANCE</h4></div>
        <div className="txf-help">Before this dispatch</div>
        <div className="txf-stats">
          <div className="txf-stat"><span>CDF</span><b className="num">{balanceLoading ? "…" : balance ? fmt(balance.balanceCdf) : "—"}</b></div>
          <div className="txf-stat"><span>USD</span><b className="num">{balanceLoading ? "…" : balance ? `$${fmt(balance.balanceUsd, 2)}` : "—"}</b></div>
        </div>
      </section>

      <section className="txf-section">
        <div className="txf-section-head"><h4>Products</h4>
          <button type="button" className="mini-btn" onClick={() => setLines([...lines, { ...EMPTY_LINE }])}><Icon name="plus" size={13} stroke={2.2} className="ico" />Add Product</button>
        </div>
        <div className="card table-wrap txf-table-wrap">
          <table className="txf-table txf-table-sm">
            <thead>
              <tr>
                <th style={{ width: 30 }}>#</th>
                <th>Product / Description</th>
                <th className="num" style={{ width: 100 }}>Qty</th>
                <th className="num" style={{ width: 170 }}>Unit Price ({currency})</th>
                <th className="num" style={{ width: 140 }}>Total</th>
                <th style={{ width: 36 }}></th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const rowTotal = calculateLineTotal(parseQty(l.quantity), parseNum(l.unitPrice));
                return (
                  <tr key={i}>
                    <td className="t-sub">{i + 1}</td>
                    <td style={{ minWidth: 220 }}>
                      <ProductQuickEntry
                        products={productList}
                        value={{ productId: l.productId, productName: l.productName }}
                        onChange={(v) => {
                          // Auto-fill from the CURRENT CENTRAL STOCK PRICE (owner rule, 2026-10-08):
                          // the goods leave Central Stock, so the default unit price is the price
                          // Central carries them at right now (centralUnitCost/centralCostCurrency,
                          // from getCentralStockPrices — the figure the Central Stock screen shows),
                          // never the last purchase price or Product.baseCost. A product with no
                          // costed Central history gets no default: the field is left to the user.
                          const product = v.productId ? productList.find((p) => p.id === v.productId) : undefined;
                          const central = centralProductPrice(product);
                          const savedPrice = central?.amount;
                          const savedCurrency = central?.currency;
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
                          const price = savedPrice && savedPrice > 0 ? defaultCentralPriceIn(product, effectiveCurrency as "CDF" | "USD", rateNum) : null;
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
                        if (issue && blockOnCentralStock) return <div className="central-stock-hint is-short" role="alert">{issue}</div>;
                        // Branch Manager: informational only — it can still be submitted; approval needs it in Central Stock.
                        if (issue) return <div className="central-stock-hint">{availableText(central?.[l.productId ?? ""] ?? 0, unit)} — must be in Central Stock before approval</div>;
                        if (l.productId) return <div className="central-stock-hint">{availableText(central?.[l.productId], unit)}</div>;
                        return null;
                      })()}
                    </td>
                    <td className="num"><input className="field num" placeholder="Qty" value={l.quantity} onChange={(e) => { setLines(lines.map((x, j) => j === i ? { ...x, quantity: e.target.value } : x)); setError(null); }} /></td>
                    <td className="num">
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
                          onChange={(e) => { if (lockPrices) return; setLines(lines.map((x, j) => j === i ? { ...x, unitPrice: e.target.value, autoFilled: false } : x)); setError(null); }}
                          placeholder={lockPrices ? "Set by Head Office" : "Enter price manually"}
                          readOnly={lockPrices} disabled={lockPrices} aria-readonly={lockPrices || undefined}
                          title={lockPrices ? "Unit prices are set by Head Office" : undefined}
                        />
                      </div>
                      <UnitValueEquivalent amount={parseNum(l.unitPrice)} currency={currency as "CDF" | "USD"} rate={rateNum} />
                      {lockPrices && <div className="txf-cell-note">{l.productId && !l.unitPrice.trim() ? "No Head Office price yet" : "Price set by Head Office"}</div>}
                    </td>
                    <td className="num" title="Quantity × Unit Price — calculated, not editable">{rowTotal > 0 ? fmt(rowTotal) : "—"}</td>
                    <td><button className="rm-line" onClick={() => { setLines(lines.filter((_, j) => j !== i)); setError(null); }}><Icon name="x" size={15} /></button></td>
                  </tr>
                );
              })}
            </tbody>
            {validLines.length > 0 && (
              <tfoot>
                <tr className="report-totals-row">
                  <td colSpan={2}>TOTAL</td>
                  <td className="num">{fmt(validLines.reduce((a, l) => a + parseQty(l.quantity), 0))}</td>
                  <td></td>
                  <td className="num">{fmt(totalValue)} {currency}</td>
                  <td></td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>

      <section className="txf-section">
        <div className="txf-section-head"><h4>Total Goods Dispatched &amp; New Outstanding Balance</h4></div>
        <div className="txf-help">Current Balance + this dispatch</div>
        {totalValue > 0 && (
          <div className="field-row txf-grid txf-grid-2">
            <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
              <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => { if (lockPrices) return; setExchangeRate(e.target.value); }} placeholder={lockPrices ? "Company rate" : "e.g. 3000"} readOnly={lockPrices} disabled={lockPrices} title={lockPrices ? "The company's current exchange rate is applied by Head Office" : undefined} /></div></div>
            <div className="fg"><label className="field-label">Converted Total ({currency === "USD" ? "CDF" : "USD"})</label>
              <div className="cur-input" style={{ opacity: 0.75 }}>
                <span className="pre">{currency === "USD" ? "FC" : "$"}</span>
                <input className="num" value={convertedTotal ? fmt(convertedTotal, currency === "USD" ? 0 : 2) : "0"} readOnly disabled />
              </div>
            </div>
          </div>
        )}
        <div className="review-block" style={{ marginTop: totalValue > 0 ? 14 : 0 }}>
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

      <section className="txf-section">
        <div className="txf-section-head"><h4>Notes</h4></div>
        <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Any notes about this dispatch (optional)" />
      </section>
      {error && <p className="txf-error">{error}</p>}
    </>
  );

  if (embedded) {
    return (
      <div className="embedded-dispatch txf">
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
        <FormWorkspace
          icon="truck"
          title={heading}
          meta={<><Icon name="history" size={18} /><div><b>Business Date: {fmtDate(date)}</b><span>{tz}</span></div></>}
          onClose={() => setOpen(false)}
          bodyClassName="txf"
          footer={<><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving || !!stockIssue} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Save as draft"}</button></>}
        >
          {body}
        </FormWorkspace>
      )}
    </>
  );
});

export default RecordBranchDispatchForm;
