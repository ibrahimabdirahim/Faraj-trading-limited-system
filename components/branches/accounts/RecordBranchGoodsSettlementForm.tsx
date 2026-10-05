"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createBranchGoodsSettlement, updateBranchGoodsSettlement, getBranchGoodsBalanceForSettlementForm, getBranchStockOptionsAction } from "@/app/actions";
import { fmt, todayInZone } from "@/lib/format";
import { computeBranchGoodsSettlementEffect } from "@/lib/currencySettlementMath";
import { goodsReturnedValue, settlementEffectAmounts, additionalFromEffect, unitCostInCurrency, goodsSettlementError } from "@/lib/goodsSettlementTotals";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import ProductQuickEntry from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import DateFieldError from "@/components/shared/DateFieldError";

type Branch = { id: string; name: string };
type StockOption = {
  productId: string; productName: string; unit: string; available: number; unitCost: number; currency: string;
  lastPurchasePrice?: number; lastPurchaseCurrency?: string;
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

// The SAME "prefer the real most-recent Supplier Purchase price, fall back to baseCost" rule the
// server (resolveBranchSettlementLineCosts, app/actions.ts) and Branch Goods Dispatch's own
// auto-fill both apply — this display can never disagree with what actually gets saved.
function effectiveUnitCost(opt?: StockOption): number {
  return opt?.lastPurchasePrice ?? opt?.unitCost ?? 0;
}
function effectiveCurrency(opt?: StockOption): "CDF" | "USD" {
  const c = opt?.lastPurchasePrice != null ? opt.lastPurchaseCurrency : opt?.currency;
  return (c ?? "CDF") as "CDF" | "USD";
}
// The prefilled unit value for a product, expressed in the settlement's goods currency at the form's
// exchange rate (the user can type over it). "" when no valid rate exists to express it — never a guess.
function defaultUnitValue(opt: StockOption | undefined, goodsCurrency: "CDF" | "USD", rate: number): string {
  if (!opt) return "";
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
export default function RecordBranchGoodsSettlementForm({ branches, settlement, trigger, tz, autoOpen = false }: {
  branches: Branch[]; settlement?: EditingSettlement; trigger?: React.ReactNode; tz: string; autoOpen?: boolean;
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
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>{editing ? "Edit Goods Settlement" : "Goods Settlement"}</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".04em", marginBottom: 6 }}>SETTLEMENT INFORMATION</div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Branch</label>
                  <select className="field" value={branchId} disabled={branches.length <= 1} onChange={(e) => { setBranchId(e.target.value); setLines([{ ...EMPTY_LINE }]); }}>
                    {branches.length === 0 && <option value="">No branches available</option>}
                    {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
                <div className="fg" style={{ maxWidth: 150 }}><label className="field-label">Date</label>
                  <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
                <div className="fg" style={{ maxWidth: 200 }}><label className="field-label">Exchange Rate (FC per $1)</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => { setExchangeRate(e.target.value); setError(null); }} placeholder="e.g. 2290" /></div></div>
              </div>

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

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginTop: 16, marginBottom: 6 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".04em" }}>GOODS RETURNED — Branch → Central Stock</div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <label className="field-label" style={{ margin: 0 }} htmlFor="gs-goods-currency">Values in</label>
                  <select id="gs-goods-currency" className="field" style={{ width: "auto" }} value={goodsCurrency} onChange={(e) => changeGoodsCurrency(e.target.value as "CDF" | "USD")}>
                    <option value="CDF">CDF (FC)</option><option value="USD">USD ($)</option>
                  </select>
                </div>
              </div>
              {legacyEdit && (
                <div className="t-sub" style={{ marginBottom: 8 }}>This settlement was saved before returned goods were valued automatically. Their value is now part of the settlement — review the additional amount below (0 if the amount already was the goods).</div>
              )}

              {/* Same gs-line-row grid/columns as Supplier Goods Settlement's own "Goods Taken" table
                  (PRODUCT/DESCRIPTION, QTY, UNIT VALUE, TOTAL). Unit Value is editable — prefilled with the
                  real default (latest Supplier Purchase price, else the catalogue base cost, expressed in
                  the chosen currency at this form's rate), and the user can type over it. Every unit
                  value and total on this table is in ONE currency, the one selected above. */}
              <div className="gs-line-row gs-line-head">
                <div>PRODUCT / DESCRIPTION</div><div>RETURN QTY</div><div>UNIT VALUE ({currencyLabel})</div><div>TOTAL ({currencyLabel})</div><div />
              </div>
              <div className="gs-line-rows-scroll">
                {lines.map((l, i) => {
                  const rowTotal = parseNum(l.quantity) * parseNum(l.unitCost);
                  return (
                    <div key={i}>
                      <div className="gs-line-row">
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
                        <input className="field num" placeholder="Qty" value={l.quantity} onChange={(e) => { updateLine(i, { quantity: e.target.value }); setError(null); }} />
                        <div>
                          <div className="cur-input">
                            <span className="pre">{currencyLabel}</span>
                            <input className="num" style={{ textAlign: "right" }} placeholder="0" value={l.unitCost} onChange={(e) => { updateLine(i, { unitCost: e.target.value }); setError(null); }} />
                          </div>
                          <UnitValueEquivalent amount={parseNum(l.unitCost)} currency={goodsCurrency} rate={rateVal} />
                        </div>
                        <div className="num gs-line-total" title="Return quantity × Unit value — calculated, not editable">{rowTotal > 0 ? fmt(rowTotal, rowTotal % 1 === 0 ? 0 : 2) : "—"}</div>
                        <button type="button" className="rm-line" onClick={() => setLines((p) => (p.length > 1 ? p.filter((_, j) => j !== i) : [{ ...EMPTY_LINE }]))}><Icon name="x" size={15} /></button>
                      </div>
                    </div>
                  );
                })}
              </div>
              <button type="button" className="add-line" onClick={() => setLines((p) => [...p, { ...EMPTY_LINE }])}><Icon name="plus" size={15} stroke={2.2} />Add Product</button>

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginTop: 16, marginBottom: 6, letterSpacing: ".04em" }}>
                ADDITIONAL SETTLEMENT AMOUNT (optional) — any amount settled on top of the returned goods
              </div>
              <div className="field-row" style={{ marginBottom: 10 }}>
                <div className="fg"><label className="field-label">Additional (CDF)</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => { setAmountCdf(e.target.value); setError(null); }} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Additional (USD)</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => { setAmountUsd(e.target.value); setError(null); }} placeholder="0" /></div></div>
              </div>

              {/* SETTLEMENT SUMMARY — the goods' value is part of the accounting effect. Both currencies'
                  balances are shown live, never combined into one blended number, never sign-flipped. A
                  settlement greater than the outstanding balance is always allowed — the projected
                  balance can and should cross zero to show that clearly. */}
              <div className="review-block" style={{ margin: "0 0 16px" }}>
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

              <label className="field-label" style={{ marginTop: 14 }}>Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Save as Draft"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
