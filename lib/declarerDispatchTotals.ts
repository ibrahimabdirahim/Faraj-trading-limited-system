// Saved / approved Declarer Dispatch totals (2026-10-07 "show declarer dispatch transport on saved
// dispatches") — the ONE read model behind the list, the detail modal and the print document.
//
// Nothing here is a new valuation. A dispatch's transport is already stored exactly once: each
// DeclarerDispatchLine.transportCost is a LINE amount (lib/lineTransport.ts), their sum is the one
// `lineAllocated` Transport payable of the dispatch (syncLineTransport keeps the two equal in the
// same transaction), and getCentralStockCostEvents (lib/distribution.ts) capitalises exactly those
// per-line amounts into Central Stock — each line's transport expressed in that line's own landed
// currency through transportInCurrency at the rate captured on the dispatch at approval
// (DeclarerDispatch.exchangeRate), falling back to the company rate in force only for a dispatch
// approved before that rate was captured (exchangeRate NULL). This module reads the same stored
// fields through the same helper at the same rate, so the saved dispatch and Central Stock can
// never disagree. It never writes, never invents a rate and never uses Math.abs().
import { lineTransportTotal, transportInCurrency } from "./lineTransport";

export type Cur = "CDF" | "USD";
export type DeclarerDispatchTotalsLine = { quantity: number; unitCost: number; currency: string; transportCost?: number | null };
export type DeclarerDispatchTotalsSource = {
  lines: DeclarerDispatchTotalsLine[];
  // The currency of the dispatch's own line-allocated Transport payable (null when none exists).
  transportCurrency?: string | null;
  // DeclarerDispatch.exchangeRate — captured at approval; null before approval or for legacy dispatches.
  exchangeRate?: number | null;
};
export type MoneyByCurrency = { currency: Cur; amount: number }[];
export type DeclarerDispatchTotals = {
  // Goods transaction value: Σ quantity × stored unitCost, per snapshotted line currency.
  goods: MoneyByCurrency;
  // The dispatch's transport as recorded — Σ line transportCost in the Transport payable's currency.
  // null when the dispatch carries no transport (nothing recorded, or every line 0).
  transport: { amount: number; currency: Cur } | null;
  // Goods + transport per goods currency (transport expressed line by line in that line's currency,
  // exactly as Central Stock capitalises it). null when a needed conversion is impossible (no rate).
  total: MoneyByCurrency | null;
  // Whether any transport amount had to be converted into a goods currency, and at which rate.
  converted: boolean;
  rate: { value: number; source: "captured" | "current" } | null;
};

const validRate = (rate: number | null | undefined): number | null => (rate != null && Number.isFinite(rate) && rate > 0 ? rate : null);

export function dispatchRateFor(exchangeRate: number | null | undefined, currentRate: number | null | undefined): DeclarerDispatchTotals["rate"] {
  const captured = validRate(exchangeRate);
  if (captured) return { value: captured, source: "captured" };
  const current = validRate(currentRate);
  return current ? { value: current, source: "current" } : null;
}

export function declarerDispatchTotals(d: DeclarerDispatchTotalsSource, currentRate: number | null | undefined): DeclarerDispatchTotals {
  const goodsBy = new Map<Cur, number>();
  for (const l of d.lines) goodsBy.set(l.currency as Cur, (goodsBy.get(l.currency as Cur) ?? 0) + l.quantity * l.unitCost);
  const goods: MoneyByCurrency = [...goodsBy.entries()].map(([currency, amount]) => ({ currency, amount }));

  const transportAmount = lineTransportTotal(d.lines);
  const transportCurrency = (d.transportCurrency ?? null) as Cur | null;
  const transport = transportAmount > 0 && transportCurrency ? { amount: transportAmount, currency: transportCurrency } : null;
  if (!transport) return { goods, transport: null, total: goods, converted: false, rate: null };

  const rate = dispatchRateFor(d.exchangeRate, currentRate);
  const totalBy = new Map<Cur, number>(goodsBy);
  let converted = false, possible = true;
  for (const l of d.lines) {
    const amount = Number(l.transportCost) || 0;
    if (amount <= 0) continue;
    const inLine = transportInCurrency(amount, transport.currency, l.currency as Cur, rate?.value ?? null);
    if (inLine === null) { possible = false; break; }
    if (transport.currency !== l.currency) converted = true;
    totalBy.set(l.currency as Cur, (totalBy.get(l.currency as Cur) ?? 0) + inLine);
  }
  return {
    goods, transport,
    total: possible ? [...totalBy.entries()].map(([currency, amount]) => ({ currency, amount })) : null,
    converted: possible && converted,
    rate: converted || !possible ? rate : null,
  };
}

// Display only: "34,000 FC" or, for the rare multi-currency dispatch, "34,000 FC · $12.00" — the same
// joined form the Goods Value column has always used. "—" for nothing.
export function formatMoneyByCurrency(list: MoneyByCurrency, money: (n: number, currency: Cur) => string): string {
  return list.filter((e) => e.amount !== 0 || list.length === 1).map((e) => money(e.amount, e.currency)).join(" · ") || "—";
}
