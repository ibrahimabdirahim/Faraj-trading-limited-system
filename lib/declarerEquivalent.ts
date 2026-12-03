// DECLARER STATEMENT — the Equivalent column (2026-11-30). PURE, presentation only: reads a ledger row, changes no debit, credit, balance or total.
// Equivalent = the row's money in the OTHER currency from the statement:
//  · a dispatch priced in that other currency: exactly what was declared (quantity × declaration value) — never the converted Debit repeated;
//  · any other money row: its amount converted at its OWN saved rate;
//  · no amount, or no saved rate: nothing (never today's rate, never 0).
import { convertOneWay } from "./currencySettlementMath";

export type DeclarerEquivalentRow = { debit: number; credit: number; exchangeRate: number | null; shownGoods?: { quantity: number; unitValue: number; total?: boolean }; receivedGoods?: boolean; unitValue?: number };

export function declarerEquivalent(r: DeclarerEquivalentRow, ledgerCurrency: "CDF" | "USD"): number | null {
  // A Goods Received row owes nothing yet: its "amount" is the saved Declarer Total it displays (2026-12-03), converted at the purchase's own saved rate like any other row.
  const amount = r.receivedGoods ? (r.unitValue ?? 0) : r.debit || r.credit;
  if (!amount) return null;
  if (r.shownGoods) return r.shownGoods.total ? r.shownGoods.unitValue : r.shownGoods.quantity * r.shownGoods.unitValue; // total: the saved Declarer Total of a purchase charge
  return r.exchangeRate ? convertOneWay(amount, ledgerCurrency, r.exchangeRate) : null;
}

// One Summary row's equivalent: the sum of its own rows' equivalents, each at its own value and rate. If any money in the group has none, the total is unknown.
export function declarerGroupEquivalent(rows: DeclarerEquivalentRow[], ledgerCurrency: "CDF" | "USD"): number | null {
  const money = rows.filter((r) => r.debit || r.credit || (r.receivedGoods && r.unitValue));
  const values = money.map((r) => declarerEquivalent(r, ledgerCurrency));
  return money.length === 0 || values.some((v) => v === null) ? null : (values as number[]).reduce((a, v) => a + v, 0);
}
