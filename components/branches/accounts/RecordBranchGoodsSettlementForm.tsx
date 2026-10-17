"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createBranchGoodsSettlement, updateBranchGoodsSettlement, getBranchGoodsBalanceForSettlementForm, getBranchStockOptionsAction } from "@/app/actions";
import { fmt, todayInZone, fmtDate } from "@/lib/format";
import { computeBranchGoodsSettlementEffect } from "@/lib/currencySettlementMath";
import { goodsReturnedValue, settlementEffectAmounts, additionalFromEffect, unitCostInCurrency, goodsSettlementError } from "@/lib/goodsSettlementTotals";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import ProductQuickEntry from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import DateFieldError from "@/components/shared/DateFieldError";
import FormWorkspace from "@/components/shared/FormWorkspace";

type Branch = { id: string; name: string };
type StockOption = {
  productId: string; productName: string; unit: string; available: number; unitCost: number; currency: string;
  lastPurchasePrice?: number; lastPurchaseCurrency?: string;
  centralUnitCost?: number; centralCostCurrency?: string;
};
type Line = { productId: string | null; productName: string; quantity: string; unitCost: string };
type EditingSettlement = {
  id: string; version: number; branchId: string; date: string; currency: string; notes: string;
  amountCdf: number; amountUsd: number; exchangeRate: number | null;
  // true = amountCdf/amountUsd already INCLUDE the goods' value (saved under the 2026-09-27 rule);
  // false = a settlement saved earlier, where the lines were descriptive.
  goodsAccounted?: boolean;
  lines: { productId: string | null; productName: string; quantity: number; unitCost: number }[];
};

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const EMPTY_LINE: Line = { productId: null, productName: "", quantity: "", unitCost: "" };

// The CURRENT CENTRAL STOCK PRICE rule (owner decision, 2026-10-08) the server
// (resolveBranchSettlementLineCosts, app/actions.ts) applies too — the goods return to Central
// Stock, so the default unit value is what Central carries that product at right now
// (centralUnitCost/centralCostCurrency, getCentralStockPrices), never the last purchase price or the
// base cost. No costed Central history -> 0 here -> "" below: the field is left to the user.
function effectiveUnitCost(opt?: StockOption): number {
  return opt?.centralUnitCost ?? 0;
}
function effectiveCurrency(opt?: StockOption): "CDF" | "USD" {
  return (opt?.centralCostCurrency ?? "CDF") as "CDF" | "USD";
}
// The prefilled unit value for a product, expressed in the settlement's goods currency at the form's
// exchange rate (the user can type over it). "" when there is no Central price or no valid rate to
// express it — never a guess.
function defaultUnitValue(opt: StockOption | undefined, goodsCurrency: "CDF" | "USD", rate: number): string {
  if (!opt || !(effectiveUnitCost(opt) > 0)) return "";
  const v = unitCostInCurrency(effectiveUnitCost(opt), effectiveCurrency(opt), goodsCurrency, rate > 0 ? rate : null);
  return v == null ? "" : String(v);
}

// A branch returning goods to Central Stock (2026-09-14; redesigned 2026-09-27). Layout: Settlement
// information (branch, date, exchange rate) → Current Outstanding Balance → Goods Returned (product,
// quantity, unit value, total — in ONE goods currency) → Additional settlement (optional cash-style
// amount) → Settlement summary (goods value + additional = the reduction to the branch balance, and
// the resulting balances) → Notes.
//
// The goods' value IS part of the accounting effect: the server computes it from the lines
// (lib/goodsSettlementTotals.ts — the SAME functions this preview calls), adds any additional amount
// and stores the sum as the settlement's amountCdf/amountUsd, which every balance reader already
// folds once. A return is NOT limited by the branch's calculated stock (a branch showing 0 can still
// return what it physically holds), so there is no stock check here or on the server; the checks that
// remain are the ones that can actually be wrong — a real product, a positive quantity, a valid unit
// value and a valid rate. computeBranchGoodsSettlementEffect is the same function the server-side
// balance context uses, so the "new outstanding balance" preview cannot disagree with what is saved.
// `autoOpen` (2026-10-01, Branch Manager "Goods Settlement"): the dashboard tile lands on the page
// with ?new=1 and this SAME form opens at once — no second click. Nothing else about the form changes.
export default function RecordBranchGoodsSettlementForm({ branches, settlement, trigger, tz, autoOpen = false, lockPrices = false }: {
  branches: Branch[]; settlement?: EditingSettlement; trigger?: React.ReactNode; tz: string; autoOpen?: boolean;
  // BRANCH MANAGER PRICE LOCK (2026-10-17): Branch Manager pages pass true — the unit value is Head
  // Office's (the stored value, else the Central Stock default), shown read-only. The server applies the
  // same for a Branch Manager caller (lockSettlementUnitValues, app/actions.ts).
  lockPrices?: boolean;
}) {
  const router = useRouter();
  const editing = !!settlement;
  const [open, setOpen] = useState(autoOpen); // seeded from the page's own ?new=1 — opens at mount
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [branchId, setBranchId] = useState(settlement?.branchId ?? branches[0]?.id ?? "");
  const [date, setDate] = useState(settlement?.date ?? todayInZone(tz));

  // Re-opening a saved settlement: split its stored effect back into "goods" and "additional".
  // A goods-accounted row stores goods + additional in amountCdf/amountUsd, so additional = the rest.
  // A row saved before the redesign (goodsAccounted false) treated the lines as descriptive — if its
  // amount simply equals the goods' value, additional is 0 (the amount WAS the goods); otherwise the
  // amount is kept as additional. Drafts have no financial effect yet and the summary shows the
  // resulting total live, so the user reviews it before saving.
  const initialGoodsCurrency: "CDF" | "USD" = settlement?.currency === "USD" ? "USD" : "CDF";
  const initialGoods = goodsReturnedValue((settlement?.lines ?? []).map((l) => ({ quantity: l.quantity, unitCost: l.unitCost })));
  const legacyEdit = !!settlement && !settlement.goodsAccounted && (settlement.lines.length ?? 0) > 0;
  const initialAdditional = (() => {
    if (!settlement) return { additionalCdf: 0, additionalUsd: 0 };
    if (settlement.goodsAccounted) return additionalFromEffect(settlement.amountCdf, settlement.amountUsd, initialGoods, initialGoodsCurrency);
    if (legacyEdit) {
      const split = additionalFromEffect(settlement.amountCdf, settlement.amountUsd, initialGoods, initialGoodsCurrency);
      const goodsSide = initialGoodsCurrency === "CDF" ? settlement.amountCdf : settlement.amountUsd;
      const otherSide = initialGoodsCurrency === "CDF" ? settlement.amountUsd : settlement.amountCdf;
      // "amount equals the goods' value" — an equality check with a half-cent tolerance, not a sign adjustment.
      const equalsGoods = goodsSide - initialGoods < 0.005 && initialGoods - goodsSide < 0.005 && otherSide === 0;
      return equalsGoods ? split : { additionalCdf: settlement.amountCdf, additionalUsd: settlement.amountUsd };
    }
    return { additionalCdf: settlement.amountCdf, additionalUsd: settlement.amountUsd };
  })();
  const [goodsCurrency, setGoodsCurrency] = useState<"CDF" | "USD">(initialGoodsCurrency);
  const [amountCdf, setAmountCdf] = useState(initialAdditional.additionalCdf ? String(initialAdditional.additionalCdf) : "");
  const [amountUsd, setAmountUsd] = useState(initialAdditional.additionalUsd ? String(initialAdditional.additionalUsd) : "");
  const [exchangeRate, setExchangeRate] = useState(settlement?.exchangeRate ? String(settlement.exchangeRate) : "");
  const [notes, setNotes] = useState(settlement?.notes ?? "");
  const [lines, setLines] = useState<Line[]>(
    settlement?.lines.length ? settlement.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: String(l.quantity), unitCost: String(l.unitCost) })) : [{ ...EMPTY_LINE }]
  );
  const [balanceData, setBalanceData] = useState<{ branchId: string; balanceCdf: number; balanceUsd: number; currentRate: number | null } | null>(null);
  const [options, setOptions] = useState<{ branchId: string; rows: StockOption[] } | null>(null);

  // Balance re-fetched EVERY time branchId changes (never carried over from a previously
  // selected branch, never stale global state) — the guard on `balance` below (comparing
  // balanceData.branchId to the CURRENT branchId) additionally ensures a slow response for a
  // branch the user has already navigated away from is never shown against the wrong branch.
  useEffect(() => {
    if (!open || !branchId) return;
    let cancelled = false;
    getBranchGoodsBalanceForSettlementForm(branchId)
      .then((b) => {
        if (cancelled) return;
        setBalanceData({ branchId, ...b });
        // Prefill only — a convenience default from the company-wide exchange rate timeline,
        // never forced. Only applies once, when no rate has been typed/loaded yet (editing an
        // existing settlement keeps ITS OWN historical rate, never silently replaced by today's).
        if (!editing && !exchangeRate && b.currentRate) setExchangeRate(String(b.currentRate));
      })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, branchId]);

  useEffect(() => {
    if (!open || !branchId) return;
    let cancelled = false;
    getBranchStockOptionsAction(branchId)
      .then((rows) => {
        if (cancelled) return;
        setOptions({ branchId, rows });
      })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [open, branchId]);

  const balance = balanceData?.branchId === branchId ? balanceData : null;
  const balanceLoading = open && !!branchId && !balance;
  const rows = options?.branchId === branchId ? options.rows : null;
  const addCdf = parseNum(amountCdf), addUsd = parseNum(amountUsd), rateVal = parseNum(exchangeRate);

  const validLines = lines.filter((l) => l.productId && parseNum(l.quantity) > 0);
  // THE canonical calculation — the same functions createBranchGoodsSettlement/updateBranchGoodsSettlement
  // call server-side: goods value from the lines, plus the additional amount, is the effect stored and
  // folded into the branch balance; the balance preview then runs it through the one canonical
  // effect function. Never a display-only adjustment, never sign-flipped.
  const goodsValue = goodsReturnedValue(validLines.map((l) => ({ quantity: parseNum(l.quantity), unitCost: parseNum(l.unitCost) })));
  const effectAmounts = validLines.length > 0 ? settlementEffectAmounts(goodsValue, goodsCurrency, addCdf, addUsd) : { amountCdf: addCdf, amountUsd: addUsd };
  const effect = balance ? computeBranchGoodsSettlementEffect(balance.balanceCdf, balance.balanceUsd, effectAmounts.amountCdf, effectAmounts.amountUsd, rateVal || null) : null;
  const afterCdf = effect?.afterCdf ?? null;
  const afterUsd = effect?.afterUsd ?? null;
  const hasEffect = goodsValue > 0 || addCdf > 0 || addUsd > 0;
  const currencyLabel = goodsCurrency === "USD" ? "$" : "FC";

  function updateLine(i: number, patch: Partial<Line>) {
    setLines((p) => p.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  }
  // Changing the goods currency re-prices each selected product to ITS default value in the new
  // currency (at the form's rate) — a re-expression of the default, never a conversion of a number
  // the user typed, so nothing is converted twice.
  function changeGoodsCurrency(next: "CDF" | "USD") {
    setGoodsCurrency(next);
    setLines((p) => p.map((l) => (l.productId ? { ...l, unitCost: defaultUnitValue(rows?.find((r) => r.productId === l.productId), next, rateVal) } : l)));
  }

  function reset() {
    setBranchId(branches[0]?.id ?? ""); setDate(todayInZone(tz)); setAmountCdf(""); setAmountUsd(""); setExchangeRate(""); setGoodsCurrency("CDF");
    setNotes(""); setLines([{ ...EMPTY_LINE }]);
    setError(null);
  }

  async function save() {
    setError(null);
    if (!branchId) { setError("Branch is required."); return; }
    const problem = goodsSettlementError({ goodsValue, hasLines: validLines.length > 0, additionalCdf: addCdf, additionalUsd: addUsd, rate: rateVal || null });
    if (problem) { setError(problem); return; }
    setSaving(true);
    try {
      const input = {
        branchId, date, currency: validLines.length > 0 ? goodsCurrency : (addCdf > 0 ? "CDF" : "USD"), notes,
        amountCdf: addCdf, amountUsd: addUsd, exchangeRate: rateVal,
        lines: validLines.map((l) => {
          const opt = rows?.find((r) => r.productId === l.productId);
          return { productId: l.productId!, productName: opt?.productName ?? l.productName, quantity: parseNum(l.quantity), unitCost: parseNum(l.unitCost) };
        }),
      };
      const res = editing ? await updateBranchGoodsSettlement({ ...input, id: settlement.id, version: settlement.version }) : await createBranchGoodsSettlement(input);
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
      {trigger ? (
        <span onClick={() => setOpen(true)}>{trigger}</span>
      ) : editing ? (
        <button className="icon-btn" title="Edit settlement" aria-label="Edit settlement" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="truck" className="ico" size={16} />Goods Settlement</button>
      )}
      {open && (
        <FormWorkspace
          icon="truck"
          title={editing ? "Edit Goods Settlement" : "Goods Settlement"}
          subtitle="Goods returned by a branch to Central Stock, settling part of what it owes"
          meta={<><Icon name="history" size={18} /><div><b>Business Date: {fmtDate(date)}</b><span>{tz}</span></div></>}
          onClose={() => setOpen(false)}
          bodyClassName="txf"
          footer={<><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Save as Draft"}</button></>}
        >
          <section className="txf-section">
            <div className="txf-section-head"><h4>Settlement Information</h4></div>
            <div className="field-row txf-grid">
              <div className="fg"><label className="field-label">Branch</label>
                <select className="field" value={branchId} disabled={branches.length <= 1} onChange={(e) => { setBranchId(e.target.value); setLines([{ ...EMPTY_LINE }]); }}>
                  {branches.length === 0 && <option value="">No branches available</option>}
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </div>
              <div className="fg"><label className="field-label">Date</label>
                <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
              <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => { if (lockPrices) return; setExchangeRate(e.target.value); setError(null); }} placeholder={lockPrices ? "Company rate" : "e.g. 2290"} readOnly={lockPrices} disabled={lockPrices} title={lockPrices ? "The company's current exchange rate is applied by Head Office" : undefined} /></div></div>
            </div>
          </section>

          <section className="txf-section">
            <div className="txf-section-head"><h4>Current Outstanding Balance</h4></div>
            <div className="txf-stats">
              <div className="txf-stat"><span>CDF</span><b className="num">{balanceLoading ? "…" : balance ? fmt(balance.balanceCdf) : "—"}</b></div>
              <div className="txf-stat"><span>USD</span><b className="num">{balanceLoading ? "…" : balance ? `$${fmt(balance.balanceUsd, 2)}` : "—"}</b></div>
            </div>
          </section>

          <section className="txf-section">
            <div className="txf-section-head"><h4>Goods Returned — Branch → Central Stock</h4>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <label className="field-label" style={{ margin: 0 }} htmlFor="gs-goods-currency">Values in</label>
                <select id="gs-goods-currency" className="field" style={{ width: "auto" }} value={goodsCurrency} onChange={(e) => changeGoodsCurrency(e.target.value as "CDF" | "USD")}>
                  <option value="CDF">CDF (FC)</option><option value="USD">USD ($)</option>
                </select>
                <button type="button" className="mini-btn" onClick={() => setLines((p) => [...p, { ...EMPTY_LINE }])}><Icon name="plus" size={13} stroke={2.2} className="ico" />Add Product</button>
              </div>
            </div>
            {legacyEdit && (
              <div className="txf-help">This settlement was saved before returned goods were valued automatically. Their value is now part of the settlement — review the additional amount below (0 if the amount already was the goods).</div>
            )}
            {/* The same lined product grid as Record Purchase / Declarer Dispatch (PRODUCT, RETURN QTY,
                UNIT VALUE, TOTAL). Unit Value is editable — prefilled with the real default (latest
                Supplier Purchase price, else the catalogue base cost, expressed in the chosen currency
                at this form's rate), and the user can type over it. Every unit value and total on
                this table is in ONE currency, the one selected above. */}
            <div className="card table-wrap txf-table-wrap">
              <table className="txf-table txf-table-sm">
                <thead>
                  <tr>
                    <th style={{ width: 30 }}>#</th>
                    <th>Product / Description</th>
                    <th className="num" style={{ width: 110 }}>Return Qty</th>
                    <th className="num" style={{ width: 170 }}>Unit Value ({currencyLabel})</th>
                    <th className="num" style={{ width: 140 }}>Total ({currencyLabel})</th>
                    <th style={{ width: 36 }}></th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => {
                    const rowTotal = parseNum(l.quantity) * parseNum(l.unitCost);
                    return (
                      <tr key={i}>
                        <td className="t-sub">{i + 1}</td>
                        <td style={{ minWidth: 220 }}>
                          <ProductQuickEntry
                            products={(rows ?? []).map((r) => ({ id: r.productId, name: r.productName, unit: r.unit, barcode: null }))}
                            value={{ productId: l.productId, productName: l.productName }}
                            onChange={(v) => {
                              const opt = (rows ?? []).find((r) => r.productId === v.productId);
                              updateLine(i, { productId: v.productId, productName: v.productName, unitCost: v.productId ? defaultUnitValue(opt, goodsCurrency, rateVal) : "" });
                            }}
                            canCreateProduct={false}
                            requireSelection
                            placeholder="e.g. Bunga, Cement, Diesel…"
                          />
                        </td>
                        <td className="num"><input className="field num" placeholder="Qty" value={l.quantity} onChange={(e) => { updateLine(i, { quantity: e.target.value }); setError(null); }} /></td>
                        <td className="num">
                          <div className="cur-input">
                            <span className="pre">{currencyLabel}</span>
                            {/* Branch Manager (lockPrices): Head Office's value, read-only. Everyone else: the
                                editable input exactly as before (2026-09-21 "make Unit Price editable"). */}
                            {!lockPrices
                              ? <input className="num" style={{ textAlign: "right" }} placeholder="0" value={l.unitCost} onChange={(e) => { updateLine(i, { unitCost: e.target.value }); setError(null); }} />
                              : <input className="num" style={{ textAlign: "right" }} placeholder="Set by Head Office" value={l.unitCost} readOnly disabled aria-readonly title="Unit values are set by Head Office" />}
                          </div>
                          <UnitValueEquivalent amount={parseNum(l.unitCost)} currency={goodsCurrency} rate={rateVal} />
                        </td>
                        <td className="num" title="Return quantity × Unit value — calculated, not editable">{rowTotal > 0 ? fmt(rowTotal, rowTotal % 1 === 0 ? 0 : 2) : "—"}</td>
                        <td><button type="button" className="rm-line" onClick={() => setLines((p) => (p.length > 1 ? p.filter((_, j) => j !== i) : [{ ...EMPTY_LINE }]))}><Icon name="x" size={15} /></button></td>
                      </tr>
                    );
                  })}
                </tbody>
                {goodsValue > 0 && (
                  <tfoot>
                    <tr className="report-totals-row">
                      <td colSpan={2}>TOTAL</td>
                      <td className="num">{fmt(validLines.reduce((a, l) => a + parseNum(l.quantity), 0))}</td>
                      <td></td>
                      <td className="num">{goodsCurrency === "USD" ? "$" : ""}{fmt(goodsValue, goodsValue % 1 === 0 ? 0 : 2)}{goodsCurrency === "CDF" ? " FC" : ""}</td>
                      <td></td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </section>

          <section className="txf-section">
            <div className="txf-section-head"><h4>Additional Settlement Amount</h4></div>
            <div className="txf-help">Optional — any amount settled on top of the returned goods</div>
            <div className="field-row txf-grid txf-grid-2">
              <div className="fg"><label className="field-label">Additional (CDF)</label>
                <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => { setAmountCdf(e.target.value); setError(null); }} placeholder="0" /></div></div>
              <div className="fg"><label className="field-label">Additional (USD)</label>
                <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => { setAmountUsd(e.target.value); setError(null); }} placeholder="0" /></div></div>
            </div>
          </section>

          {/* SETTLEMENT SUMMARY — the goods' value is part of the accounting effect. Both currencies'
              balances are shown live, never combined into one blended number, never sign-flipped. A
              settlement greater than the outstanding balance is always allowed — the projected
              balance can and should cross zero to show that clearly. */}
          <section className="txf-section">
            <div className="txf-section-head"><h4>Settlement Summary</h4></div>
            <div className="review-block" style={{ margin: 0 }}>
              <div className="review-line"><span className="rl">Total goods returned ({goodsCurrency})</span><span className="rv num">{goodsValue > 0 ? `${goodsCurrency === "USD" ? "$" : ""}${fmt(goodsValue, goodsValue % 1 === 0 ? 0 : 2)}${goodsCurrency === "CDF" ? " FC" : ""}` : "—"}</span></div>
              <div className="review-line"><span className="rl">Additional settlement</span><span className="rv num">{addCdf > 0 || addUsd > 0 ? [addCdf > 0 ? `${fmt(addCdf)} FC` : "", addUsd > 0 ? `$${fmt(addUsd, 2)}` : ""].filter(Boolean).join(" + ") : "—"}</span></div>
              <div className="review-line"><span className="rl" style={{ fontWeight: 700 }}>Total reduction to branch outstanding balance</span>
                <span className="rv num" style={{ fontWeight: 700 }}>{hasEffect ? [effectAmounts.amountCdf > 0 ? `${fmt(effectAmounts.amountCdf, effectAmounts.amountCdf % 1 === 0 ? 0 : 2)} FC` : "", effectAmounts.amountUsd > 0 ? `$${fmt(effectAmounts.amountUsd, 2)}` : ""].filter(Boolean).join(" + ") || "—" : "—"}</span></div>
              {balance && hasEffect && rateVal > 0 && (
                <>
                  <div className="review-line"><span className="rl">New Outstanding Balance (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(afterCdf ?? 0)}</span></div>
                  <div className="review-line"><span className="rl">New Outstanding Balance (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>${fmt(afterUsd ?? 0, 2)}</span></div>
                </>
              )}
              <div className="t-sub" style={{ padding: "6px 0" }}>The returned goods&apos; value reduces what the branch owes, once, together with any additional amount; each currency&apos;s balance moves at this settlement&apos;s exchange rate. The quantities are added to Central Stock when the settlement is approved. A return isn&apos;t limited by the branch&apos;s calculated stock.</div>
            </div>
          </section>

          <section className="txf-section">
            <div className="txf-section-head"><h4>Notes</h4></div>
            <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
          </section>
          {error && <p className="txf-error">{error}</p>}
        </FormWorkspace>
      )}
    </>
  );
}
