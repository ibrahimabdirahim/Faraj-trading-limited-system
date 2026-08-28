import { prisma } from "./db";

// The company-wide CDF<->USD rate timeline (ExchangeRate) — append-only, "current" = most recent
// row by effectiveAt (see setExchangeRate in app/actions.ts). Originally fed the standalone
// Branch Currency Settlement tab (a separate approval workflow); that tab was removed
// (2026-08-28) in favor of the settlement built directly into Branch Payment itself
// (settlementDirection/exchangeRate on BranchPayment — see applyCurrencySettlementDirection in
// lib/currencySettlementMath.ts). This rate timeline lives on: it's still the prefill source for
// that payment-level settlement's rate field, and it still backs the Finance page's Exchange Rate
// panel (components/finance/ExchangeRatePanel.tsx). Historical CurrencySettlement rows (from the
// removed tab) are left untouched in the database — real approved financial history, never
// deleted — they simply have no dedicated management UI anymore.

export type ExchangeRateRow = { id: string; rate: number; effectiveAt: Date; notes: string; createdByName: string };

// "Current" = the single most recent row by effectiveAt — an append-only timeline, so this is
// always well-defined and never ambiguous.
export async function getCurrentExchangeRate(): Promise<ExchangeRateRow | null> {
  const row = await prisma.exchangeRate.findFirst({ orderBy: { effectiveAt: "desc" }, include: { createdBy: true } });
  if (!row) return null;
  return { id: row.id, rate: row.rate, effectiveAt: row.effectiveAt, notes: row.notes, createdByName: row.createdBy?.name ?? "—" };
}

export async function getExchangeRateHistory(limit = 50): Promise<ExchangeRateRow[]> {
  const rows = await prisma.exchangeRate.findMany({ orderBy: { effectiveAt: "desc" }, include: { createdBy: true }, take: limit });
  return rows.map((r) => ({ id: r.id, rate: r.rate, effectiveAt: r.effectiveAt, notes: r.notes, createdByName: r.createdBy?.name ?? "—" }));
}
