// The currencies Faraj OS keeps books in (2026-10-19 "Declarer Stock currency selector"). The whole
// application is dual-currency CDF/USD — every amount, rate and valuation type is `"CDF" | "USD"` —
// so this is THE list a display-currency selector offers; the names match the Settings page's own
// Primary currency options ("CDF (Congolese Franc)", "USD (US Dollar)"). Never extended here alone:
// adding a currency is a data-model decision, not a dropdown entry.
export type CurrencyCode = "CDF" | "USD";
export const CURRENCY_OPTIONS: readonly { code: CurrencyCode; name: string }[] = [
  { code: "USD", name: "US Dollar" },
  { code: "CDF", name: "Congolese Franc" },
];
export function isCurrencyCode(v: unknown): v is CurrencyCode { return v === "CDF" || v === "USD"; }
