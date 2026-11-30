// CASH AT HAND in USD (2026-11-28, owner decision) — PURE, client-safe. ONE rule for the Faraj General Report, its exports, the Dashboard Financial Position and the Cash Report's note:
// native USD + (native CDF cash ÷ the ACTIVE Finance → Exchange Rate). The two native balances are Available Cash itself (getCashHistorical().balance = the canonical cash ledger's closing).
// Saved per-transaction rates are NOT used for this figure. With no usable Finance rate the CDF is NOT CONVERTED (never counted as zero silently): total = the native USD alone, and it says so.
import { fmt, money, fmtUsdCell } from "./format";

export type CashAtHandUsd = { usd: number; cdf: number; rate: number | null; convertedUsd: number | null; total: number };
export function cashAtHandUsd(balance: { usd: number; cdf: number }, financeRate: number | null | undefined): CashAtHandUsd {
  const rate = typeof financeRate === "number" && Number.isFinite(financeRate) && financeRate > 0 ? financeRate : null;
  const convertedUsd = rate ? balance.cdf / rate + 0 : balance.cdf === 0 ? 0 : null;
  return { usd: balance.usd + 0, cdf: balance.cdf + 0, rate, convertedUsd, total: balance.usd + (convertedUsd ?? 0) + 0 };
}

// The traceable breakdown, as label / value pairs (screen) — and one sentence (exports' notes).
export function cashAtHandLines(c: CashAtHandUsd): { label: string; value: string }[] {
  return [
    { label: "Cash at Hand (USD)", value: fmtUsdCell(c.usd) },
    { label: "Cash at Hand (CDF)", value: money(c.cdf, "CDF") },
    { label: "Finance Exchange Rate", value: c.rate ? `${fmt(c.rate, 2)} CDF per $1` : "Not set" },
    { label: "Converted CDF", value: c.convertedUsd === null ? "NOT CONVERTED" : fmtUsdCell(c.convertedUsd) },
    { label: c.convertedUsd === null ? "Total Cash at Hand (USD only; CDF NOT CONVERTED)" : "Total Cash at Hand", value: fmtUsdCell(c.total) },
  ];
}
export const cashAtHandNote = (c: CashAtHandUsd): string => cashAtHandLines(c).map((l) => `${l.label}: ${l.value}`).join("; ");
