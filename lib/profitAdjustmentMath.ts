// THE canonical Monthly Branch Profit ADJUSTMENT arithmetic (2026-09-24 "Monthly Branch Profit
// Adjustment / Deduction" feature). Pure functions only — no Prisma, no React — so the very same
// code runs in lib/metrics.ts (the Branch Performance rows every table/API/export/PDF/print path
// is built from), in the server actions that validate a submission, and in the client-side
// summary cards, with no second copy of the arithmetic anywhere.
//
// Signs are the whole point: an adjustment's `amount` is stored SIGNED (a Deduction is negative,
// an Addition positive) and folded in exactly as stored. Nothing here ever calls Math.abs() or
// clamps to zero — a deduction larger than the recorded profit yields a genuinely negative
// Adjusted Profit, and a negative recorded loss stays a loss.

export type ProfitAdjustmentType = "deduction" | "addition";
export const PROFIT_ADJUSTMENT_TYPES: readonly ProfitAdjustmentType[] = ["deduction", "addition"];
export const PROFIT_ADJUSTMENT_TYPE_LABELS: Record<ProfitAdjustmentType, string> = { deduction: "Deduction", addition: "Addition" };

// CDF and USD are never blended (no stored exchange rate anywhere in this app) — every figure in
// this feature is a pair, summed per currency, same as Opening Balance / Balance After.
export type CurrencyPair = { cdf: number; usd: number };
export const ZERO_PAIR: CurrencyPair = { cdf: 0, usd: 0 };

export type SignedMoney = { amount: number; currency: string };

// The stored, SIGNED adjustment amount for a submitted (type, positive magnitude) pair. The UI
// collects a positive magnitude and a type; the server derives the sign HERE, once, before the
// row is written, so the database always holds the direction and never a "positive + flag".
export function signedAdjustmentAmount(type: ProfitAdjustmentType, magnitude: number): number {
  return type === "deduction" ? -magnitude : magnitude;
}

// Σ adjustments, per currency, exactly as stored. Deleted rows must already be excluded by the
// caller (the DB read filters deletedAt: null) — this never looks at anything but amount/currency.
export function sumProfitAdjustments(rows: readonly SignedMoney[]): CurrencyPair {
  let cdf = 0, usd = 0;
  for (const r of rows) { if (r.currency === "USD") usd += r.amount; else cdf += r.amount; }
  return { cdf, usd };
}

// Recorded Monthly Profit/Loss as a currency pair — a MonthlyBranchProfit row is always exactly
// ONE currency (@@unique per branch/month), so the other side is 0; `null` (not yet recorded)
// contributes 0 to both, the same way getBranchTotalPosition's running chain treats a missing month.
export function recordedProfitPair(recorded: SignedMoney | null): CurrencyPair {
  if (!recorded) return ZERO_PAIR;
  return recorded.currency === "USD" ? { cdf: 0, usd: recorded.amount } : { cdf: recorded.amount, usd: 0 };
}

// Adjusted Monthly Profit/Loss = Recorded Monthly Profit/Loss + Σ adjustments. The ONE formula.
// Never replaces the recorded figure — callers show both (that is the transparency rule).
export function getAdjustedMonthlyProfit(recorded: SignedMoney | null, adjustment: CurrencyPair): CurrencyPair {
  const base = recordedProfitPair(recorded);
  return { cdf: base.cdf + adjustment.cdf, usd: base.usd + adjustment.usd };
}

export function addPairs(a: CurrencyPair, b: CurrencyPair): CurrencyPair {
  return { cdf: a.cdf + b.cdf, usd: a.usd + b.usd };
}

// Calendar-month ordinal — the same `year * 12 + month` key getBranchTotalPosition's chain uses,
// so "this month", "earlier month", "later month" comparisons are made identically everywhere.
export function monthOrdinal(month: number, year: number): number {
  return year * 12 + month;
}

// Summary figures for one reporting month's adjustments (the Profit Adjustments tab's cards):
// net total, how many distinct branches were adjusted, and the deduction/addition split — each
// still per currency, and the split summed from the SIGNED amounts so the two halves add back
// up to the net exactly (deductions ≤ 0, additions ≥ 0, net = deductions + additions).
export function summarizeProfitAdjustments(rows: readonly (SignedMoney & { branchId: string })[]): {
  net: CurrencyPair; deductions: CurrencyPair; additions: CurrencyPair; branchesAdjusted: number; count: number;
} {
  const deductions = sumProfitAdjustments(rows.filter((r) => r.amount < 0));
  const additions = sumProfitAdjustments(rows.filter((r) => r.amount >= 0));
  return {
    net: addPairs(deductions, additions),
    deductions, additions,
    branchesAdjusted: new Set(rows.map((r) => r.branchId)).size,
    count: rows.length,
  };
}
