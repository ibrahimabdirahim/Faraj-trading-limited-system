// Builds the one-continuous-table ledger rows every Statement of Account surface renders — the
// on-screen React table (components/reports/StatementLedger.tsx), the combined PDF, and the
// combined Excel export (app/api/statement/export/route.ts) all call these SAME functions, so
// the three can never disagree about what a row looks like or how a total was computed.
// Deliberately NOT in lib/statementReport.ts, which is `import "server-only"` and would break
// the client bundle if a client component imported it.
//
// Currency architecture (2026-09-06): a statement is always ENTIRELY one currency — there is no
// "Both Currencies" mixed table. A CDF Statement's opening/running/closing balance is exactly
// foldOpeningBalance's/foldBranchGoodsBalance's own CDF-native fold (untouched, unchanged,
// identical to Supplier Balance/Branch Goods Outstanding shown everywhere else) — a USD
// transaction NEVER contributes to it. A USD transaction can still APPEAR as an extra reference
// row in the CDF statement (see buildReferenceRow) showing its stored-rate CDF equivalent, purely
// for visibility — its Balance cell stays "—" because it does not participate in this statement's
// own running total.
import { fmt, fmtDate, fmtQty, money } from "./format";
import { convertOneWay } from "./currencySettlementMath";
import { declarerEquivalent } from "./declarerEquivalent";
import type { CurrencyStatement, StatementRow } from "./statementReport";

// Every amount carries both its display string (what the on-screen table and PDF cells render
// verbatim) and its raw number (what the Excel export writes as a real, sortable/summable cell
// with its own numFmt — an Excel cell holding the literal text "1,500,000" can't be summed or
// used in a pivot table, which defeats the point of an accounting export). Both come from the
// exact same underlying figure; adding the raw number never changes what's calculated or shown.
export type LedgerRow =
  | { kind: "separator"; entityName: string; openingLabel: string }
  | {
      kind: "data"; entityName: string; date: string; reference: string; description: string;
      // This row's own transaction currency — a row is always ONE currency (never both at once).
      // For a native row this is the statement's own currency; for a cross-currency reference row
      // (see buildReferenceRow) it's still the STATEMENT's currency, since debit/credit there are
      // already the converted equivalent, not the original transaction's own currency.
      currency: "CDF" | "USD";
      qty: string; qtyValue: number | null;
      unitValue: string; unitValueValue: number | null;
      debit: string; debitValue: number; credit: string; creditValue: number;
      // null (rendered "—") only for a cross-currency reference row — it never participated in
      // this statement's own running balance, so there is no meaningful number to report, real or
      // fabricated. Every native row always has a real balanceValue, exactly as before.
      balance: string; balanceValue: number | null; balanceNegative: boolean;
      // Purely informational (2026-09-03) — the transaction's own snapshotted rate, "—"/null
      // when none was recorded. Never included in debit/credit/balance above.
      rate: string; rateValue: number | null;
      equivalent: string; equivalentValue: number | null;
      // ORIGINAL TRANSACTION CURRENCY + AMOUNT (2026-11-02): the transaction exactly as it was recorded — a USD purchase read in the CDF statement still says
      // "$500", never only its converted 1,400,000 FC. null amount (rendered "—") only for the Opening Balance row. Debit/Credit stay the statement
      // currency's own figure (what the running balance uses).
      originalCurrency: "CDF" | "USD" | null; original: string; originalValue: number | null;
      // Declarer Statement presentation (2026-11-30): equivalentDecimals keeps cents on a USD equivalent; noUnitEquivalent = the unit value is not in this row's currency.
      equivalentDecimals?: number; noUnitEquivalent?: boolean;
    }
  | {
      kind: "totals"; entityName: string;
      totalQty: string; totalQtyValue: number;
      // Always exactly one entry — a statement is always one currency — but kept as an array
      // (not a flat value) so the on-screen/PDF/Excel renderers built for the array shape need no
      // further change.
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
// Every statement kind carries the same canonical signed balance (negative = the concerning
// side), so nothing here is special-cased per entity.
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

// One NATIVE transaction row — the row's own currency matches the statement it came from, its
// balance is a real, meaningful point in that statement's own running total.
function buildDataRow(entityName: string, statement: CurrencyStatement, r: StatementRow): LedgerRow {
  // Equivalent is derived from whichever side (debit/credit) actually carries this row's real
  // amount in its OWN currency (statement.currency) — never a second, independently-entered
  // figure, so it can never disagree with debit/credit. Always uses the transaction's OWN
  // snapshotted exchangeRate (r.exchangeRate) — never recalculated from today's rate — and the
  // resulting string always names the OTHER currency explicitly ("CDF 55,100,000,000"), never
  // a bare number, so it can never be mistaken for a same-currency figure.
  const originalAmount = r.debit || r.credit;
  const otherCurrency = statement.currency === "USD" ? "CDF" : "USD";
  // An EQUIVALENT row ("… (CDF equivalent)", "Sale (equivalent)") is the cross-converted half of a transaction that was recorded in the OTHER currency: its
  // original is that other-currency amount, recovered with the row's own stored rate (the exact inverse of the conversion that built it — never today's rate).
  const isEquivalent = isEquivalentRow(r.description);
  const originalCurrency: "CDF" | "USD" = isEquivalent ? otherCurrency : statement.currency;
  const originalValue = isEquivalent ? (r.exchangeRate ? convertOneWay(originalAmount, statement.currency, r.exchangeRate) : null) : originalAmount;
  // Equivalent = this transaction expressed in the currency it was NOT recorded in, at its own rate: for a native row that is the other currency; for an
  // equivalent row it is the statement-currency figure itself (what Debit/Credit show).
  const equivalentValue = r.exchangeRate ? (isEquivalent ? originalAmount : convertOneWay(originalAmount, statement.currency, r.exchangeRate)) : null;
  const equivalentCurrency = isEquivalent ? statement.currency : otherCurrency;
  const base: LedgerRow = {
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
    equivalent: equivalentValue !== null ? `${equivalentCurrency} ${fmt(equivalentValue)}` : "—", equivalentValue,
    originalCurrency, original: originalValue != null && (r.debit || r.credit) ? money(originalValue, originalCurrency) : "—", originalValue: originalValue != null && (r.debit || r.credit) ? originalValue : null,
  };
  return r.declarerRow ? { ...base, ...declarerPresentation(r, statement.currency) } : base;
}

// DECLARER STATEMENT presentation (2026-11-30). Shows what the row itself already records; changes no debit, credit, balance, total or conversion.
//  · Equivalent = the row's money in the OTHER currency (lib/declarerEquivalent.ts); a USD figure keeps its cents;
//  · an equivalent row of a dispatch priced in the other currency also shows its quantity and declaration value.
function declarerPresentation(r: StatementRow, ledgerCurrency: "CDF" | "USD") {
  const other: "CDF" | "USD" = ledgerCurrency === "USD" ? "CDF" : "USD";
  const equivalentValue = r.equivalentTotal !== undefined ? r.equivalentTotal : declarerEquivalent(r, ledgerCurrency);
  // A dispatch priced in the other currency: the quantity and declaration value behind this equivalent row (in their own currency).
  const goods = r.shownGoods ? { qty: fmtQty(r.shownGoods.quantity), qtyValue: r.shownGoods.quantity, unitValue: r.shownGoods.total ? money(r.debit, ledgerCurrency) : unitInLedger(r.shownGoods.unitValue, other, ledgerCurrency, r.exchangeRate).text, unitValueValue: r.shownGoods.total ? r.debit : unitInLedger(r.shownGoods.unitValue, other, ledgerCurrency, r.exchangeRate).value, noUnitEquivalent: true } : {};
  // ONE shared rule (2026-12-03): the Declaration Value cell shows the selected statement currency ONLY — the other currency lives in the Equivalent column, never as a second line under it.
  return { ...goods, noUnitEquivalent: true, ...declarerEquivalentCell(equivalentValue, other) };
}
// Declaration Value is ALWAYS in the statement's own currency (2026-12-04). A per-unit fee recorded in the other currency is converted at the row's OWN saved rate (never today's);
// no saved rate = a dash — never the other currency's figure and never an invented conversion.
function unitInLedger(value: number, from: "CDF" | "USD", to: "CDF" | "USD", rate: number | null | undefined): { text: string; value: number | null } {
  if (from === to) return { text: money(value, to), value };
  if (!rate) return { text: "—", value: null };
  const converted = convertOneWay(value, from, rate);
  if (converted === null) return { text: "—", value: null };
  return { text: money(converted, to), value: converted };
}
function declarerEquivalentCell(value: number | null, currency: "CDF" | "USD") {
  const decimals = currency === "USD" ? 2 : 0;
  return { equivalentValue: value, equivalentDecimals: decimals, equivalent: value !== null ? `${currency} ${fmt(value, decimals)}` : "—" };
}

// True for the cross-converted half of a two-currency transaction (the builders word it "… (CDF equivalent)", "… (USD equivalent)" or "Sale (equivalent)").
function isEquivalentRow(description: string): boolean {
  return /equivalent\)/i.test(description);
}

// One CROSS-CURRENCY reference row — an otherStatement transaction (e.g. a USD purchase) shown inside the PRIMARY currency's statement (e.g. CDF).
// 2026-11-02: the row now carries the transaction EXACTLY AS RECORDED — its original currency and amount (Original Amount), its product, quantity and unit
// value in that original currency — and, only where the transaction stored its own historical rate, the converted figure in Debit/Credit with that rate
// shown. A transaction that stored NO rate is still listed (it used to vanish from the other currency's statement altogether): Debit/Credit read "—"
// and the description says "no recorded rate" — a rate is never invented or taken from today. Balance is always "—": this row never participated in,
// and never changes, the primary statement's own running total (that stays exactly foldOpeningBalance's/foldBranchGoodsBalance's untouched
// native-currency fold) — see this file's own header comment for why.
function buildReferenceRow(entityName: string, primaryCurrency: "CDF" | "USD", otherStatement: CurrencyStatement, r: StatementRow): LedgerRow {
  const row = referenceRow(entityName, primaryCurrency, otherStatement, r);
  if (!r.declarerRow || row.kind !== "data") return row;
  // A Goods Received row seen from the OTHER currency's statement (2026-12-03): its Declaration Value is shown as the MAIN figure in this statement's currency, converted at the purchase's own saved rate
  // (never today's), with the original total in the Equivalent column. No saved rate = a dash — never an invented or zero conversion. It owes nothing, so no debit / credit / balance is touched.
  if (r.receivedGoods) {
    const total = r.unitValue ?? 0;
    const converted = r.exchangeRate && total ? convertOneWay(total, otherStatement.currency, r.exchangeRate) : null;
    return { ...row, unitValue: converted !== null ? money(converted, primaryCurrency) : "—", unitValueValue: converted, noUnitEquivalent: true, ...declarerEquivalentCell(total || null, otherStatement.currency), debit: "—", debitValue: 0, credit: "—", creditValue: 0, original: "—", originalValue: null };
  }
  // A purchase charge with no saved rate seen from the other currency's statement: Declaration Value is a dash (never an invented conversion, never the other currency's figure); the original total stays visible in Equivalent.
  if (r.purchaseCharge && !r.exchangeRate) return { ...row, unitValue: "—", unitValueValue: null, noUnitEquivalent: true, ...declarerEquivalentCell(r.debit || null, otherStatement.currency) };
  // A pre-rule dispatch row of the other currency: its per-unit Declaration Value is converted into THIS statement's currency at the row's own saved rate (dash if none).
  const unit = r.unitValue != null ? unitInLedger(r.unitValue, otherStatement.currency, primaryCurrency, r.exchangeRate) : null;
  if (unit) { row.unitValue = unit.text; row.unitValueValue = unit.value; }
  // Here Debit / Credit are the converted figure in this statement's currency, so the equivalent in the other currency is the amount as recorded — only where it was converted.
  const recorded = row.debitValue || row.creditValue ? r.debit || r.credit : null;
  return { ...row, noUnitEquivalent: true, ...declarerEquivalentCell(recorded, otherStatement.currency) };
}

function referenceRow(entityName: string, primaryCurrency: "CDF" | "USD", otherStatement: CurrencyStatement, r: StatementRow): LedgerRow {
  const originalAmount = r.debit || r.credit;
  const convertedAmount = r.exchangeRate ? convertOneWay(originalAmount, otherStatement.currency, r.exchangeRate) : null;
  return {
    kind: "data", entityName, date: fmtDate(r.date), reference: r.reference,
    description: !originalAmount ? r.description : convertedAmount !== null ? `${r.description} (converted)` : `${r.description} (${otherStatement.currency} — no recorded rate)`,
    currency: primaryCurrency,
    qty: r.quantity != null ? fmtQty(r.quantity) : "—", qtyValue: r.quantity ?? null,
    // The unit value stays in the transaction's OWN currency (money() names it) — never converted, never blanked.
    unitValue: r.unitValue != null ? money(r.unitValue, otherStatement.currency) : "—", unitValueValue: r.unitValue ?? null,
    debit: r.debit && convertedAmount !== null ? money(convertedAmount, primaryCurrency) : "—", debitValue: r.debit && convertedAmount !== null ? convertedAmount : 0,
    credit: r.credit && convertedAmount !== null ? money(convertedAmount, primaryCurrency) : "—", creditValue: r.credit && convertedAmount !== null ? convertedAmount : 0,
    balance: "—", balanceValue: null, balanceNegative: false,
    rate: r.exchangeRate ? fmt(r.exchangeRate) : "—", rateValue: r.exchangeRate ?? null,
    // Equivalent = the amount in the currency it was NOT recorded in (here the statement currency) at its own rate.
    equivalent: convertedAmount !== null ? `${primaryCurrency} ${fmt(convertedAmount)}` : "—", equivalentValue: convertedAmount,
    originalCurrency: otherStatement.currency, original: originalAmount ? money(originalAmount, otherStatement.currency) : "—", originalValue: originalAmount || null,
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
  const rows: LedgerRow[] = [{ kind: "separator", entityName, openingLabel: `Opening Balance: ${summary.opening}${statement.openingNote ? ` (${statement.openingNote})` : ""}` }];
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
    originalCurrency: null, original: "—", originalValue: null,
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

// The CDF-only (or USD-only) statement for one entity, WITH the other currency's transactions
// shown as extra, chronologically-interleaved reference rows (see buildReferenceRow). Opening,
// every native row's running balance, totals, and closing are exactly buildEntityLedgerRows'
// own untouched output for the primary currency — nothing here recalculates them. A transaction
// with no stored exchange rate is still listed (original currency and amount, converted figure "—"); a rate is never fabricated.
export function buildCrossCurrencyEntityLedgerRows(entityName: string, statements: CurrencyStatement[], primaryCurrency: "CDF" | "USD"): LedgerRow[] {
  const primary = statements.find((s) => s.currency === primaryCurrency)
    ?? { currency: primaryCurrency, openingBalance: 0, rows: [], totalGoods: 0, totalPayments: 0, totalSettlements: 0, totalCashReceived: 0, totalGoodsQuantity: 0, closingBalance: 0 };
  const other = statements.find((s) => s.currency !== primaryCurrency);
  if (!other || other.rows.length === 0) return buildEntityLedgerRows(entityName, primary);

  const summary = buildSummaryRow(entityName, primary);
  const rows: LedgerRow[] = [{ kind: "separator", entityName, openingLabel: `Opening Balance: ${summary.opening}${primary.openingNote ? ` (${primary.openingNote})` : ""}` }];
  const openingDebitValue = Math.abs(primary.openingBalance);
  rows.push({
    kind: "data", entityName, date: "Opening", reference: "—", description: "Opening Balance",
    currency: primaryCurrency,
    qty: "—", qtyValue: null, unitValue: "—", unitValueValue: null,
    debit: primary.openingBalance !== 0 ? money(openingDebitValue, primaryCurrency) : "—", debitValue: openingDebitValue,
    credit: "—", creditValue: 0,
    balance: summary.opening, balanceValue: primary.openingBalance, balanceNegative: summary.openingNegative,
    rate: "—", rateValue: null, equivalent: "—", equivalentValue: null,
    originalCurrency: null, original: "—", originalValue: null,
  });

  // A "both"-direction payment (2026-09-06 — see applyCurrencySettlementDirection's own "both"
  // comment) genuinely settles BOTH currencies at once, so it already has a REAL native row in
  // BOTH primary.rows and other.rows for the exact same payment (same `reference`) — unlike a
  // Goods Dispatch/Purchase or a legacy single-direction settlement, which only ever has a real
  // row in ONE currency's array. Without this exclusion, that payment's other.rows entry would
  // ALSO get turned into a "(converted)" reference row below, duplicating the native row already
  // shown from primary.rows — the exact same transaction rendered twice. Matched by `reference`
  // (always unique per payment — see paymentNumber/branchPaymentNumber) rather than by amount, so
  // a same-day payment for a different, unrelated amount can never suppress the wrong row.
  const primaryPaymentRefs = new Set(primary.rows.filter((r) => r.kind === "payment").map((r) => r.reference));
  // Same duplicate-suppression, generalized (2026-09-07) to Goods Dispatch — a dispatch now also
  // gets a REAL native row in BOTH primary.rows and other.rows (see buildBranchStatement's
  // dispatch loop / Entry.dualCurrency's own comment), same shape as a "both"-direction payment
  // above. Matched via the `dualCurrency` flag rather than broadening the `kind === "payment"`
  // check above to `"goods"` — a Goods Dispatch and a Supplier Purchase share `kind: "goods"`, and
  // a Purchase's own `reference` (invoiceNumber, often blank/"—") is NOT guaranteed unique the way
  // a payment's or a dispatch's (branchDispatchNumber) is; a bare kind+reference match could
  // wrongly suppress an unrelated Purchase's real reference row. `dualCurrency` is only ever set
  // on dispatch entries (never on Purchase/Settlement/plain-Payment entries), so this can't
  // collide with that case regardless of reference uniqueness.
  const primaryDualCurrencyRefs = new Set(primary.rows.filter((r) => r.dualCurrency).map((r) => r.reference));

  // Merge the primary currency's own real rows (buildDataRow — real balance, exactly as
  // buildEntityLedgerRows produces) with the other currency's rows shown as reference-only
  // (buildReferenceRow — balance "—", never affects the running total), sorted chronologically
  // together. A stable sort (Array.prototype.sort) keeps same-date rows in each source's own
  // original relative order.
  type Merged = { date: Date; row: LedgerRow };
  const merged: Merged[] = [
    ...primary.rows.map((r): Merged => ({ date: r.date, row: buildDataRow(entityName, primary, r) })),
    ...other.rows
      .filter((r) => !(r.kind === "payment" && primaryPaymentRefs.has(r.reference)))
      .filter((r) => !(r.dualCurrency && primaryDualCurrencyRefs.has(r.reference)))
      .map((r): Merged => ({ date: r.date, row: buildReferenceRow(entityName, primaryCurrency, other, r) })),
  ];
  merged.sort((a, b) => a.date.getTime() - b.date.getTime());
  for (const m of merged) rows.push(m.row);

  rows.push({
    kind: "totals", entityName,
    totalQty: primary.totalGoodsQuantity ? fmtQty(primary.totalGoodsQuantity) : "—", totalQtyValue: primary.totalGoodsQuantity,
    byCurrency: [{ currency: primaryCurrency, totalDebit: summary.debit, totalDebitValue: summary.debitValue, totalCredit: summary.credit, totalCreditValue: summary.creditValue }],
  });
  rows.push({
    kind: "closing", entityName,
    byCurrency: [{ currency: primaryCurrency, closing: summary.closing, closingValue: summary.closingValue, closingNegative: summary.closingNegative }],
  });
  return rows;
}

export function buildCrossCurrencyLedgerRows(entities: { name: string; statements: CurrencyStatement[] }[], primaryCurrency: "CDF" | "USD"): LedgerRow[] {
  return entities.flatMap((e) => buildCrossCurrencyEntityLedgerRows(e.name, e.statements, primaryCurrency));
}

// The statement header's currency line — always exactly one currency now (no more "Both
// Currencies" mixed view), so this simply names the statement's own currency.
export function statementCurrencyLine(currency: "CDF" | "USD"): string {
  return `Currency: ${currency}`;
}
