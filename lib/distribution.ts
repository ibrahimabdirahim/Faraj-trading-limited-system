// Warehouse & branch stock — live current-state figures for the Inventory and Products modules.
// Mirrors lib/metrics.ts's "Cash Calculation Service" style: everything here is computed live
// from StockReceipt/StockMovement rows — no stock-on-hand field is ever stored, matching this
// app's "compute, don't store" philosophy used everywhere else (Available Cash, Outstanding
// Supplier Balance, etc.). Product Distribution (Main Warehouse -> Branches transfers) was a
// separate feature that used to live in this file too — removed, but its DistributionLine table
// is still read here: it can carry real committed-but-unconfirmed stock from before removal, so
// getWarehouseStockMaps below still nets it out of warehouse availability rather than silently
// double-counting stock that's already left the warehouse.
import { cache } from "react";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { calculateLineTotal } from "./calc";

// Accepts either the module-level PrismaClient (the default, for ordinary reads) or an
// in-progress transaction client.
type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

export async function getWarehouseBranches(): Promise<{ id: string; name: string }[]> {
  return prisma.branch.findMany({ where: { type: "warehouse", active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } });
}

// Available warehouse stock per product = approved-goods-receipt StockReceipt sums (only
// StockReceipt rows tied to a GoodsReceipt whose status is "approved" count — see the
// GoodsReceipt approval workflow) + any StockReceipt rows not tied to a GoodsReceipt at all
// (e.g. entered directly via a Daily Report's Stock In step) - committed-but-not-yet-confirmed
// Distribution quantities (status "approved" or "completed" — completed still counts here since
// that stock has physically left the warehouse) + manual StockMovement "adjustment" entries
// (signed, see createStockAdjustment in app/actions.ts) + approved BranchGoodsDispatch stock-out
// StockMovement "dispatch" entries (2026-09-06, always negative — see createBranchGoodsDispatch;
// only counted once the parent dispatch's own status is "approved", same approved-only gate as
// the GoodsReceipt-linked StockReceipt bucket above, via the dispatchId join).
// Batched form of getWarehouseStockMap — one set of queries (filtered to `branchId: { in: ... }`)
// covering every requested warehouse, instead of one set per warehouse. Callers that need every
// warehouse's stock (getProductDistributionStats, getWarehouseStockTotal, the Product Distribution
// page) previously ran `warehouses.map((w) => getWarehouseStockMap(w.id))`, which is 4 queries per
// warehouse; this is 4 queries total regardless of warehouse count.
export async function getWarehouseStockMaps(warehouseBranchIds: string[], client: PrismaOrTx = prisma): Promise<Map<string, Map<string, number>>> {
  const maps = new Map<string, Map<string, number>>();
  for (const id of warehouseBranchIds) maps.set(id, new Map());
  if (warehouseBranchIds.length === 0) return maps;

  const [approvedReceipts, directReceipts, committed, adjustments, dispatches] = await Promise.all([
    client.stockReceipt.groupBy({
      by: ["branchId", "productId"],
      where: { branchId: { in: warehouseBranchIds }, goodsReceiptId: { not: null }, goodsReceipt: { status: "approved" } },
      _sum: { quantity: true },
    }),
    client.stockReceipt.groupBy({
      by: ["branchId", "productId"],
      where: { branchId: { in: warehouseBranchIds }, goodsReceiptId: null },
      _sum: { quantity: true },
    }),
    // DistributionLine doesn't carry warehouseBranchId directly (it's on the parent Distribution),
    // so this can't be a groupBy across warehouses — fetched raw and reduced in JS below instead.
    client.distributionLine.findMany({
      where: { distribution: { warehouseBranchId: { in: warehouseBranchIds }, status: { in: ["approved", "completed"] } } },
      select: { productId: true, quantitySent: true, distribution: { select: { warehouseBranchId: true } } },
    }),
    client.stockMovement.groupBy({
      by: ["branchId", "productId"],
      where: { branchId: { in: warehouseBranchIds }, type: "adjustment" },
      _sum: { quantity: true },
    }),
    // Approved-only, same rule as approvedReceipts above — a draft/submitted/rejected/cancelled
    // dispatch's stock-out rows exist (created at dispatch-creation time) but never count until
    // the parent dispatch itself is approved.
    client.stockMovement.groupBy({
      by: ["branchId", "productId"],
      where: { branchId: { in: warehouseBranchIds }, type: "dispatch", dispatchId: { not: null }, dispatch: { status: "approved" } },
      _sum: { quantity: true },
    }),
  ]);

  const add = (branchId: string, productId: string | null, qty: number | null | undefined) => {
    if (!productId || !qty) return;
    const map = maps.get(branchId);
    if (!map) return;
    map.set(productId, (map.get(productId) ?? 0) + qty);
  };
  for (const r of approvedReceipts) add(r.branchId, r.productId, r._sum.quantity);
  for (const r of directReceipts) add(r.branchId, r.productId, r._sum.quantity);
  for (const r of committed) add(r.distribution.warehouseBranchId, r.productId, r.quantitySent ? -r.quantitySent : 0);
  for (const r of adjustments) add(r.branchId, r.productId, r._sum.quantity);
  for (const r of dispatches) add(r.branchId, r.productId, r._sum.quantity);
  return maps;
}

// unitCost/costCurrency are Product.baseCost/currency, live — this is a CURRENT-STATE view
// (what's on hand right now, valued at today's catalog cost), unlike a Distribution record's own
// unitCost/unitCostCurrency, which is a snapshot of what the cost was at the moment that specific
// transfer happened (see the schema comment on DistributionLine.unitCost). Deliberately no
// selling-price field on this type at all — this is the Warehouse Manager's view, and the
// Warehouse Manager must never see branch selling prices (see getBranchStockRows for that).
export type WarehouseStockRow = { productId: string; productName: string; unit: string; available: number; unitCost: number; costCurrency: string; stockValue: number };

// Joined with Product — powers the Inventory page's per-warehouse breakdown, one product fetch
// and one getWarehouseStockMaps call shared across every warehouse.
export async function getWarehouseStockRowsForWarehouses(warehouseBranchIds: string[]): Promise<Map<string, WarehouseStockRow[]>> {
  const [stockMaps, products] = await Promise.all([
    getWarehouseStockMaps(warehouseBranchIds),
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, baseCost: true, currency: true } }),
  ]);
  const result = new Map<string, WarehouseStockRow[]>();
  for (const id of warehouseBranchIds) {
    const stockMap = stockMaps.get(id) ?? new Map();
    result.set(id, products.map((p) => {
      const available = stockMap.get(p.id) ?? 0;
      return { productId: p.id, productName: p.name, unit: p.unit, available, unitCost: p.baseCost, costCurrency: p.currency, stockValue: available * p.baseCost };
    }));
  }
  return result;
}

// Live current-state stock for ONE regular branch (not a warehouse) — quantity is the same
// cumulative-received figure getProductDistributionStats.currentBranchStock already establishes
// as this app's meaning of "branch stock" (every StockReceipt ever recorded there, from any
// source, since there's no sell-through/depletion tracking anywhere in this app), plus manual
// StockMovement "adjustment" entries. unitCost/costCurrency are live Product.baseCost/currency
// (current catalog cost, not a historical snapshot — see WarehouseStockRow's comment for why).
// sellingPrice/priceCurrency come from BranchPrice, null until the Branch Manager sets one for
// that product — this is the ONE stock view in the app that includes selling price, and it must
// only ever be called from Branch Manager/Admin-facing code, never from the Warehouse Manager's
// Product Distribution flow.
export type BranchStockRow = {
  productId: string; productName: string; unit: string; quantity: number;
  unitCost: number; costCurrency: string; stockValue: number;
  sellingPrice: number | null; priceCurrency: string | null;
};

// Batched form — one set of queries (filtered to `branchId: { in: ... }`) covering every
// requested branch, instead of one set per branch (see getWarehouseStockMaps' identical reasoning).
export async function getBranchStockRowsForBranches(branchIds: string[]): Promise<Map<string, BranchStockRow[]>> {
  const result = new Map<string, BranchStockRow[]>();
  for (const id of branchIds) result.set(id, []);
  if (branchIds.length === 0) return result;

  // Split the same way getWarehouseStockMaps already does: a GoodsReceipt-linked StockReceipt
  // only counts once its parent GoodsReceipt is approved (goods "received" here isn't real until
  // someone confirms it); a StockReceipt with no GoodsReceipt link at all (from a Daily Report's
  // own receipt lines, or a Distribution confirmation) counts unconditionally, exactly like the
  // warehouse side's own "direct" bucket — this was previously ungated for branches (any pending,
  // not-yet-approved goods receipt to a branch inflated its displayed stock immediately, unlike
  // the identical scenario at a warehouse), a real mismatch fixed here without changing what
  // "direct" receipts have always meant.
  const [approvedReceipts, directReceipts, adjustments, products, prices] = await Promise.all([
    prisma.stockReceipt.groupBy({
      by: ["branchId", "productId"],
      where: { branchId: { in: branchIds }, goodsReceiptId: { not: null }, goodsReceipt: { status: "approved" } },
      _sum: { quantity: true },
    }),
    prisma.stockReceipt.groupBy({
      by: ["branchId", "productId"],
      where: { branchId: { in: branchIds }, goodsReceiptId: null },
      _sum: { quantity: true },
    }),
    prisma.stockMovement.groupBy({ by: ["branchId", "productId"], where: { branchId: { in: branchIds }, type: "adjustment" }, _sum: { quantity: true } }),
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, baseCost: true, currency: true } }),
    prisma.branchPrice.findMany({ where: { branchId: { in: branchIds } } }),
  ]);

  const qtyByBranch = new Map<string, Map<string, number>>();
  const add = (branchId: string, productId: string | null, qty: number | null | undefined) => {
    if (!productId || !qty) return;
    const map = qtyByBranch.get(branchId) ?? new Map<string, number>();
    map.set(productId, (map.get(productId) ?? 0) + qty);
    qtyByBranch.set(branchId, map);
  };
  for (const r of approvedReceipts) add(r.branchId, r.productId, r._sum.quantity);
  for (const r of directReceipts) add(r.branchId, r.productId, r._sum.quantity);
  for (const a of adjustments) add(a.branchId, a.productId, a._sum.quantity);

  const priceByBranch = new Map<string, Map<string, { sellingPrice: number; currency: string }>>();
  for (const p of prices) {
    const map = priceByBranch.get(p.branchId) ?? new Map();
    map.set(p.productId, { sellingPrice: p.sellingPrice, currency: p.currency });
    priceByBranch.set(p.branchId, map);
  }

  for (const branchId of branchIds) {
    const qtyByProduct = qtyByBranch.get(branchId) ?? new Map();
    const priceByProduct = priceByBranch.get(branchId) ?? new Map();
    result.set(branchId, products.map((p) => {
      const quantity = qtyByProduct.get(p.id) ?? 0;
      const price = priceByProduct.get(p.id);
      return {
        productId: p.id, productName: p.name, unit: p.unit, quantity,
        unitCost: p.baseCost, costCurrency: p.currency, stockValue: calculateLineTotal(quantity, p.baseCost),
        sellingPrice: price?.sellingPrice ?? null, priceCurrency: price?.currency ?? null,
      };
    }));
  }
  return result;
}

export async function getBranchStockRows(branchId: string): Promise<BranchStockRow[]> {
  const rows = await getBranchStockRowsForBranches([branchId]);
  return rows.get(branchId) ?? [];
}

// Per-product stock snapshot for the Products module's detail modal — warehouse availability,
// branch on-hand quantities, and total recorded stock movements. Product Distribution used to
// contribute two more fields here (committed/received quantities via DistributionLine) — removed
// along with that feature; StockReceipt/StockMovement (any source) remain this app's only stock
// bookkeeping, so nothing else about these figures changed.
export type ProductStockStats = {
  warehouseBreakdown: { branchId: string; branchName: string; available: number }[];
  totalWarehouseQty: number;
  // The product's own starting quantity (Product.openingQuantity), set once at creation —
  // deliberately not attributed to any specific warehouse's own breakdown row above (this app's
  // stock is otherwise always location-scoped), only ever added once into totalWarehouseQty
  // below. See the schema's own comment on Product.openingQuantity.
  openingQuantity: number;
  // Lifetime cumulative sum of every StockReceipt ever recorded for this product at each branch
  // (from any source — daily report or goods receipt). There is no sell-through/depletion
  // mechanism anywhere in this app (StockMovement's "sale" type is declared in the schema comment
  // but no row of that type has ever been created), so this is a cumulative-received figure, not
  // a live "net of sales" on-hand figure.
  currentBranchStock: { branchId: string; branchName: string; stockQty: number }[];
  totalMovements: number;
};

// ---- Product Transaction History ----
// "Show me everything that happened to this product" — a read-only, chronological merge of every
// existing record that ever moved this product's quantity: the one-time Opening Quantity (never a
// real row of its own — see Product.openingQuantity's schema comment), every StockReceipt (goods
// received, from any source), and every StockMovement (adjustments, plus "receipt"-type movements
// created alongside a StockReceipt). Never creates a new record — purely a merged view over what
// already exists, and never touches the quantity math itself (getProductStockStats above is
// unchanged and remains the single source for current totals).
export type ProductTransactionRow = {
  id: string; date: Date; label: string;
  branchName: string | null; quantity: number;
  value: number | null; currency: string | null; exchangeRate: number | null;
  reference: string; notes: string; recordedByName: string | null;
};

// Deliberately bounded per source table (a single product's own history, never company-wide
// volume) rather than true cross-table cursor pagination — merging two independently-paginated
// sources by date would need a much more involved keyset scheme for a case this app has never
// actually needed. `SOURCE_CAP` is a generous safety ceiling, not a user-facing limit: the merged,
// sorted result is then paginated in-memory via `offset`/`pageSize`, so "Load more" always reaches
// every row up to that ceiling — never an arbitrary cutoff with no way back to older records.
const SOURCE_CAP = 2000;

export async function getProductTransactionHistoryPage(productId: string, offset: number, pageSize: number): Promise<{ items: ProductTransactionRow[]; hasMore: boolean }> {
  const [product, receipts, movements] = await Promise.all([
    prisma.product.findUnique({ where: { id: productId }, select: { name: true, openingQuantity: true, createdAt: true } }),
    prisma.stockReceipt.findMany({
      where: { productId }, take: SOURCE_CAP, orderBy: { date: "desc" },
      include: { branch: { select: { name: true } }, goodsReceipt: { select: { createdBy: { select: { name: true } } } }, report: { select: { createdBy: { select: { name: true } } } } },
    }),
    prisma.stockMovement.findMany({
      where: { productId }, take: SOURCE_CAP, orderBy: { date: "desc" },
      include: { branch: { select: { name: true } }, goodsReceipt: { select: { createdBy: { select: { name: true } } } }, dispatch: { select: { createdBy: { select: { name: true } } } } },
    }),
  ]);
  if (!product) return { items: [], hasMore: false };

  const rows: ProductTransactionRow[] = [];
  // Always shown, even when 0 — a confirmed "started at zero" is a fact, not the absence of one.
  rows.push({
    id: "opening", date: product.createdAt, label: "Opening Quantity",
    branchName: null, quantity: product.openingQuantity, value: null, currency: null, exchangeRate: null,
    reference: "Product creation", notes: "", recordedByName: null,
  });
  for (const r of receipts) {
    rows.push({
      id: r.id, date: r.date, label: "Goods Received / Stock Receipt",
      branchName: r.branch.name, quantity: r.quantity, value: null, currency: null, exchangeRate: null,
      reference: r.supplier || "—", notes: r.note,
      recordedByName: r.goodsReceipt?.createdBy?.name ?? r.report?.createdBy?.name ?? null,
    });
  }
  for (const m of movements) {
    rows.push({
      id: m.id, date: m.date, label: m.type === "adjustment" ? "Stock Adjustment" : m.type === "receipt" ? "Goods Received (movement)" : m.type === "dispatch" ? "Goods Dispatched" : m.type,
      branchName: m.branch.name, quantity: m.quantity, value: m.value, currency: m.currency, exchangeRate: m.exchangeRate,
      reference: [m.fromName, m.toName].filter(Boolean).join(" → ") || "—", notes: m.note,
      recordedByName: m.goodsReceipt?.createdBy?.name ?? m.dispatch?.createdBy?.name ?? null,
    });
  }
  rows.sort((a, b) => b.date.getTime() - a.date.getTime());

  const page = rows.slice(offset, offset + pageSize);
  return { items: page, hasMore: offset + pageSize < rows.length };
}

export async function getProductStockStats(productId: string): Promise<ProductStockStats> {
  const warehouses = await getWarehouseBranches();
  const warehouseMaps = await getWarehouseStockMaps(warehouses.map((w) => w.id));
  const warehouseBreakdown = warehouses.map((w) => ({ branchId: w.id, branchName: w.name, available: warehouseMaps.get(w.id)?.get(productId) ?? 0 }));

  const [product, approvedBranchReceipts, directBranchReceipts, movementCount, branches] = await Promise.all([
    prisma.product.findUnique({ where: { id: productId }, select: { openingQuantity: true } }),
    // Same approved-only rule as getBranchStockRowsForBranches/getWarehouseStockMaps — a
    // GoodsReceipt-linked StockReceipt only counts once its parent GoodsReceipt is approved.
    prisma.stockReceipt.groupBy({ by: ["branchId"], where: { productId, goodsReceiptId: { not: null }, goodsReceipt: { status: "approved" } }, _sum: { quantity: true } }),
    prisma.stockReceipt.groupBy({ by: ["branchId"], where: { productId, goodsReceiptId: null }, _sum: { quantity: true } }),
    prisma.stockMovement.count({ where: { productId } }),
    prisma.branch.findMany({ select: { id: true, name: true } }),
  ]);
  const openingQuantity = product?.openingQuantity ?? 0;
  // Opening Quantity is a product-level addition, never per-warehouse — see this type's own
  // comment on openingQuantity above.
  const totalWarehouseQty = warehouseBreakdown.reduce((a, w) => a + w.available, 0) + openingQuantity;

  const branchNameById = new Map(branches.map((b) => [b.id, b.name]));
  const branchStockQty = new Map<string, number>();
  for (const r of approvedBranchReceipts) branchStockQty.set(r.branchId, (branchStockQty.get(r.branchId) ?? 0) + (r._sum.quantity ?? 0));
  for (const r of directBranchReceipts) branchStockQty.set(r.branchId, (branchStockQty.get(r.branchId) ?? 0) + (r._sum.quantity ?? 0));
  const currentBranchStock = [...branchStockQty.entries()].map(([branchId, stockQty]) => ({ branchId, branchName: branchNameById.get(branchId) ?? "—", stockQty }));

  return { warehouseBreakdown, totalWarehouseQty, openingQuantity, currentBranchStock, totalMovements: movementCount };
}

// Point-in-time total stock across every warehouse branch — the Dashboard's Warehouse Stock KPI,
// deliberately NOT date-filtered (see this file's own top-of-file "compute, don't store" comment;
// there's no historical stock-level tracking to range-query even if it were).
export const getWarehouseStockTotal = cache(async (): Promise<number> => {
  const warehouses = await getWarehouseBranches();
  const warehouseMaps = await getWarehouseStockMaps(warehouses.map((w) => w.id));
  return [...warehouseMaps.values()].reduce((sum, m) => sum + [...m.values()].reduce((a, v) => a + v, 0), 0);
});

export type DistributionVsReceivedRow = { branchId: string; branchName: string; distributedQty: number; receivedQty: number };

// Per-branch Distributed vs Received, feeding productsDistributedQty on the Branch Performance
// page (getBranchMonthlyPerformance, lib/metrics.ts) — sums every DistributionLine whose parent
// Distribution falls in [from,to), regardless of status (a line not yet confirmed just
// contributes 0 to receivedQty, same convention as quantityConfirmed being null everywhere else
// in this file). Product Distribution's own create/confirm flow no longer exists, so every real
// distribution row here is historical — this simply keeps reading it correctly.
export async function getDistributionVsReceivedByBranch(from: Date, to: Date): Promise<DistributionVsReceivedRow[]> {
  const [rows, branches] = await Promise.all([
    prisma.distributionLine.groupBy({
      by: ["destinationBranchId"],
      where: { distribution: { date: { gte: from, lt: to } } },
      _sum: { quantitySent: true, quantityConfirmed: true },
    }),
    prisma.branch.findMany({ where: { type: "branch" }, select: { id: true, name: true, sortOrder: true }, orderBy: { sortOrder: "asc" } }),
  ]);
  const byBranch = new Map(rows.map((r) => [r.destinationBranchId, r]));
  return branches
    .map((b) => {
      const r = byBranch.get(b.id);
      return { branchId: b.id, branchName: b.name, distributedQty: r?._sum.quantitySent ?? 0, receivedQty: r?._sum.quantityConfirmed ?? 0 };
    })
    .filter((r) => r.distributedQty > 0 || r.receivedQty > 0);
}
