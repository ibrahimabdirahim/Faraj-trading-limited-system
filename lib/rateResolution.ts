// THE one exchange-rate resolution service (2026-11-04 "Central exchange rate management"). Rate definition everywhere: FC per $1 (CDF per 1 USD).
//
// A CDF amount is valued in USD at the first of these that exists:
//   1. "transaction"       — the rate saved on the transaction's OWN record (an expense's, a payment's, a conversion's …)
//   2. "source"            — the rate saved on the ORIGINAL source transaction it belongs to (a transport obligation → its Declarer Dispatch / purchase)
//   3. "finance-fallback"  — the ACTIVE Finance → Exchange Rate (the newest ExchangeRate row), for a record that has no rate of its own and no source rate
//   4. "none"              — no rate at any level: the CDF stays unconverted and is EXCLUDED from USD-equivalent totals
// Never an arbitrary or assumed rate, never a rate from an unrelated transaction, and a saved snapshot is never recomputed at today's rate. Every valuation carries its
// RateSource so a report can say which level it used. Native USD amounts are never passed through here.
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { validRate } from "./reportingConversion";
// The typed reporting conversion (SAVED_RATE → FINANCE_FALLBACK → UNAVAILABLE) lives in the pure, client-safe lib/reportingConversion.ts; re-exported here so server code has ONE import for every rate rule.
export { validRate, convertForReporting, sumConversions, ESTIMATE_MARK, NOT_CONVERTED_LABEL, FALLBACK_NOTE, NOT_CONVERTED_NOTE, RATE_BASIS_LABEL } from "./reportingConversion";
export type { RateBasis, ReportingConversion } from "./reportingConversion";

export type RateSource = "transaction" | "source" | "finance-fallback" | "none";
export type ResolvedRate = { rate: number | null; source: RateSource };

export const RATE_SOURCE_LABEL: Record<RateSource, string> = {
  transaction: "Transaction rate", source: "Source transaction rate", "finance-fallback": "Active Finance rate (fallback)", none: "No rate available",
};

// Pure — the priority rule itself.
export function resolveRate(input: { own?: unknown; source?: unknown; fallback?: unknown }): ResolvedRate {
  const own = validRate(input.own);
  if (own) return { rate: own, source: "transaction" };
  const source = validRate(input.source);
  if (source) return { rate: source, source: "source" };
  const fallback = validRate(input.fallback);
  if (fallback) return { rate: fallback, source: "finance-fallback" };
  return { rate: null, source: "none" };
}

// The active Finance → Exchange Rate: the newest row of the one append-only ExchangeRate table. Pass a transaction client to read inside a transaction.
export async function getActiveFinanceRate(client: Prisma.TransactionClient | typeof prisma = prisma): Promise<number | null> {
  const row = await client.exchangeRate.findFirst({ orderBy: { effectiveAt: "desc" }, select: { rate: true } });
  return validRate(row?.rate);
}

// Value a CDF amount in USD at a resolved rate. null = unconvertible (no rate) — never 0.
export function cdfToUsd(cdf: number, resolved: ResolvedRate): number | null {
  return resolved.rate ? cdf / resolved.rate : null;
}

// A small tally of which level valued how much CDF, so a detailed report can state it ("… valued at the active Finance rate 2,300 (fallback)").
export type RateUsage = Record<RateSource, { count: number; cdf: number }>;
export const emptyRateUsage = (): RateUsage => ({ transaction: { count: 0, cdf: 0 }, source: { count: 0, cdf: 0 }, "finance-fallback": { count: 0, cdf: 0 }, none: { count: 0, cdf: 0 } });
export function tallyRate(usage: RateUsage, source: RateSource, cdf: number): void { usage[source].count++; usage[source].cdf += cdf; }
