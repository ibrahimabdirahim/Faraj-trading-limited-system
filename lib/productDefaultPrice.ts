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

// AFTER CENTRAL STOCK (owner rule, 2026-10-08): the forms that take goods out of Central Stock or
// return goods to it — Branch Goods Dispatch, Customer Sale, Supplier Goods Settlement, Branch
// Goods Settlement — default their unit price / unit value from the CURRENT Central Stock price
// (getCentralStockPrices, lib/distribution.ts: the same figure the Central Stock screen shows, in
// the pool's own currency), never the last purchase price. Declarer Dispatch stays on the declarer
// pool (before Central) and the Purchase form on the last purchase price — they never call this.
// Same conversion/rounding rule as defaultUnitPriceIn: a Central price in the other currency is
// expressed at the FORM's own rate; no rate, or no Central price (never costed) -> null, the field
// is left for the user — never a purchase price, a base cost or a guess.
export type CentralPricedProduct = { centralUnitCost?: number | null; centralCostCurrency?: string | null };

export function centralProductPrice(p: CentralPricedProduct | null | undefined): { amount: number; currency: "CDF" | "USD" } | null {
  if (!p) return null;
  const amount = p.centralUnitCost, currency = p.centralCostCurrency;
  if (!amount || amount <= 0 || (currency !== "CDF" && currency !== "USD")) return null;
  return { amount, currency };
}

export function defaultCentralPriceIn(p: CentralPricedProduct | null | undefined, currency: "CDF" | "USD", rate: number | null | undefined): number | null {
  const central = centralProductPrice(p);
  if (!central) return null;
  if (central.currency === currency) return central.amount;
  const converted = convertOneWay(central.amount, central.currency, rate && rate > 0 ? rate : null);
  if (converted == null) return null;
  return currency === "USD" ? Math.round(converted * 100) / 100 : Math.round(converted);
}

// SUPPLIER PURCHASE autofill (owner decision, 2026-10-17 — the one BEFORE-Central form that now has a
// default): when a product is picked on the Purchase form, its unit price defaults to the product's
// most recent ELIGIBLE purchase price — getLatestPurchasePriceByProduct (lib/distribution.ts): the
// latest non-voided Supplier Purchase line for that exact product with a real unit cost, carried on
// the options as lastPurchasePrice/lastPurchaseCurrency. Purchases have no draft/approval lifecycle
// (voiding is their one terminal state), so "non-voided" IS the eligibility rule. Never the catalog
// baseCost, never a Central price, never a guess: a product with no eligible history → null and the
// field is left empty for the user. Same currency → that price exactly; other currency → converted
// at the FORM's own rate (same convertOneWay + rounding as the other defaults); no rate → null, never
// the other currency's bare number under this currency's symbol. The default is a starting value the
// user may overwrite; saving it never touches the product or any historical purchase.
export function lastPurchasePrice(p: PricedProduct | null | undefined): { amount: number; currency: "CDF" | "USD" } | null {
  if (!p) return null;
  const amount = p.lastPurchasePrice, currency = p.lastPurchaseCurrency;
  if (!amount || amount <= 0 || (currency !== "CDF" && currency !== "USD")) return null;
  return { amount, currency };
}

export function defaultLastPurchasePriceIn(p: PricedProduct | null | undefined, currency: "CDF" | "USD", rate: number | null | undefined): number | null {
  const last = lastPurchasePrice(p);
  if (!last) return null;
  if (last.currency === currency) return last.amount;
  const converted = convertOneWay(last.amount, last.currency, rate && rate > 0 ? rate : null);
  if (converted == null) return null;
  return currency === "USD" ? Math.round(converted * 100) / 100 : Math.round(converted);
}
