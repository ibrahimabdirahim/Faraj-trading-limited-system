// SET NEW PRICE (2026-10-07) — the one server-side writer of StockPriceChange rows (see that
// model's schema comment for what a price change means on each side). Called by setStockPrice
// (app/actions.ts) after the permission check; the action adds the audit entry and revalidation.
// Everything that decides whether the change is valid lives here, on the server, under the same
// stock lock the stock-out workflows take, so a stale dialog or a double submission can never
// write a wrong or duplicate price:
//   • the price must be a finite number > 0 (0 and negatives are refused — an empty shelf keeps its
//     last price, it is never "worth 0 each"; see lib/centralStockPrice.ts's zero-stock rule);
//   • the CURRENT price is re-read from the canonical reader inside the lock
//     (getWarehouseStockRowsForWarehouses for Central Stock, getDeclarerStockRows for a declarer)
//     and must still equal what the user saw (`expectedUnitCost`) — otherwise the dialog is stale;
//   • a price equal to the current one is refused as a no-op; an identical change re-sent within
//     the submit window is refused as a duplicate;
//   • the currency is never chosen by the client — it is the pool's own valuation currency.
// Nothing here reads or writes Product.baseCost, a balance, cash, or any historical transaction.
import { prisma } from "./db";
import { withAdvisoryLock, LOCK, RejectedError } from "./txRetry";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "./distribution";
import { getDeclarerStockRows } from "./declarers";
import { declarerReferencePrice } from "./inventoryExport";
import { getCurrentExchangeRate } from "./currencySettlement";
import { getConfiguredTimezone, businessDateOfInstant } from "./timezone";
import { parseBusinessDate } from "./format";
import { recentSubmitWindow, DUPLICATE_SUBMIT_ERROR } from "./dedup";

export type StockPriceChangeInput = {
  productId: string;
  // null / undefined = Central Stock; a declarer id = that declarer's stock of the product.
  declarerId?: string | null;
  unitCost: number;
  // The current price the user was shown when they confirmed — re-checked on the server.
  expectedUnitCost: number;
  notes?: string;
};
export type StockPriceChangeResult =
  | { ok: true; id: string; productName: string; declarerName: string | null; previousUnitCost: number; unitCost: number; currency: string; quantity: number }
  | { ok: false; error: string };

export const STALE_PRICE_ERROR = "This product's price changed since you opened this dialog. Close it and open Set New Price again to see the current price.";
export const NOTHING_ON_HAND_ERROR = "There is nothing on hand to reprice — a new price applies to the units currently in stock, and the next receipt sets its own price.";

// Pure validation of the entered price — shared with the dialog so both sides refuse the same input.
export function validateNewUnitCost(unitCost: unknown): string | null {
  const n = Number(unitCost);
  if (!Number.isFinite(n)) return "Enter a valid price.";
  if (n <= 0) return "The new price must be greater than zero.";
  return null;
}

const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

export async function recordStockPriceChange(input: StockPriceChangeInput, userId: string): Promise<StockPriceChangeResult> {
  const priceError = validateNewUnitCost(input.unitCost);
  if (priceError) return { ok: false, error: priceError };
  if (!Number.isFinite(Number(input.expectedUnitCost))) return { ok: false, error: STALE_PRICE_ERROR };
  const unitCost = Number(input.unitCost);
  const declarerId = input.declarerId || null;
  const product = await prisma.product.findUnique({ where: { id: input.productId }, select: { id: true, name: true, currency: true } });
  if (!product) return { ok: false, error: "Product not found." };
  const declarer = declarerId ? await prisma.declarer.findUnique({ where: { id: declarerId }, select: { id: true, name: true } }) : null;
  if (declarerId && !declarer) return { ok: false, error: "Declarer not found." };
  const central = declarerId ? null : await getCentralBranch();
  if (!declarerId && !central) return { ok: false, error: "No Central Stock location is configured yet — ask an administrator to set one up." };
  const [tz, rateRow] = await Promise.all([getConfiguredTimezone(), getCurrentExchangeRate()]);
  const date = parseBusinessDate(businessDateOfInstant(new Date(), tz));
  const exchangeRate = rateRow && rateRow.rate > 0 ? rateRow.rate : null;

  // The current figure, read from the ONE canonical reader of each side (the same number the
  // row the user clicked displays), inside the lock that serialises every writer of that stock.
  const current = async (): Promise<{ unitCost: number; currency: string; quantity: number; referenceOnly?: boolean }> => {
    if (declarerId) {
      const row = (await getDeclarerStockRows(declarerId)).find((r) => r.productId === product.id);
      // The CURRENT figure of a declarer product: a price saved BEFORE 2026-12-03 is still its reference price (priceSet); a newer one has repriced the layers, so the row's own landed unit cost IS the price — the same figure the dialog and tables display.
      // referenceOnly: that older figure is not what the stock is valued at, so saving it again is a real change (it applies it).
      if (row) { const ref = declarerReferencePrice(row); return { unitCost: ref.unitCost, currency: ref.currency, quantity: row.quantity, referenceOnly: ref.isSet && row.priceSet?.applied === false }; }
      return { unitCost: 0, currency: product.currency, quantity: 0 };
    }
    const row = ((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []).find((r) => r.productId === product.id);
    return row ? { unitCost: row.unitCost, currency: row.costCurrency, quantity: row.available } : { unitCost: 0, currency: product.currency, quantity: 0 };
  };

  const write = async () => {
    const now = await current();
    // Zero or negative on hand (an empty shelf, or a declarer deficit): there are no units for the
    // price to apply to, so no valuation event is written — never a price over invented stock.
    if (!(now.quantity > 0)) throw new RejectedError(NOTHING_ON_HAND_ERROR);
    if (!same(now.unitCost, Number(input.expectedUnitCost))) throw new RejectedError(STALE_PRICE_ERROR);
    if (same(now.unitCost, unitCost) && !now.referenceOnly) throw new RejectedError("That is already the current price — nothing to change.");
    // A duplicate is a re-send of the LATEST change. An earlier price entered again (100 → 150 → 100) is a new change, not a double submission.
    const last = await prisma.stockPriceChange.findFirst({ where: { productId: product.id, declarerId, createdAt: { gte: recentSubmitWindow() } }, orderBy: { createdAt: "desc" }, select: { unitCost: true, appliesToStock: true } });
    if (last && same(last.unitCost, unitCost) && last.appliesToStock === !!declarerId) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
    const row = await prisma.stockPriceChange.create({
      data: {
        productId: product.id, declarerId, unitCost, currency: now.currency, exchangeRate,
        previousUnitCost: now.unitCost, quantity: now.quantity, date, notes: (input.notes ?? "").trim(), createdById: userId,
        // A declarer's new price REPRICES the units on hand from this date (lib/declarerFifo.ts FifoReprice); Central Stock keeps its own pool rule.
        appliesToStock: !!declarerId,
      },
    });
    return { id: row.id, previousUnitCost: now.unitCost, currency: now.currency, quantity: now.quantity };
  };

  try {
    const r = declarerId
      ? await withAdvisoryLock(LOCK.DECLARER_STOCK, declarerId, write)
      : await withAdvisoryLock(LOCK.WAREHOUSE_STOCK, central!.id, write);
    return { ok: true, id: r.id, productName: product.name, declarerName: declarer?.name ?? null, previousUnitCost: r.previousUnitCost, unitCost, currency: r.currency, quantity: r.quantity };
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
}
