// Builds the one-continuous-table ledger rows every Statement of Account surface renders — the
// on-screen React table (components/reports/StatementLedger.tsx), the combined PDF, and the
// combined Excel export (app/api/statement/export/route.ts) all call these SAME functions, so
// the three can never disagree about what a row looks like or how a total was computed.
// Deliberately NOT in lib/statementReport.ts, which is `import "server-only"` and would break
// the client bundle if a client component imported it.
import { fmt, fmtDate, fmtQty } from "./format";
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
  | { kind: "closing"; entityName: string; closing: string; closingValue: number; closingNegative: boolean }
  | { kind: "goodsSummaryHeader"; entityName: string }
  | { kind: "goodsSummaryRow"; entityName: string; productName: string; qty: string; qtyValue: number };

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
    // Plain minus-sign notation (fmt), not accounting-style parentheses — matches the sign
    // convention every other Branch Outstanding Balance surface uses (Branch List/Accounts/
    // Reports), so this figure can never look different from the same number shown elsewhere
    // even though the two are mathematically identical (fixed 2026-08-29 at the business's
    // explicit request: one visible sign convention system-wide).
    opening: fmt(statement.openingBalance), openingValue: statement.openingBalance, openingNegative: statement.openingBalance < 0,
    debit: fmt(totalDebit), debitValue: totalDebit, credit: fmt(totalCredit), creditValue: totalCredit,
    closing: fmt(statement.closingBalance), closingValue: statement.closingBalance, closingNegative: statement.closingBalance < 0,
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
  const rows: LedgerRow[] = [{ kind: "separator", entityName, openingLabel: `Opening Balance: ${summary.opening} ${statement.currency}` }];
  const openingDebitValue = Math.abs(statement.openingBalance);
  rows.push({
    kind: "data", entityName, date: "Opening", reference: "—", description: "Opening Balance",
    qty: "—", qtyValue: null,
    unitValue: "—", unitValueValue: null,
    debit: statement.openingBalance !== 0 ? fmt(openingDebitValue) : "—", debitValue: openingDebitValue,
    credit: "—", creditValue: 0,
    balance: summary.opening, balanceValue: statement.openingBalance, balanceNegative: summary.openingNegative,
    rate: "—", rateValue: null, equivalent: "—", equivalentValue: null,
  });
  for (const r of statement.rows) {
    // Equivalent is derived from whichever side (debit/credit) actually carries this row's real
    // amount in its OWN currency (statement.currency) — never a second, independently-entered
    // figure, so it can never disagree with debit/credit.
    const originalAmount = r.debit || r.credit;
    const equivalentValue = r.exchangeRate ? convertOneWay(originalAmount, statement.currency, r.exchangeRate) : null;
    const otherCurrency = statement.currency === "USD" ? "CDF" : "USD";
    rows.push({
      kind: "data", entityName, date: fmtDate(r.date), reference: r.reference, description: r.description,
      qty: r.quantity != null ? fmtQty(r.quantity) : "—", qtyValue: r.quantity ?? null,
      unitValue: r.unitValue != null ? fmt(r.unitValue) : "—", unitValueValue: r.unitValue ?? null,
      debit: r.debit ? fmt(r.debit) : "—", debitValue: r.debit, credit: r.credit ? fmt(r.credit) : "—", creditValue: r.credit,
      balance: fmt(r.balance), balanceValue: r.balance, balanceNegative: r.balance < 0,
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

  // Goods Summary — a per-product quantity rollup of this entity's own goods rows in this
  // currency section only (never combined across currencies or entities), informational only,
  // omitted entirely when nothing here carried a product (e.g. a payments-only period).
  const qtyByProduct = new Map<string, number>();
  for (const r of statement.rows) {
    if (!r.productName) continue;
    qtyByProduct.set(r.productName, (qtyByProduct.get(r.productName) ?? 0) + (r.quantity ?? 0));
  }
  if (qtyByProduct.size > 0) {
    rows.push({ kind: "goodsSummaryHeader", entityName });
    for (const productName of [...qtyByProduct.keys()].sort((a, b) => a.localeCompare(b))) {
      const qty = qtyByProduct.get(productName)!;
      rows.push({ kind: "goodsSummaryRow", entityName, productName, qty: fmtQty(qty), qtyValue: qty });
    }
  }
  return rows;
}

export function buildLedgerRows(entities: { name: string; statement: CurrencyStatement }[]): LedgerRow[] {
  return entities.flatMap((e) => buildEntityLedgerRows(e.name, e.statement));
}
