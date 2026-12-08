// The exchange rate of a Transport / driver payment (2026-12-08). Pure and client-safe.
// The rate is CDF per 1 USD, prefilled from Finance → Exchange Rate and SAVED on the payment; every screen, export and valuation reads that saved snapshot.
// A payment saved before this rule has none: it reads "Not recorded" / "Not available" and is never converted at a later rate.
import { validRate } from "./reportingConversion";
import { fmt, money } from "./format";

export const RATE_NOT_RECORDED = "Not recorded";
export const EQUIVALENT_NOT_AVAILABLE = "Not available";
export const NO_FINANCE_RATE_ERROR = "No exchange rate is set. Set one in Finance → Exchange Rate, or enter the rate for this payment.";
export const INVALID_RATE_ERROR = "Enter a valid exchange rate (FC per $1) — it must be greater than zero.";

export type TransportRatePayment = { amount: number; currency: string; exchangeRate?: number | null };

// The payment in both currencies at its OWN saved rate. The recorded currency is always the amount exactly as recorded; the other one is null when there is no saved rate.
export function transportPaymentEquivalent(p: TransportRatePayment): { rate: number | null; usd: number | null; cdf: number | null } {
  const rate = validRate(p.exchangeRate);
  return p.currency === "USD"
    ? { rate, usd: p.amount, cdf: rate ? p.amount * rate : null }
    : { rate, usd: rate ? p.amount / rate : null, cdf: p.amount };
}

export const rateText = (rate: number | null | undefined): string => (validRate(rate) ? fmt(validRate(rate)!, 2) : RATE_NOT_RECORDED);
export function usdEquivalentText(p: TransportRatePayment): string {
  const { usd } = transportPaymentEquivalent(p);
  return usd === null ? EQUIVALENT_NOT_AVAILABLE : money(usd, "USD");
}
// The two cells every export adds, in this order. Numbers where known, so spreadsheets can total them.
export const TRANSPORT_RATE_COLUMNS = ["Exchange Rate (FC/$)", "USD Equivalent"];
export function transportRateCells(p: TransportRatePayment): (string | number)[] {
  const { rate, usd } = transportPaymentEquivalent(p);
  return [rate ?? RATE_NOT_RECORDED, usd === null ? EQUIVALENT_NOT_AVAILABLE : Math.round(usd * 100) / 100];
}
