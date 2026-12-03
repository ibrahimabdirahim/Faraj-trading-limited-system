// Summary Statement view (2026-10-01) — a pure, client-safe projection of an ALREADY-BUILT
// CurrencyStatement (lib/statementBuilders.ts). Same records, same opening balance, same closing
// balance: only the presentation changes, from one row per product line to ONE row per original
// transaction. Nothing here touches the database, parses formatted strings, or re-derives a
// formula — it groups rows by the stable `txn` identity the builders stamp from each source
// record's own id (never by reference, date, description or amount), sums their real numeric
// debit/credit/quantity, and carries the balance the detailed statement already computed after the
// transaction's last row.
import { declarerGroupEquivalent } from "./declarerEquivalent";
import type { CurrencyStatement, StatementRow } from "./statementBuilders";

export type StatementView = "detailed" | "summary";
export const STATEMENT_VIEWS: readonly StatementView[] = ["detailed", "summary"];
export const STATEMENT_VIEW_LABEL: Record<StatementView, string> = { detailed: "Detailed Statement", summary: "Summary Statement" };

// Anything other than "summary" is the unchanged detailed statement — an old client, a saved
// document or a malformed request never lands anywhere unexpected.
export function normalizeStatementView(v: unknown): StatementView {
  return v === "summary" ? "summary" : "detailed";
}

// "Goods Dispatched — Jimbo" → "Goods Dispatched" (only when the suffix IS this row's own product),
// and a mixed-payment component suffix is dropped so the transaction reads as one event.
function transactionLabel(r: StatementRow): string {
  let d = r.description;
  if (r.productName) {
    const suffix = ` — ${r.productName}`;
    if (d.endsWith(suffix)) d = d.slice(0, -suffix.length);
  }
  return d.replace(/ — (FC|USD) component$/, "");
}

// A transaction's quantity is its CHARGED goods (2026-12-03): units dispatched with no declaration charge are listed on their own row but never added into it. A transaction with no charged goods at all
// (a fully uncharged dispatch, or goods received) shows the quantity it does record, so the row is never blank.
function goodsQuantity(rows: StatementRow[]): number | undefined {
  const charged = rows.filter((r) => !r.unchargedGoods);
  const counted = charged.some((r) => r.kind === "goods") ? charged.filter((r) => r.kind === "goods") : rows;
  const quantities = counted.map((r) => r.quantity ?? r.shownGoods?.quantity).filter((q): q is number => q != null);
  return quantities.length > 0 ? quantities.reduce((a, q) => a + q, 0) : undefined;
}

function singleRate(rows: StatementRow[]): number | null {
  const money = rows.filter((r) => r.debit || r.credit);
  const rates = new Set((money.length > 0 ? money : rows.filter((r) => r.exchangeRate != null)).map((r) => r.exchangeRate));
  return rates.size === 1 ? [...rates][0] : null;
}

export function summarizeStatement(statement: CurrencyStatement): CurrencyStatement {
  const groups: { rows: StatementRow[]; indexes: number[] }[] = [];
  const byTxn = new Map<string, number>();
  statement.rows.forEach((r, i) => {
    // A row without an identity (a legacy saved snapshot built before ids were stamped) is its own
    // transaction — never merged with a neighbour on a guess.
    const key = r.txn;
    if (key !== undefined && byTxn.has(key)) {
      const g = groups[byTxn.get(key) as number];
      g.rows.push(r); g.indexes.push(i);
      return;
    }
    if (key !== undefined) byTxn.set(key, groups.length);
    groups.push({ rows: [r], indexes: [i] });
  });

  // The detailed statement's own per-row balance is the source of truth. A transaction's rows are
  // contiguous in it (the builders push them together), so the balance after the group is the
  // balance after its last row. If a group were ever NOT contiguous, the balance is rebuilt from
  // each row's own balance step so the closing figure still matches exactly.
  const contiguous = groups.every((g) => g.indexes.every((ix, k) => k === 0 || ix === g.indexes[k - 1] + 1));
  const stepOf = (i: number) => statement.rows[i].balance - (i === 0 ? statement.openingBalance : statement.rows[i - 1].balance);

  let running = statement.openingBalance;
  const rows: StatementRow[] = groups.map((g) => {
    const first = g.rows[0], last = g.rows[g.rows.length - 1];
    const qtyRows = g.rows.filter((r) => r.quantity != null);
    const rated = g.rows.find((r) => r.exchangeRate != null);
    if (contiguous) running = last.balance;
    else running += g.indexes.reduce((a, i) => a + stepOf(i), 0);
    return {
      date: first.date, reference: first.reference, description: transactionLabel(first),
      debit: g.rows.reduce((a, r) => a + r.debit, 0),
      credit: g.rows.reduce((a, r) => a + r.credit, 0),
      balance: running, kind: first.kind,
      quantity: qtyRows.length > 0 ? qtyRows.reduce((a, r) => a + (r.quantity as number), 0) : undefined,
      exchangeRate: rated ? rated.exchangeRate : null,
      dualCurrency: g.rows.some((r) => r.dualCurrency) || undefined,
      txn: first.txn,
      declarerRow: first.declarerRow,
      // A Goods Received transaction (one purchase): its Declaration Value is the sum of its lines' saved Declarer Totals — information only, no debit or credit.
      ...(first.purchaseCharge ? (g.rows.every((r) => r.shownGoods)
        ? { purchaseCharge: true, shownGoods: { quantity: g.rows.reduce((a, r) => a + r.shownGoods!.quantity, 0), unitValue: g.rows.reduce((a, r) => a + r.shownGoods!.unitValue, 0), total: true } } // the other currency's view of the purchase
        : { purchaseCharge: true, unitValue: g.rows.reduce((a, r) => a + (r.shownGoods ? 0 : (r.unitValue ?? 0)), 0) }) : {}), // a purchase's Declaration Value = the sum of its lines' saved Declarer Totals
      ...(first.receivedGoods ? { receivedGoods: true, unitValue: g.rows.reduce((a, r) => a + (r.unitValue ?? 0), 0) } : {}),
      // Declarer Statement: the equivalent is added row by row; a Rate is shown only when the group's money shares ONE saved rate.
      // The quantity includes goods priced in the other currency (carried on their equivalent rows) — each line appears once in a currency ledger.
      ...(first.declarerRow ? { equivalentTotal: declarerGroupEquivalent(g.rows, statement.currency), exchangeRate: singleRate(g.rows), quantity: goodsQuantity(g.rows) } : {}),
    };
  });
  return { ...statement, rows };
}

export function applyStatementView<T extends { statements: CurrencyStatement[] }>(entity: T, view: StatementView): T {
  return view === "summary" ? { ...entity, statements: entity.statements.map(summarizeStatement) } : entity;
}

export function applyStatementViewToStatements(statements: CurrencyStatement[], view: StatementView): CurrencyStatement[] {
  return view === "summary" ? statements.map(summarizeStatement) : statements;
}
