// Builds the one-continuous-table ledger rows every Statement of Account surface renders — the
// on-screen React table (components/reports/StatementLedger.tsx), the combined PDF, and the
// combined Excel export (app/api/statement/export/route.ts) all call these SAME functions, so
// the three can never disagree about what a row looks like or how a total was computed.
// Deliberately NOT in lib/statementReport.ts, which is `import "server-only"` and would break
// the client bundle if a client component imported it.
import { fmt, fmtDate, fmtQty, money } from "./format";
import { convertOneWay } from "./currencySettlementMath";
import type { CurrencyStatement, StatementRow } from "./statementReport";

// CDF always first, USD always second — a fixed display order for the multi-currency Totals/
// Closing Balance lines, independent of whichever order the underlying CurrencyStatement array
// happens to be in (never a data change, purely which line is listed first).
function byCdfFirst<T extends { currency: "CDF" | "USD" }>(a: T, b: T): number {
  return (a.currency === "CDF" ? 0 : 1) - (b.currency === "CDF" ? 0 : 1);
}

// Every amount carries both its display string (what the on-screen table and PDF cells render
// verbatim) and its raw number (what the Excel export writes as a real, sortable/summable cell
// with its own numFmt — an Excel cell holding the literal text "1,500,000" can't be summed or
// used in a pivot table, which defeats the point of an accounting export). Both come from the
// exact same underlying figure; adding the raw number never changes what's calculated or shown.
export type LedgerRow =
  | { kind: "separator"; entityName: string; openingLabel: string }
  | {
      kind: "data"; entityName: string; date: string; reference: string; description: string;
      // This row's own transaction currency — a row is always ONE currency (never both at
      // once); needed explicitly (not re-derived from a section/context) because a unified
      // (Currency = "Both") table interleaves CDF and USD rows in the same table with no
      // surrounding per-currency section to infer it from.
      currency: "CDF" | "USD";
      qty: string; qtyValue: number | null;
      unitValue: string; unitValueValue: number | null;
      debit: string; debitValue: number; credit: string; creditValue: number;
      balance: string; balanceValue: number; balanceNegative: boolean;
      // Purely informational (2026-09-03) — the transaction's own snapshotted rate, "—"/null
      // when none was recorded. Never included in debit/credit/balance above.
      rate: string; rateValue: number | null;
      equivalent: string; equivalentValue: number | null;
    }
  | {
      kind: "totals"; entityName: string;
      totalQty: string; totalQtyValue: number;
      // One entry per currency actually present in this entity's statement(s) — never combined
      // into a single mixed number (see buildUnifiedEntityLedgerRows below). The single-currency
      // path (buildEntityLedgerRows) always produces exactly one entry here.
      byCurrency: { currency: "CDF" | "USD"; totalDebit: string; totalDebitValue: number; totalCredit: string; totalCreditValue: number }[];
    }
  | {
      kind: "closing"; entityName: string;
      byCurrency: { currency: "CDF" | "USD"; closing: string; closingValue: number; closingNegative: boolean }[];
    };

export type SummaryRow = {
  entityName: string; currency: "CDF" | "USD";
  opening: string; openingValue: number; openingNegative: boolean;
  debit: string; debitValue: number; credit: string; creditValue: number;
  closing: string; closingValue: number; closingNegative: boolean;
};

// The canonical per-entity totals — a plain sum of that entity's OWN rows (never mixed with
// another entity) plus its own opening/closing balance, straight from the CurrencyStatement
// lib/statementReport.ts already computed via foldOpeningBalance/foldBranchGoodsBalance. Both
// the inline "TOTAL DEBIT/TOTAL CREDIT/CLOSING BALANCE" block after each entity's rows and the
// standalone Summary table at the end of the document call this SAME function, so the two can
// never disagree with each other or with the entity's own running balance.
export function buildSummaryRow(entityName: string, statement: CurrencyStatement): SummaryRow {
  const totalDebit = statement.rows.reduce((a, r) => a + r.debit, 0);
  const totalCredit = statement.rows.reduce((a, r) => a + r.credit, 0);
  return {
    entityName, currency: statement.currency,
    // money() (not bare fmt()) — every figure in this currency section must be unmistakably
    // CDF or USD on its own, never dependent on the reader having also read the report header
    // or section heading. Plain minus-sign notation, not accounting-style parentheses — matches
    // the sign convention every other Branch Outstanding Balance surface uses (Branch List/
    // Accounts/Reports), so this figure can never look different from the same number shown
    // elsewhere even though the two are mathematically identical (fixed 2026-08-29 at the
    // business's explicit request: one visible sign convention system-wide).
    opening: money(statement.openingBalance, statement.currency), openingValue: statement.openingBalance, openingNegative: statement.openingBalance < 0,
    debit: money(totalDebit, statement.currency), debitValue: totalDebit, credit: money(totalCredit, statement.currency), creditValue: totalCredit,
    closing: money(statement.closingBalance, statement.currency), closingValue: statement.closingBalance, closingNegative: statement.closingBalance < 0,
  };
}

// One transaction row — shared by the single-currency path (buildEntityLedgerRows) and the
// unified multi-currency path (buildUnifiedEntityLedgerRows) below, so a row looks byte-identical
// either way; only which OTHER rows surround it (sectioned per currency vs. merged chronologically)
// differs between the two callers.
function buildDataRow(entityName: string, statement: CurrencyStatement, r: StatementRow): LedgerRow {
  // Equivalent is derived from whichever side (debit/credit) actually carries this row's real
  // amount in its OWN currency (statement.currency) — never a second, independently-entered
  // figure, so it can never disagree with debit/credit. Always uses the transaction's OWN
  // snapshotted exchangeRate (r.exchangeRate) — never recalculated from today's rate — and the
  // resulting string always names the OTHER currency explicitly ("CDF 55,100,000,000"), never
  // a bare number, so it can never be mistaken for a same-currency figure.
  const originalAmount = r.debit || r.credit;
  const equivalentValue = r.exchangeRate ? convertOneWay(originalAmount, statement.currency, r.exchangeRate) : null;
  const otherCurrency = statement.currency === "USD" ? "CDF" : "USD";
  return {
    kind: "data", entityName, date: fmtDate(r.date), reference: r.reference, description: r.description,
    currency: statement.currency,
    qty: r.quantity != null ? fmtQty(r.quantity) : "—", qtyValue: r.quantity ?? null,
    // Unit Value follows the transaction's OWN currency (statement.currency) — never the
    // equivalent currency, even though an equivalent figure exists alongside it.
    unitValue: r.unitValue != null ? money(r.unitValue, statement.currency) : "—", unitValueValue: r.unitValue ?? null,
    debit: r.debit ? money(r.debit, statement.currency) : "—", debitValue: r.debit,
    credit: r.credit ? money(r.credit, statement.currency) : "—", creditValue: r.credit,
    balance: money(r.balance, statement.currency), balanceValue: r.balance, balanceNegative: r.balance < 0,
    rate: r.exchangeRate ? fmt(r.exchangeRate) : "—", rateValue: r.exchangeRate ?? null,
    equivalent: equivalentValue !== null ? `${otherCurrency} ${fmt(equivalentValue)}` : "—", equivalentValue,
  };
}

// One entity's full block: a separator ("SUPPLIER: ABC SUPPLIER"), an Opening Balance row, every
// transaction, then that SAME entity's own Total Debit/Total Credit/Closing Balance — never a
// balance carried into or combined with the next entity, since each CurrencyStatement already
// came from its own independent foldOpeningBalance/foldBranchGoodsBalance call. The Opening
// row's Debit column shows the balance's absolute magnitude (a label, not a signed
// contribution); the Balance column is the only place the sign lives.
export function buildEntityLedgerRows(entityName: string, statement: CurrencyStatement): LedgerRow[] {
  const summary = buildSummaryRow(entityName, statement);
  // summary.opening already carries its own currency marker (money()) — no redundant
  // " USD"/" CDF" suffix appended here anymore.
  const rows: LedgerRow[] = [{ kind: "separator", entityName, openingLabel: `Opening Balance: ${summary.opening}` }];
  const openingDebitValue = Math.abs(statement.openingBalance);
  rows.push({
    kind: "data", entityName, date: "Opening", reference: "—", description: "Opening Balance",
    currency: statement.currency,
    qty: "—", qtyValue: null,
    unitValue: "—", unitValueValue: null,
    debit: statement.openingBalance !== 0 ? money(openingDebitValue, statement.currency) : "—", debitValue: openingDebitValue,
    credit: "—", creditValue: 0,
    balance: summary.opening, balanceValue: statement.openingBalance, balanceNegative: summary.openingNegative,
    rate: "—", rateValue: null, equivalent: "—", equivalentValue: null,
  });
  for (const r of statement.rows) rows.push(buildDataRow(entityName, statement, r));
  rows.push({
    kind: "totals", entityName,
    totalQty: statement.totalGoodsQuantity ? fmtQty(statement.totalGoodsQuantity) : "—", totalQtyValue: statement.totalGoodsQuantity,
    byCurrency: [{ currency: statement.currency, totalDebit: summary.debit, totalDebitValue: summary.debitValue, totalCredit: summary.credit, totalCreditValue: summary.creditValue }],
  });
  rows.push({
    kind: "closing", entityName,
    byCurrency: [{ currency: statement.currency, closing: summary.closing, closingValue: summary.closingValue, closingNegative: summary.closingNegative }],
  });
  return rows;
}

export function buildLedgerRows(entities: { name: string; statement: CurrencyStatement }[]): LedgerRow[] {
  return entities.flatMap((e) => buildEntityLedgerRows(e.name, e.statement));
}

// The unified (Currency = "Both") equivalent of buildEntityLedgerRows — ONE table per entity
// instead of one table per currency: opening balances for every currency shown together up
// front, every transaction from every currency merged into one chronological ledger (never CDF
// rows first then USD rows), and one Total/Closing block whose figures stay a list of per-
// currency amounts (never summed across currencies — a CDF total and a USD total are different
// monetary units, exactly like buildEntityLedgerRows' own single-currency totals, just one entry
// per currency instead of always exactly one).
export function buildUnifiedEntityLedgerRows(entityName: string, statements: CurrencyStatement[]): LedgerRow[] {
  // Nothing to unify — same single-currency output as buildEntityLedgerRows/buildLedgerRows.
  if (statements.length <= 1) return statements.flatMap((s) => buildEntityLedgerRows(entityName, s));

  const summaries = statements.map((s) => buildSummaryRow(entityName, s));
  const rows: LedgerRow[] = [{
    kind: "separator", entityName,
    openingLabel: `Opening Balance:\n${summaries.map((s) => s.opening).join("\n")}`,
  }];

  // One "Opening Balance" data row per currency (same convention buildEntityLedgerRows uses for
  // a single currency), so the merged chronological rows below still start from a visible,
  // explicit opening point for EACH currency's own running balance.
  statements.forEach((statement, i) => {
    const summary = summaries[i];
    const openingDebitValue = Math.abs(statement.openingBalance);
    rows.push({
      kind: "data", entityName, date: "Opening", reference: "—", description: `Opening Balance — ${statement.currency}`,
      currency: statement.currency,
      qty: "—", qtyValue: null, unitValue: "—", unitValueValue: null,
      debit: statement.openingBalance !== 0 ? money(openingDebitValue, statement.currency) : "—", debitValue: openingDebitValue,
      credit: "—", creditValue: 0,
      balance: summary.opening, balanceValue: statement.openingBalance, balanceNegative: summary.openingNegative,
      rate: "—", rateValue: null, equivalent: "—", equivalentValue: null,
    });
  });

  // Merge every currency's own already-chronologically-sorted rows into ONE list, each row still
  // built from its OWN CurrencyStatement (buildDataRow), so debit/credit/balance/rate/equivalent
  // stay in that row's own currency — never blended with the other. A single stable sort by date
  // (Array.prototype.sort is stable) preserves each currency's own internal same-date order,
  // satisfying "stable ordering on ties" without inventing a second tiebreak rule.
  const merged = statements.flatMap((s) => s.rows.map((row) => ({ statement: s, row })));
  merged.sort((a, b) => a.row.date.getTime() - b.row.date.getTime());
  for (const { statement, row } of merged) rows.push(buildDataRow(entityName, statement, row));

  // Qty is a physical unit count, not a monetary amount — summing it across currencies is valid
  // (unlike Debit/Credit/Closing below, which stay one entry per currency, never added together).
  const totalQtyValue = statements.reduce((a, s) => a + s.totalGoodsQuantity, 0);
  rows.push({
    kind: "totals", entityName,
    totalQty: totalQtyValue ? fmtQty(totalQtyValue) : "—", totalQtyValue,
    byCurrency: statements.map((s, i) => ({
      currency: s.currency, totalDebit: summaries[i].debit, totalDebitValue: summaries[i].debitValue,
      totalCredit: summaries[i].credit, totalCreditValue: summaries[i].creditValue,
    })).sort(byCdfFirst),
  });
  rows.push({
    kind: "closing", entityName,
    byCurrency: statements.map((s, i) => ({ currency: s.currency, closing: summaries[i].closing, closingValue: summaries[i].closingValue, closingNegative: summaries[i].closingNegative })).sort(byCdfFirst),
  });
  return rows;
}

export function buildUnifiedLedgerRows(entities: { name: string; statements: CurrencyStatement[] }[]): LedgerRow[] {
  return entities.flatMap((e) => buildUnifiedEntityLedgerRows(e.name, e.statements));
}

// The statement header's currency line — derived from the ACTUALLY rendered sections (never the
// raw currency filter value), so a filter that still renders both currencies' sections (see
// selectStatements in lib/statementReport.ts, which only guarantees the requested currency
// appears, never suppresses the other one) is reflected honestly instead of overstating a single
// currency. Shared by the on-screen header, PDF subtitle, and Excel metadata row so the three can
// never disagree about which currencies the statement actually contains.
export function statementCurrencyLine(sections: { currency: "CDF" | "USD" }[]): string | undefined {
  if (sections.length === 0) return undefined;
  const currencies = sections.map((s) => s.currency);
  return `${currencies.length > 1 ? "Currencies" : "Currency"}: ${currencies.join(" · ")}`;
}
