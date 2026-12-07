// The historical rate behind a Declarer Dispatch that entered Central Stock with none of its own (2026-10-30).
//
// A dispatch only captures a rate (DeclarerDispatch.exchangeRate) when approval itself needed a conversion; a CDF dispatch of a CDF product
// captured none. Its goods, however, were BOUGHT through a Declarer purchase that recorded its own rate (or came in as Opening Goods / a Set
// New Price, which also record one). Showing that Central Stock in the other currency must use THOSE recorded rates — each source line's own,
// aggregated exactly as Declarer Stock already values the same pool in the other currency (lib/declarerStockCost.ts landedCostInOtherCurrency:
// Σ qty × landed × its own r ÷ Σ qty) — never today's company rate and never a guess. The implied rate is native-average ÷ other-currency-average
// of that pool (CDF per 1 USD), so a pool bought at 2,290 and 2,300 yields the value-weighted rate between them.
//
// Pure: no database. The pool is built the same way getDeclarerStockRows builds it (declarer purchase lines + Opening Goods + the latest Set New
// Price restart), but this module reads Declarer Stock's helpers only — Declarer Stock itself is untouched.
import { getDeclarerAverageLandedPurchaseCost, landedCostInOtherCurrency, usableRate, type LandedCostLine } from "./declarerStockCost";
import { transportInCurrency } from "./lineTransport";

export type SourcePurchaseLine = {
  productId: string | null; quantity: number; unitCost: number; declarationFee: number; transportCost: number;
  purchase: { currency: string; exchangeRate: number | null; date: Date; createdAt: Date; transports: { currency: string }[] };
};
export type SourceOpeningLine = { productId: string; quantity: number; unitCost: number; currency: string; exchangeRate: number | null };
export type SourcePriceChange = { productId: string; unitCost: number; currency: string; quantity: number; date: Date; createdAt: Date; exchangeRate: number | null };

// CDF-per-USD rate implied by one product's pool lines in `currency`, or null when ANY pool line has no usable recorded rate (the same
// "unavailable, never estimated" rule Declarer Stock applies).
export function impliedPoolRate(lines: LandedCostLine[], currency: "CDF" | "USD"): number | null {
  const pool = lines.filter((l) => l.quantity > 0 && l.currency === currency);
  const qty = pool.reduce((a, l) => a + l.quantity, 0);
  if (!(qty > 0)) return null;
  const avg = getDeclarerAverageLandedPurchaseCost(pool, currency);
  const other = landedCostInOtherCurrency(pool, { currency, poolQuantity: qty }, currency === "CDF" ? "USD" : "CDF");
  if (other.unitCost == null || !(other.unitCost > 0) || !(avg.landedCost > 0)) return null;
  return usableRate(currency === "CDF" ? avg.landedCost / other.unitCost : other.unitCost / avg.landedCost);
}

// productId → currency → implied rate, for ONE declarer's inputs.
export function declarerSourceRates(inputs: { lines: SourcePurchaseLine[]; opening: SourceOpeningLine[]; changes: SourcePriceChange[] }): Map<string, Partial<Record<"CDF" | "USD", number | null>>> {
  const latest = new Map<string, SourcePriceChange>();
  for (const c of [...inputs.changes].sort((a, b) => b.date.getTime() - a.date.getTime() || b.createdAt.getTime() - a.createdAt.getTime())) if (!latest.has(c.productId)) latest.set(c.productId, c);
  const after = (productId: string, date: Date, createdAt: Date) => {
    const c = latest.get(productId);
    // Stock recorded after the price change was never covered by it, whatever its date (2026-12-07).
    return !c || date.getTime() > c.date.getTime() || createdAt.getTime() > c.createdAt.getTime();
  };
  const byProduct = new Map<string, LandedCostLine[]>();
  const push = (productId: string, l: LandedCostLine) => byProduct.set(productId, [...(byProduct.get(productId) ?? []), l]);
  for (const c of latest.values()) push(c.productId, { quantity: c.quantity, unitCost: c.unitCost, declarationFee: 0, transportCost: 0, currency: c.currency, exchangeRate: c.exchangeRate, source: "priceChange" });
  for (const l of inputs.lines) {
    if (!l.productId || !after(l.productId, l.purchase.date, l.purchase.createdAt)) continue;
    const transportCurrency = l.purchase.transports[0]?.currency ?? l.purchase.currency;
    const transport = transportInCurrency(l.transportCost, transportCurrency as "CDF" | "USD", l.purchase.currency as "CDF" | "USD", l.purchase.exchangeRate) ?? 0;
    push(l.productId, { quantity: l.quantity, unitCost: l.unitCost, declarationFee: l.declarationFee, transportCost: transport, currency: l.purchase.currency, exchangeRate: l.purchase.exchangeRate, source: "purchase" });
  }
  for (const o of inputs.opening) if (!latest.has(o.productId)) push(o.productId, { quantity: o.quantity, unitCost: o.unitCost, declarationFee: 0, transportCost: 0, currency: o.currency, exchangeRate: o.exchangeRate, source: "opening" });
  const out = new Map<string, Partial<Record<"CDF" | "USD", number | null>>>();
  for (const [productId, lines] of byProduct) out.set(productId, { CDF: impliedPoolRate(lines, "CDF"), USD: impliedPoolRate(lines, "USD") });
  return out;
}
