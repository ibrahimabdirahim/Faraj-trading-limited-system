// Declarer Dispatch form summary (2026-09-26 "fix currency display and totals"): every figure in the
// SELECTED currency, through the ONE conversion rule dispatch values already use everywhere else.
//
// A dispatch stores no exchange rate of its own — its lines carry the landed cost in the currency of
// the declarer's purchase pool (server-derived, never chosen here), and everywhere Faraj OS expresses
// a dispatch value in the OTHER currency (the Value FC / Value $ columns, Central Stock's
// cross-currency cost of an approved dispatch line — see getCentralStockCostEvents) it uses the
// company's current configured rate (getCurrentExchangeRate, a stored Setting — never a live feed,
// never a rate invented here) via the canonical convertOneWay. This module applies exactly that rule
// to the totals, so the summary, the table footer and the stock-costing screens can never disagree.
//
// The currency selector controls the TRANSPORT obligation's currency (what is saved on the
// Transport row); it never rewrites a line's stored landed cost or currency. With no valid rate,
// a foreign-currency amount is `null` (reported in `unconvertible`) and the total is withheld with
// a reason — never a wrong number, never Math.abs(), never a silent relabel.
import { convertOneWay } from "./currencySettlementMath";

export type Currency = "CDF" | "USD";
export type DispatchSummaryLine = { currency: Currency; goods: number; transportCurrency: Currency; transport: number };
export type DispatchSummary = {
  currency: Currency;
  goods: number | null; transport: number | null; grandTotal: number | null;
  // true when at least one amount actually had to be converted (so the UI can say which rate it used)
  converted: boolean;
  // currencies that could not be expressed in `currency` (no valid rate) — empty when all could
  unconvertible: Currency[];
  rate: number | null;
};

export function validRate(rate: number | null | undefined): number | null {
  return rate != null && Number.isFinite(rate) && rate > 0 ? rate : null;
}

// An amount expressed in `to`: itself when already in that currency (or zero), otherwise the
// canonical one-way conversion at `rate`; null when that conversion is impossible.
export function amountInCurrency(amount: number, from: Currency, to: Currency, rate: number | null): number | null {
  if (amount === 0 || from === to) return amount;
  return convertOneWay(amount, from, validRate(rate));
}

export function dispatchSummaryTotals(lines: DispatchSummaryLine[], currency: Currency, rate: number | null): DispatchSummary {
  const r = validRate(rate);
  let goods = 0, transport = 0, goodsOk = true, transportOk = true, converted = false;
  const unconvertible = new Set<Currency>();
  for (const l of lines) {
    const g = amountInCurrency(l.goods, l.currency, currency, r);
    if (g == null) { goodsOk = false; unconvertible.add(l.currency); } else { goods += g; if (l.goods !== 0 && l.currency !== currency) converted = true; }
    const t = amountInCurrency(l.transport, l.transportCurrency, currency, r);
    if (t == null) { transportOk = false; unconvertible.add(l.transportCurrency); } else { transport += t; if (l.transport !== 0 && l.transportCurrency !== currency) converted = true; }
  }
  const goodsTotal = goodsOk ? goods : null;
  const transportTotal = transportOk ? transport : null;
  return {
    currency, goods: goodsTotal, transport: transportTotal,
    grandTotal: goodsTotal != null && transportTotal != null ? goodsTotal + transportTotal : null,
    converted, unconvertible: [...unconvertible], rate: r,
  };
}

// ONE line of the Declarer Dispatch form, every monetary figure expressed in the SELECTED
// transaction currency (owner rule, 2026-10-07: the selected currency is the single source of
// truth for what the form shows and totals — a line's own landed-cost currency is source
// information only and never leaks into the display). Price and goods value come from the line's
// landed cost at the same company rate dispatchSummaryTotals uses; transport is entered in the
// selected currency already (`transportCurrency`), converted only if it ever differs. null = the
// conversion is impossible (no valid rate) — the cell shows "—" and the summary withholds the
// total with a reason, never a bare foreign amount under the wrong symbol.
export type DispatchLineInCurrency = { price: number | null; goods: number | null; transport: number | null; total: number | null; converted: boolean };
export function dispatchLineInCurrency(
  line: { landedCost: number; currency: Currency; quantity: number; transport: number; transportCurrency: Currency },
  currency: Currency, rate: number | null,
): DispatchLineInCurrency {
  const r = validRate(rate);
  const price = amountInCurrency(line.landedCost, line.currency, currency, r);
  const goods = amountInCurrency(line.quantity * line.landedCost, line.currency, currency, r);
  const transport = amountInCurrency(line.transport, line.transportCurrency, currency, r);
  return {
    price, goods, transport,
    total: goods != null && transport != null ? goods + transport : null,
    converted: (line.landedCost !== 0 && line.currency !== currency) || (line.transport !== 0 && line.transportCurrency !== currency),
  };
}
