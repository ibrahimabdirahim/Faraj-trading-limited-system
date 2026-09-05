// Builds the one-continuous-table ledger rows every Statement of Account surface renders — the
// on-screen React table (components/reports/StatementLedger.tsx), the combined PDF, and the
// combined Excel export (app/api/statement/export/route.ts) all call these SAME functions, so
// the three can never disagree about what a row looks like or how a total was computed.
// Deliberately NOT in lib/statementReport.ts, which is `import "server-only"` and would break
// the client bundle if a client component imported it.
import { fmt, fmtDate, fmtQty, money } from "./format";
import { convertOneWay } from "./currencySettlementMath";
import type { CurrencyStatement } from "./statementReport";

// Every amount carries both its display string (what the on-screen table and PDF cells render
// verbatim) and its raw number (what the Excel export writes as a real, sortable/summable cell
// with its own numFmt — an Excel cell holding the literal text "1,500,000" can't be summed or
// used in a pivot table, which defeats the point of an accounting export). Both come from the
// exact same underlying figure; adding the raw number never changes what's calculated or shown.
export type LedgerRow =
  | { kind: "separator"; entityName: string; openingLabel: string }
  | {
      kind: "data"; entityName: string; date: string; reference: string; description: string;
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
      totalDebit: string; totalDebitValue: number; totalCredit: string; totalCreditValue: number;
    }
  | { kind: "closing"; entityName: string; closing: string; closingValue: number; closingNegative: boolean };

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
    qty: "—", qtyValue: null,
    unitValue: "—", unitValueValue: null,
    debit: statement.openingBalance !== 0 ? money(openingDebitValue, statement.currency) : "—", debitValue: openingDebitValue,
    credit: "—", creditValue: 0,
    balance: summary.opening, balanceValue: statement.openingBalance, balanceNegative: summary.openingNegative,
    rate: "—", rateValue: null, equivalent: "—", equivalentValue: null,
  });
  for (const r of statement.rows) {
    // Equivalent is derived from whichever side (debit/credit) actually carries this row's real
    // amount in its OWN currency (statement.currency) — never a second, independently-entered
    // figure, so it can never disagree with debit/credit. Always uses the transaction's OWN
    // snapshotted exchangeRate (r.exchangeRate) — never recalculated from today's rate — and the
    // resulting string always names the OTHER currency explicitly ("CDF 55,100,000,000"), never
    // a bare number, so it can never be mistaken for a same-currency figure.
    const originalAmount = r.debit || r.credit;
    const equivalentValue = r.exchangeRate ? convertOneWay(originalAmount, statement.currency, r.exchangeRate) : null;
    const otherCurrency = statement.currency === "USD" ? "CDF" : "USD";
    rows.push({
      kind: "data", entityName, date: fmtDate(r.date), reference: r.reference, description: r.description,
      qty: r.quantity != null ? fmtQty(r.quantity) : "—", qtyValue: r.quantity ?? null,
      // Unit Value follows the transaction's OWN currency (statement.currency) — never the
      // equivalent currency, even though an equivalent figure exists alongside it.
      unitValue: r.unitValue != null ? money(r.unitValue, statement.currency) : "—", unitValueValue: r.unitValue ?? null,
      debit: r.debit ? money(r.debit, statement.currency) : "—", debitValue: r.debit,
      credit: r.credit ? money(r.credit, statement.currency) : "—", creditValue: r.credit,
      balance: money(r.balance, statement.currency), balanceValue: r.balance, balanceNegative: r.balance < 0,
      rate: r.exchangeRate ? fmt(r.exchangeRate) : "—", rateValue: r.exchangeRate ?? null,
      equivalent: equivalentValue !== null ? `${otherCurrency} ${fmt(equivalentValue)}` : "—", equivalentValue,
    });
  }
  rows.push({
    kind: "totals", entityName,
    totalQty: statement.totalGoodsQuantity ? fmtQty(statement.totalGoodsQuantity) : "—", totalQtyValue: statement.totalGoodsQuantity,
    totalDebit: summary.debit, totalDebitValue: summary.debitValue, totalCredit: summary.credit, totalCreditValue: summary.creditValue,
  });
  rows.push({ kind: "closing", entityName, closing: summary.closing, closingValue: summary.closingValue, closingNegative: summary.closingNegative });
  return rows;
}

export function buildLedgerRows(entities: { name: string; statement: CurrencyStatement }[]): LedgerRow[] {
  return entities.flatMap((e) => buildEntityLedgerRows(e.name, e.statement));
}
