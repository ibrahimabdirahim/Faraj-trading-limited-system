// THE one currency conversion for EXPENSES (2026-12-11 "Expense currency accounting"). Every expense screen, report and export converts through
// convertExpenseAmount — there is no second rule anywhere in the Expenses module.
//
//   1. "saved"              — the rate saved on the expense itself. Always wins; never replaced.
//   2. "finance-historical" — otherwise the Finance → Exchange Rate that was IN FORCE on the expense's own date: the latest rate entered on or before that
//                             business day. A rate entered later is never applied backwards, and today's rate is never substituted.
//   3. "missing"            — otherwise: value null. The caller keeps it out of every converted total and says so.
//
// Rates are CDF per 1 USD. This is a REPORTING conversion only: nothing is written, and no cash, branch or account balance reads it.
// Decimal arithmetic; each converted amount is rounded once, to cents, so lines always add up exactly to their totals on screen and in every export.
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { validRate } from "./reportingConversion";
import { getConfiguredTimezone, businessDateOfInstant } from "./timezone";

export type ReportingCurrency = "CDF" | "USD";
export type ExpenseRateSource = "same-currency" | "saved" | "finance-historical" | "missing";
export const EXPENSE_RATE_SOURCE_LABEL: Record<ExpenseRateSource, string> = {
  "same-currency": "Recorded in this currency", saved: "Saved Rate", "finance-historical": "Finance Historical Rate", missing: "Missing Rate",
};
export const MISSING_RATE_LABEL = "Missing exchange rate";

// One Finance rate and the business day it took effect on.
export type FinanceRatePoint = { day: string; rate: number };

// The whole Finance rate history, oldest first — ONE query per report, however many expenses it converts.
export async function getFinanceRateHistory(client: Prisma.TransactionClient | typeof prisma = prisma): Promise<FinanceRatePoint[]> {
  const [rows, tz] = await Promise.all([
    client.exchangeRate.findMany({ orderBy: [{ effectiveAt: "asc" }, { createdAt: "asc" }], select: { rate: true, effectiveAt: true } }),
    getConfiguredTimezone(),
  ]);
  return rows.flatMap((r) => {
    const rate = validRate(r.rate);
    return rate ? [{ day: businessDateOfInstant(r.effectiveAt, tz), rate }] : [];
  });
}

// The rate in force on `date` ("YYYY-MM-DD"): the last one entered on or before it. null = no rate existed yet.
export function financeRateOn(history: FinanceRatePoint[], date: string): FinanceRatePoint | null {
  let lo = 0, hi = history.length; // first index whose day is AFTER `date`
  while (lo < hi) { const mid = (lo + hi) >> 1; if (history[mid].day <= date) lo = mid + 1; else hi = mid; }
  return lo > 0 ? history[lo - 1] : null;
}

export type ExpenseConversion = {
  value: number | null;               // in `target`; null only when source is "missing"
  source: ExpenseRateSource;
  rate: number | null;                // the CDF-per-USD rate used
  financeRateDay: string | null;      // the day that Finance rate took effect
  originalAmount: number; originalCurrency: ReportingCurrency; target: ReportingCurrency; date: string;
};

export function convertExpenseAmount(
  e: { amount: number; currency: string; date: string; savedRate?: unknown }, target: ReportingCurrency, history: FinanceRatePoint[],
): ExpenseConversion {
  const originalCurrency: ReportingCurrency = e.currency === "USD" ? "USD" : "CDF";
  const base = { originalAmount: e.amount, originalCurrency, target, date: e.date, financeRateDay: null };
  if (originalCurrency === target) return { ...base, value: e.amount, source: "same-currency", rate: null };
  const saved = validRate(e.savedRate);
  const finance = saved ? null : financeRateOn(history, e.date);
  const rate = saved ?? finance?.rate ?? null;
  if (!rate || !Number.isFinite(e.amount)) return { ...base, value: null, source: "missing", rate: null };
  const amount = new Prisma.Decimal(e.amount);
  const converted = (originalCurrency === "CDF" ? amount.dividedBy(rate) : amount.times(rate)).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  return { ...base, value: converted.toNumber() + 0, source: saved ? "saved" : "finance-historical", rate, financeRateDay: finance?.day ?? null };
}

// Exact decimal addition — a running balance never accumulates floating-point residue.
export function addMoney(...values: number[]): number {
  return values.reduce((a, v) => a.plus(v), new Prisma.Decimal(0)).toNumber() + 0;
}

// An amount that could not be converted, kept in its own currency so a report can list it separately.
export type MissingRateItem = { kind: "expense" | "opening"; ref: string; date: string; amount: number; currency: ReportingCurrency };

// Per-currency totals of what is missing — never added across currencies.
export function missingTotals(items: MissingRateItem[]): { currency: ReportingCurrency; amount: number; count: number }[] {
  return (["CDF", "USD"] as const).flatMap((currency) => {
    const own = items.filter((i) => i.currency === currency);
    return own.length ? [{ currency, amount: addMoney(...own.map((i) => i.amount)), count: own.length }] : [];
  });
}
