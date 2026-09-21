import { convertOneWay } from "./currencySettlementMath";

// What a product "last cost us", as carried on the product options the canonical builder
// getDispatchProductOptions (lib/distribution.ts) returns: the most recent non-voided Supplier
// Purchase UNIT price for that exact product id (getLatestPurchasePriceByProduct — never a line
// total, declaration fee or transport), falling back to the catalog base cost only for a product
// that has never been purchased. The same preference Branch Goods Dispatch / Settlement apply.
export type PricedProduct = { baseCost?: number; currency?: string; lastPurchasePrice?: number; lastPurchaseCurrency?: string };

export function savedProductPrice(p: PricedProduct | null | undefined): { amount: number; currency: "CDF" | "USD" } | null {
  if (!p) return null;
  const amount = p.lastPurchasePrice ?? p.baseCost;
  const currency = p.lastPurchasePrice != null ? p.lastPurchaseCurrency : p.currency;
  if (!amount || amount <= 0 || (currency !== "CDF" && currency !== "USD")) return null;
  return { amount, currency };
}

// The default to put in a Unit Price field priced in `currency`. Same currency -> the saved price
// exactly. Other currency -> converted through convertOneWay at the FORM's own rate, rounded to
// what that currency can express (whole francs / cents). No rate, or no saved price -> null: the
// field is left for the user, never filled with the other currency's bare number or a guess.
export function defaultUnitPriceIn(p: PricedProduct | null | undefined, currency: "CDF" | "USD", rate: number | null | undefined): number | null {
  const saved = savedProductPrice(p);
  if (!saved) return null;
  if (saved.currency === currency) return saved.amount;
  const converted = convertOneWay(saved.amount, saved.currency, rate && rate > 0 ? rate : null);
  if (converted == null) return null;
  return currency === "USD" ? Math.round(converted * 100) / 100 : Math.round(converted);
}
