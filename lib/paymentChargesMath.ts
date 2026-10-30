// PAYMENT CHARGES — the pure, client-safe half (2026-10-30). One optional "Charges" amount per payment: the bank / transaction fee paid ON TOP of
// the principal, in one currency. The server half (lib/paymentCharges.ts) turns an APPROVED payment's charges into ONE linked expense; this file
// only validates/normalizes the typed value and phrases the "payment + charges" total the forms show before confirmation. No database, no rate.
export type ChargeCurrency = "CDF" | "USD";
export const CHARGES_PLACEHOLDER = "Enter transaction charges";
// Sanity ceiling only (a typo guard), never a business limit.
const MAX_CHARGES = 1e12;

export type NormalizedCharges = { ok: true; charges: number; chargesCurrency: ChargeCurrency } | { ok: false; error: string };

// blank / null / undefined / "" → 0. Negative, NaN or absurd → an error (never silently clamped). A positive charge must be in a currency the payment
// itself is in (`allowed`) — CDF and USD are never converted here; with no charge the currency is just the default.
export function normalizePaymentCharges(raw: { charges?: unknown; chargesCurrency?: unknown }, allowed: ChargeCurrency[], fallback: ChargeCurrency): NormalizedCharges {
  const blank = raw.charges === undefined || raw.charges === null || (typeof raw.charges === "string" && raw.charges.trim() === "");
  const n = blank ? 0 : Number(raw.charges);
  if (!Number.isFinite(n)) return { ok: false, error: "Charges must be a number." };
  if (n < 0) return { ok: false, error: "Charges can't be negative." };
  if (n > MAX_CHARGES) return { ok: false, error: "Charges amount is too large." };
  const wanted: ChargeCurrency = raw.chargesCurrency === "USD" ? "USD" : raw.chargesCurrency === "CDF" ? "CDF" : fallback;
  if (n === 0) return { ok: true, charges: 0, chargesCurrency: allowed.includes(wanted) ? wanted : fallback };
  if (!allowed.includes(wanted)) return { ok: false, error: `Charges must be in the payment's currency (${allowed.join(" or ")}).` };
  return { ok: true, charges: Math.round(n * 100) / 100, chargesCurrency: wanted };
}

// Which currency the charges default to for a payment that can carry CDF and/or USD amounts: the one it has (USD only → USD; otherwise CDF).
export function defaultChargeCurrency(amountCdf: number, amountUsd: number): ChargeCurrency {
  return amountUsd > 0 && !(amountCdf > 0) ? "USD" : "CDF";
}
export function paymentCurrencies(amountCdf: number, amountUsd: number): ChargeCurrency[] {
  const out: ChargeCurrency[] = [];
  if (amountCdf > 0) out.push("CDF");
  if (amountUsd > 0) out.push("USD");
  return out.length ? out : ["CDF"];
}

// The cash that leaves per currency when the payment is approved: principal + charges, never summed across currencies.
export function cashOutByCurrency(principal: { cdf: number; usd: number }, charges: number, chargesCurrency: ChargeCurrency): { cdf: number; usd: number } {
  return { cdf: principal.cdf + (chargesCurrency === "CDF" ? charges : 0), usd: principal.usd + (chargesCurrency === "USD" ? charges : 0) };
}
