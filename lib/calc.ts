// Single canonical Quantity × Unit Value → Line Total calculation, used identically everywhere a
// transaction line's entered value is PER-UNIT (Supplier Purchases' unitCost, Branch Goods
// Dispatch's unitPrice) — in the form's live preview, the save/update action, and any detail
// view/report that needs to show or re-derive a line's total. Never re-derive `quantity * value`
// inline — import this instead, so every surface agrees by construction.
//
// Deliberately NOT used by Supplier Goods Settlement: there, the entered "value" already IS the
// line's final total (a supplier accepting a lump-sum goods value instead of cash), and quantity
// is purely informational record-keeping, never checked against stock or multiplied — see
// SupplierGoodsSettlementLine's own schema comment. Multiplying there would silently double the
// settlement's financial effect.
export function calculateLineTotal(quantity: number, unitValue: number): number {
  return quantity * unitValue;
}
