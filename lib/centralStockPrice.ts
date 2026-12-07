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
// SCOPE: the Central Stock Price is the INVENTORY VALUATION (the Inventory page, stock value on the
// dashboard / General Report, the Central Stock Report and exports). Since 2026-10-08 (owner rule,
// superseding the 2026-09-22 "last purchase price" rule) it is ALSO the DEFAULT transaction price the
// after-Central forms pre-fill — Branch Goods Dispatch "Unit Price", Customer New Sale "Unit Price",
// Branch Goods Settlement "Unit Value", Supplier Goods Settlement "Unit Value" — read from the
// canonical reader (getCentralStockPrices, lib/distribution.ts) through lib/productDefaultPrice.ts's
// defaultCentralPriceIn, as an editable default only; the transaction price never feeds back into
// this formula. Before Central, the Purchase form keeps the last purchase price and Declarer Dispatch
// its declarer landed cost. No component ever computes this formula itself.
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

// SET NEW PRICE with later-recorded stock already in the pool (2026-12-07): `newPrice` covers the units on hand except `keptQuantity`, which stays at its own value. The same formula above, never a second one.
export function priceAfterSetNewPrice(newPrice: number, onHand: number, keptQuantity: number, keptValue: number): number {
  return calculateCentralStockPrice({ availableQuantity: onHand - keptQuantity, availableStockValue: (onHand - keptQuantity) * newPrice, newQuantity: keptQuantity, newStockValue: keptValue, currentPrice: newPrice });
}
