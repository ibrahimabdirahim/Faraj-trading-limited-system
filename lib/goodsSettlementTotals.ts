// Goods Settlement totals (2026-09-27 "Goods Settlement redesign") — THE one place the value of a
// settlement's goods and the settlement's resulting effect are computed, shared by Branch Goods
// Settlement (goods RETURNED by a branch) and Supplier Goods Settlement (goods TAKEN by a supplier).
// Each form's live preview and its create/update server actions (app/actions.ts) all call these, so
// what the user sees is exactly what the server saves; the server never trusts a client-supplied total.
//
//   Goods Value            = Σ (quantity × unit value)                         in the goods currency
//   Settlement effect      = Goods Value (in its own currency)
//                          + Additional Settlement Amount (CDF and/or USD, optional)
//
// The effect is stored as <Branch|Supplier>GoodsSettlement.amountCdf/amountUsd — the SAME single field pair
// every balance fold, statement, history row and report already reads through
// applyCurrencySettlementDirection("both") at the settlement's own stored rate, with the sign from
// lib/accountSigns.ts. Nothing here re-adds, re-converts or re-signs anything, so the goods
// reduce the account's outstanding balance exactly once. Pure: no DB, no rounding (full precision,
// like every other line total — display formatting is the only rounding).
import { calculateLineTotal } from "./calc";
import { convertOneWay } from "./currencySettlementMath";

export type Currency = "CDF" | "USD";
export type ReturnedGoodsLine = { quantity: number; unitCost: number };

export function goodsReturnedValue(lines: ReturnedGoodsLine[]): number {
  return lines.reduce((sum, l) => sum + (l.quantity > 0 && l.unitCost > 0 ? calculateLineTotal(l.quantity, l.unitCost) : 0), 0);
}

// The amountCdf/amountUsd to STORE for a goods-accounted settlement: the additional amounts the
// user typed, with the goods' value added to the matching currency's amount.
export function settlementEffectAmounts(goodsValue: number, goodsCurrency: Currency, additionalCdf: number, additionalUsd: number): { amountCdf: number; amountUsd: number } {
  return {
    amountCdf: additionalCdf + (goodsCurrency === "CDF" ? goodsValue : 0),
    amountUsd: additionalUsd + (goodsCurrency === "USD" ? goodsValue : 0),
  };
}

// The inverse, for re-opening a saved goods-accounted settlement in the edit form: the additional
// amount is whatever the stored effect holds beyond the goods' own value.
export function additionalFromEffect(amountCdf: number, amountUsd: number, goodsValue: number, goodsCurrency: Currency): { additionalCdf: number; additionalUsd: number } {
  const additionalCdf = amountCdf - (goodsCurrency === "CDF" ? goodsValue : 0);
  const additionalUsd = amountUsd - (goodsCurrency === "USD" ? goodsValue : 0);
  return { additionalCdf: Math.max(0, additionalCdf) || 0, additionalUsd: Math.max(0, additionalUsd) || 0 };
}

// A catalogue/purchase price expressed in the settlement's goods currency — used only to PREFILL a
// unit value (the user can type over it). Same currency: unchanged. Different currency: the
// canonical one-way conversion at the settlement's own rate, or null when that is impossible
// (no valid rate) — never a guess.
export function unitCostInCurrency(cost: number, from: Currency, to: Currency, rate: number | null): number | null {
  if (!(cost > 0) || from === to) return cost;
  return convertOneWay(cost, from, rate);
}

// Validation shared by the form and the server: the messages a user actually needs to see.
export function goodsSettlementError(input: { goodsValue: number; hasLines: boolean; additionalCdf: number; additionalUsd: number; rate: number | null; goodsLabel?: string }): string | null {
  if (input.additionalCdf < 0 || input.additionalUsd < 0) return "Amount settled can't be negative.";
  if (!(input.goodsValue > 0) && input.additionalCdf === 0 && input.additionalUsd === 0) {
    return input.hasLines ? `Enter a unit value for the ${input.goodsLabel ?? "returned goods"}, or an additional settlement amount.` : "Enter a CDF amount, a USD amount, or both.";
  }
  if (!input.rate || input.rate <= 0 || !Number.isFinite(input.rate)) return "Enter the exchange rate.";
  return null;
}
