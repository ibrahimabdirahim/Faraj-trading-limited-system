// FINANCIAL POSITION (USD) — owner decision 2026-11-17: the Dashboard's Financial Position is ONE consolidated reporting currency, USD. This module is the single place that builds it; the Dashboard panel and
// the Faraj General Report's party / cash / transport rows both go through `partyUsd` / `buildFinancialPositionUsd`, so the same balance can never read differently.
// PURE (no database): the callers pass the already-loaded canonical figures. Nothing here changes a record, a saved rate or a native amount.
//
// A party account (Supplier / Branch / Customer / Declarer) is kept in BOTH currencies by its canonical fold: `usd` is the account in USD at each transaction's SAVED rate. What a fold could not express
// in USD (a row with no saved rate — `unconvertedCdf`, signed like the balance) is valued HERE, at the valuation layer, by the owner's resolution order:
//   (1) the saved rate (already inside `usd`); (2) the active Finance → Exchange Rate — identified as a Finance-rate fallback; (3) neither → left unconverted, named, never a silent 0.
// (The account ledgers themselves are not touched: a Finance rate inside a fold would create a USD leg no CDF payment can clear — see FARAJ_OS_SYSTEM_CONTEXT.md.)
import { validRate } from "./rateResolution";

export type FpAccount = { name: string; cdf: number };

// MANAGEMENT EXPOSURE of one party category (owner decision 2026-11-17, General Report): the four numbers side by side, never mixed.
//   accountingUsd   — the saved-rate USD balance (= the detailed account report's total; unchanged)
//   unconvertedCdf  — the CDF with no saved rate (kept in CDF in the accounts)
//   estimatedUsd    — that CDF at the ACTIVE Finance → Exchange Rate (marked ≈ — an estimate, never an accounting balance); null when no valid Finance rate exists
//   consolidatedUsd — accountingUsd + estimatedUsd, a management value shown separately (= accountingUsd alone when nothing could be estimated)
export type PartyManagement = { accountingUsd: number; unconvertedCdf: number; estimatedUsd: number | null; consolidatedUsd: number; stillUnconvertedCdf: number; accounts: FpAccount[]; financeRate: number | null };
export function partyManagement(p: { usd: number; unconvertedCdf: number; accounts?: FpAccount[] }, financeRate: number | null | undefined): PartyManagement {
  const v = partyUsd(p, financeRate);
  return { accountingUsd: p.usd + 0, unconvertedCdf: p.unconvertedCdf + 0, estimatedUsd: p.unconvertedCdf === 0 ? 0 : (v.unconvertedCdf === 0 ? v.fallbackUsd : null), consolidatedUsd: v.usd, stillUnconvertedCdf: v.unconvertedCdf,
    accounts: (p.accounts ?? []).filter((a) => a.cdf !== 0), financeRate: validRate(financeRate) };
}
export type PartyInput = { usd: number; unconvertedCdf: number; accounts?: FpAccount[] };
export type FpRow = {
  key: "cash" | "suppliers" | "branches" | "customers" | "declarers" | "transport";
  label: string; usd: number;
  // Part of `usd` that comes from CDF valued at the active Finance rate (no saved rate), identified; and what could not be converted at all (native CDF, same sign as the balance).
  fallbackUsd: number; fallbackCdf: number; unconvertedCdf: number;
  // Which accounts those are (parties) — or how many items (cash / transport), so the amounts can be traced.
  fallbackAccounts: FpAccount[]; unconvertedAccounts: FpAccount[]; fallbackItems: number; unconvertedItems: number;
  href: string; basis: string;
};
export type FinancialPositionUsd = {
  rows: FpRow[]; totalAssets: number; totalLiabilities: number; net: number;
  financeRate: number | null; fallbackUsd: number; unconvertedCdf: number; unconvertedAccountCount: number;
};

// A party's USD figure: its saved-rate USD + its unconverted CDF at the active Finance rate (when there is one). Rounded only for display, never here.
export function partyUsd(p: { usd: number; unconvertedCdf: number }, financeRate: number | null | undefined): { usd: number; fallbackUsd: number; fallbackCdf: number; unconvertedCdf: number } {
  const fb = validRate(financeRate);
  if (!fb || p.unconvertedCdf === 0) return { usd: p.usd + 0, fallbackUsd: 0, fallbackCdf: 0, unconvertedCdf: p.unconvertedCdf + 0 };
  const extra = p.unconvertedCdf / fb;
  return { usd: p.usd + extra + 0, fallbackUsd: extra + 0, fallbackCdf: p.unconvertedCdf + 0, unconvertedCdf: 0 };
}

export type FinancialPositionInput = {
  financeRate: number | null;
  cash: { usd: number; unconvertedCdf: number; fallbackItems: number; unconvertedItems: number; fallbackUsd?: number };
  suppliers?: PartyInput; branches?: PartyInput; customers?: PartyInput; declarers?: PartyInput;
  // Transport Payable = the Faraj General Report's figure (lib/drivers.ts getTransportPayablePosition): `usd` already resolved there (saved source rate → Finance fallback → unconverted).
  transport?: { usd: number; unconvertedCdf: number; fallbackItems: number; unconvertedItems: number };
};

const LINKS = {
  cash: "/reports/operations?slug=cash&auto=1", suppliers: "/reports/operations?slug=outstanding-balance&auto=1", branches: "/reports/operations?slug=branch-settlement&auto=1",
  customers: "/reports/operations?slug=customer-balance&auto=1", declarers: "/reports/operations?slug=declarer-balance&auto=1", transport: "/reports/operations?slug=transport&auto=1",
} as const;
const PARTY_BASIS = "USD at each transaction's saved rate; CDF with no saved rate at the active Finance → Exchange Rate (marked); with neither, listed as unconverted";

export function buildFinancialPositionUsd(input: FinancialPositionInput): FinancialPositionUsd {
  const fb = validRate(input.financeRate);
  const rows: FpRow[] = [];
  // Cash — the General Report's own historical valuation (lib/metrics.ts getCashHistorical): each CDF movement at its saved rate, else the Finance rate.
  rows.push({
    key: "cash", label: "Cash", usd: input.cash.usd + 0, fallbackUsd: input.cash.fallbackUsd ?? 0, fallbackCdf: 0, unconvertedCdf: input.cash.unconvertedCdf, fallbackAccounts: [], unconvertedAccounts: [],
    fallbackItems: input.cash.fallbackItems, unconvertedItems: input.cash.unconvertedItems, href: LINKS.cash, basis: "Cash book valued in USD: CDF movements at their saved rate, else the active Finance rate",
  });
  const party = (key: FpRow["key"], label: string, p: PartyInput | undefined) => {
    if (!p) return;
    const v = partyUsd(p, fb);
    const named = (p.accounts ?? []).filter((a) => a.cdf !== 0);
    rows.push({ key, label, usd: v.usd, fallbackUsd: v.fallbackUsd, fallbackCdf: v.fallbackCdf, unconvertedCdf: v.unconvertedCdf, fallbackAccounts: fb ? named : [], unconvertedAccounts: fb ? [] : named,
      fallbackItems: fb ? named.length : 0, unconvertedItems: fb ? 0 : named.length, href: LINKS[key as keyof typeof LINKS], basis: PARTY_BASIS });
  };
  party("suppliers", "Supplier Payables", input.suppliers); party("branches", "Branch Balances", input.branches); party("customers", "Customer Receivables", input.customers); party("declarers", "Declarer Balances", input.declarers);
  if (input.transport) rows.push({
    key: "transport", label: "Transport Payable", usd: input.transport.usd + 0, fallbackUsd: 0, fallbackCdf: 0, unconvertedCdf: input.transport.unconvertedCdf, fallbackAccounts: [], unconvertedAccounts: [],
    fallbackItems: input.transport.fallbackItems, unconvertedItems: input.transport.unconvertedItems, href: LINKS.transport, basis: "Same figure as the Faraj General Report: the sum of every driver's balance; CDF at its saved source rate, else the active Finance rate",
  });
  // Assets = categories whose USD figure is positive, liabilities = negative ones (the app's sign convention, never re-signed); Net = their sum.
  const totalAssets = rows.reduce((a, r) => a + (r.usd > 0 ? r.usd : 0), 0) + 0, totalLiabilities = rows.reduce((a, r) => a + (r.usd < 0 ? r.usd : 0), 0) + 0;
  return {
    rows, totalAssets, totalLiabilities, net: totalAssets + totalLiabilities + 0, financeRate: fb,
    fallbackUsd: rows.reduce((a, r) => a + r.fallbackUsd, 0) + 0, unconvertedCdf: rows.reduce((a, r) => a + r.unconvertedCdf, 0) + 0,
    unconvertedAccountCount: rows.reduce((a, r) => a + r.unconvertedItems, 0),
  };
}

// The one wording of the General Report's management view — the screen card, Print / PDF / Excel / CSV all describe the same four numbers with the same labels. Estimates carry "≈"; nothing here is an accounting balance.
export const MGMT_LABELS = { accounting: "Accounting USD Balance", unconverted: "Unconverted CDF", estimated: "Estimated USD Equivalent", consolidated: "Consolidated USD Management Value" } as const;
export const PARTY_LABELS = { suppliers: "Suppliers", branches: "Branches", customers: "Customers", declarers: "Declarers" } as const;
export type PartyKey = keyof typeof PARTY_LABELS;
export function managementExposureLines(m: Record<PartyKey, PartyManagement>, keys: PartyKey[], fmt: { usd: (n: number) => string; cdf: (n: number) => string }): string[] {
  const rate = keys.map((k) => m[k].financeRate).find((r) => r != null) ?? null;
  const head = `Management view of the party rows (estimates marked ≈ are NOT accounting balances; the rows above stay the saved-rate accounting balances) — ${rate ? `Finance → Exchange Rate ${rate.toLocaleString("en-US")} CDF per USD` : "no valid Finance → Exchange Rate is set, so unconverted CDF cannot be estimated"}`;
  const lines = keys.map((k) => {
    const v = m[k]; const who = v.accounts.slice(0, 6).map((a) => `${a.name} ${fmt.cdf(a.cdf)}`).join(", ") + (v.accounts.length > 6 ? ` +${v.accounts.length - 6} more` : "");
    return `${PARTY_LABELS[k]}: ${MGMT_LABELS.accounting} ${fmt.usd(v.accountingUsd)} · ${MGMT_LABELS.unconverted} ${v.unconvertedCdf === 0 ? "none" : fmt.cdf(v.unconvertedCdf)} · ${MGMT_LABELS.estimated} ${v.estimatedUsd == null ? "— (no Finance rate — NOT CONVERTED)" : v.unconvertedCdf === 0 ? "none" : `≈ ${fmt.usd(v.estimatedUsd)}`} · ${MGMT_LABELS.consolidated} ${fmt.usd(v.consolidatedUsd)}${who ? ` — accounts: ${who}` : ""}`;
  });
  const tot = keys.reduce((a, k) => a + m[k].consolidatedUsd, 0), acc = keys.reduce((a, k) => a + m[k].accountingUsd, 0);
  return [head, ...lines, `All shown parties: ${MGMT_LABELS.accounting} ${fmt.usd(acc)} · ${MGMT_LABELS.consolidated} ${fmt.usd(tot)}`];
}
