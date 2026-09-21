// THE canonical Central Stock Price formula — a quantity-weighted average, never a simple average
// of two prices:
//
//   Central Stock Price = (availableStockValue + newStockValue) / (availableQuantity + newQuantity)
//
//   availableQuantity   — Central Stock on hand BEFORE the new stock is added
//   availableStockValue — that stock valued at the current Central Stock Price
//   newQuantity         — the stock being received
//   newStockValue       — its value under the existing purchase/receiving valuation rules
//
// Every value passed in must already be in ONE valuation currency: this function converts nothing
// (conversion — always at a transaction's OWN stored rate — happens where the costs are loaded,
// lib/distribution.ts's getCentralStockCostEvents). Full precision, no rounding; rounding is a
// display concern.
//
// Zero total quantity: there is nothing to average, so the price is simply unchanged —
// `currentPrice` is returned (0 when none is given). That is this app's established zero-stock
// rule: stock leaves AT the current average and an empty shelf keeps its last price until the next
// receipt re-prices it (see lib/stockCosting.ts). Never NaN, never Infinity.
//
// SCOPE (decided 2026-09-22): the Central Stock Price is for INVENTORY VALUATION ONLY — the Inventory
// page, stock value on the dashboard / General Report, and the Central Stock Report and exports.
// It is deliberately NOT a transaction price. These three keep pre-filling from the product's LAST
// PURCHASE PRICE (getLatestPurchasePriceByProduct / lib/productDefaultPrice.ts) and must not be
// switched to this formula: Branch Goods Settlement "Unit Value", Customer New Sale "Unit Price",
// and the Branch Dispatch pre-filled "Unit Price".
//
// Pure: no database, no "server-only" — the server engine, tests and scripts all share it, and no
// client component re-implements it (the UI only displays server-calculated values).
export type CentralStockPriceInput = {
  availableQuantity: number; availableStockValue: number;
  newQuantity: number; newStockValue: number;
  currentPrice?: number;
};

export function calculateCentralStockPrice({ availableQuantity, availableStockValue, newQuantity, newStockValue, currentPrice = 0 }: CentralStockPriceInput): number {
  const totalQuantity = availableQuantity + newQuantity;
  if (!(totalQuantity > 0) || !Number.isFinite(totalQuantity)) return currentPrice;
  const price = (availableStockValue + newStockValue) / totalQuantity;
  return Number.isFinite(price) ? price : currentPrice;
}
