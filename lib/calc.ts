// Single canonical Quantity × Unit Value → Line Total calculation, used identically everywhere a
// transaction line's entered value is PER-UNIT (Supplier Purchases' unitCost, Branch Goods
// Dispatch's unitPrice, Supplier Goods Settlement's unitValue — see settlementLineData in
// app/actions.ts) — in the form's live preview, the save/update action, and any detail
// view/report that needs to show or re-derive a line's total. Never re-derive `quantity * value`
// inline — import this instead, so every surface agrees by construction.
export function calculateLineTotal(quantity: number, unitValue: number): number {
  return quantity * unitValue;
}
