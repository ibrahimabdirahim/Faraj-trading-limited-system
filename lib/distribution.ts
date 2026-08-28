// Product Distribution — Main Warehouse -> Branches. Mirrors lib/metrics.ts's "Cash Calculation
// Service" style: everything here is computed live from StockReceipt/StockMovement/
// DistributionLine rows — no stock-on-hand field is ever stored, matching this app's
// "compute, don't store" philosophy used everywhere else (Available Cash, Outstanding Supplier
// Balance, etc.).
import { cache } from "react";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { calculateLineTotal } from "./calc";

// Accepts either the module-level PrismaClient (the default, for ordinary reads) or an
// in-progress transaction client — used by approveDistribution (app/actions.ts) to re-check
// stock from inside the same advisory-locked transaction that commits the approval, so the
// check and the commit see a consistent snapshot (see lib/txRetry.ts's withAdvisoryLock).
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
// (signed, see createStockAdjustment in app/actions.ts).
// Batched form of getWarehouseStockMap — one set of queries (filtered to `branchId: { in: ... }`)
// covering every requested warehouse, instead of one set per warehouse. Callers that need every
// warehouse's stock (getProductDistributionStats, getWarehouseStockTotal, the Product Distribution
// page) previously ran `warehouses.map((w) => getWarehouseStockMap(w.id))`, which is 4 queries per
// warehouse; this is 4 queries total regardless of warehouse count.
export async function getWarehouseStockMaps(warehouseBranchIds: string[], client: PrismaOrTx = prisma): Promise<Map<string, Map<string, number>>> {
  const maps = new Map<string, Map<string, number>>();
  for (const id of warehouseBranchIds) maps.set(id, new Map());
  if (warehouseBranchIds.length === 0) return maps;

  const [approvedReceipts, directReceipts, committed, adjustments] = await Promise.all([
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
  return maps;
}

export async function getWarehouseStockMap(warehouseBranchId: string, client: PrismaOrTx = prisma): Promise<Map<string, number>> {
  const maps = await getWarehouseStockMaps([warehouseBranchId], client);
  return maps.get(warehouseBranchId) ?? new Map();
}

// unitCost/costCurrency are Product.baseCost/currency, live — this is a CURRENT-STATE view
// (what's on hand right now, valued at today's catalog cost), unlike a Distribution record's own
// unitCost/unitCostCurrency, which is a snapshot of what the cost was at the moment that specific
// transfer happened (see the schema comment on DistributionLine.unitCost). Deliberately no
// selling-price field on this type at all — this is the Warehouse Manager's view, and the
// Warehouse Manager must never see branch selling prices (see getBranchStockRows for that).
export type WarehouseStockRow = { productId: string; productName: string; unit: string; available: number; unitCost: number; costCurrency: string; stockValue: number };

// The above joined with Product — powers the create-distribution form's "available: N" hint
// per line and the Inventory page's per-warehouse breakdown.
export async function getWarehouseStockRows(warehouseBranchId: string): Promise<WarehouseStockRow[]> {
  const [stockMap, products] = await Promise.all([
    getWarehouseStockMap(warehouseBranchId),
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, baseCost: true, currency: true } }),
  ]);
  return products.map((p) => {
    const available = stockMap.get(p.id) ?? 0;
    return { productId: p.id, productName: p.name, unit: p.unit, available, unitCost: p.baseCost, costCurrency: p.currency, stockValue: available * p.baseCost };
  });
}

// Batched form of getWarehouseStockRows — one product fetch and one getWarehouseStockMaps call
// shared across every warehouse, instead of both being repeated per warehouse (see the Product
// Distribution page, which needs every warehouse's rows at once).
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

  const [receipts, adjustments, products, prices] = await Promise.all([
    prisma.stockReceipt.groupBy({ by: ["branchId", "productId"], where: { branchId: { in: branchIds } }, _sum: { quantity: true } }),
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
  for (const r of receipts) add(r.branchId, r.productId, r._sum.quantity);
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

export type DistributionListRow = {
  id: string; version: number; seq: number; date: Date;
  warehouseBranchId: string; warehouseName: string; branchIds: string[]; branchNames: string[];
  status: string; hasDiscrepancy: boolean; note: string;
  lineCount: number; totalQtySent: number; createdByName: string;
  // Dual-currency, like every other money total in this app — a distribution's lines could in
  // principle span products costed in different currencies (CDF and USD never blended).
  totalStockValueCdf: number; totalStockValueUsd: number;
  lines: { productId: string; branchId: string; quantitySent: number; unitCost: number; unitCostCurrency: string }[];
};

export async function getDistributions(filters: { status?: string; branchId?: string; branchIds?: string[]; from?: Date; to?: Date } = {}): Promise<DistributionListRow[]> {
  // `branchId` narrows to distributions touching one SUBJECT branch (e.g. a branch's own
  // detail/history view); `branchIds` narrows to distributions touching ANY of the CALLER's
  // authorized branches (branch-access enforcement — see lib/branchAccess.ts). Both filter the
  // same warehouse-OR-destination shape, just against one id vs a list.
  const rows = await prisma.distribution.findMany({
    where: {
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.branchId ? { OR: [{ warehouseBranchId: filters.branchId }, { lines: { some: { destinationBranchId: filters.branchId } } }] } : {}),
      ...(filters.branchIds ? { OR: [{ warehouseBranchId: { in: filters.branchIds } }, { lines: { some: { destinationBranchId: { in: filters.branchIds } } } }] } : {}),
      ...(filters.from && filters.to ? { date: { gte: filters.from, lt: filters.to } } : {}),
    },
    include: { warehouseBranch: true, createdBy: true, lines: { include: { destinationBranch: true } } },
    orderBy: { date: "desc" },
  });
  return rows.map((d) => {
    const branchById = new Map(d.lines.map((l) => [l.destinationBranchId, l.destinationBranch.name]));
    const branchIds = [...branchById.keys()];
    let totalStockValueCdf = 0, totalStockValueUsd = 0;
    for (const l of d.lines) {
      if (l.unitCostCurrency === "USD") totalStockValueUsd += calculateLineTotal(l.quantitySent, l.unitCost);
      else totalStockValueCdf += calculateLineTotal(l.quantitySent, l.unitCost);
    }
    return {
      id: d.id, version: d.version, seq: d.seq, date: d.date,
      warehouseBranchId: d.warehouseBranchId, warehouseName: d.warehouseBranch.name,
      branchIds, branchNames: branchIds.map((id) => branchById.get(id)!).sort((a, b) => a.localeCompare(b)),
      status: d.status, hasDiscrepancy: d.hasDiscrepancy, note: d.note, lineCount: d.lines.length,
      totalQtySent: d.lines.reduce((a, l) => a + l.quantitySent, 0), createdByName: d.createdBy?.name ?? "—",
      totalStockValueCdf, totalStockValueUsd,
      lines: d.lines.map((l) => ({ productId: l.productId, branchId: l.destinationBranchId, quantitySent: l.quantitySent, unitCost: l.unitCost, unitCostCurrency: l.unitCostCurrency })),
    };
  });
}

export type DistributionDetail = {
  id: string; seq: number; date: Date; status: string; note: string; hasDiscrepancy: boolean;
  warehouse: { id: string; name: string };
  totalBranches: number; totalProducts: number; totalQtySent: number;
  totalStockValueCdf: number; totalStockValueUsd: number;
  lines: { id: string; productId: string; productName: string; unit: string; branchId: string; branchName: string; quantitySent: number; quantityConfirmed: number | null; confirmedByName: string | null; confirmedAt: Date | null; note: string; unitCost: number; unitCostCurrency: string; stockValue: number }[];
  branchBreakdown: { branchId: string; branchName: string; lineCount: number; totalQtySent: number; totalQtyConfirmed: number; allConfirmed: boolean; confirmedByName: string | null; confirmedAt: Date | null }[];
  createdByName: string; createdAt: Date;
  submittedAt: Date | null;
  approvedByName: string | null; approvedAt: Date | null;
  cancelledByName: string | null; cancelledAt: Date | null; cancellationReason: string;
};

export async function getDistributionDetail(id: string): Promise<DistributionDetail | null> {
  const d = await prisma.distribution.findUnique({
    where: { id },
    include: {
      warehouseBranch: true, createdBy: true, approvedBy: true, cancelledBy: true,
      lines: { include: { product: true, destinationBranch: true, confirmedBy: true } },
    },
  });
  if (!d) return null;

  const byBranch = new Map<string, typeof d.lines>();
  for (const l of d.lines) {
    const arr = byBranch.get(l.destinationBranchId) ?? [];
    arr.push(l);
    byBranch.set(l.destinationBranchId, arr);
  }
  const branchBreakdown = [...byBranch.entries()].map(([branchId, branchLines]) => {
    const allConfirmed = branchLines.every((l) => l.quantityConfirmed !== null);
    const latestConfirmed = branchLines
      .filter((l) => l.confirmedAt)
      .sort((a, b) => (b.confirmedAt as Date).getTime() - (a.confirmedAt as Date).getTime())[0];
    return {
      branchId, branchName: branchLines[0].destinationBranch.name, lineCount: branchLines.length,
      totalQtySent: branchLines.reduce((a, l) => a + l.quantitySent, 0),
      totalQtyConfirmed: branchLines.reduce((a, l) => a + (l.quantityConfirmed ?? 0), 0),
      allConfirmed, confirmedByName: latestConfirmed?.confirmedBy?.name ?? null, confirmedAt: latestConfirmed?.confirmedAt ?? null,
    };
  }).sort((a, b) => a.branchName.localeCompare(b.branchName));

  let totalStockValueCdf = 0, totalStockValueUsd = 0;
  for (const l of d.lines) {
    if (l.unitCostCurrency === "USD") totalStockValueUsd += calculateLineTotal(l.quantitySent, l.unitCost);
    else totalStockValueCdf += calculateLineTotal(l.quantitySent, l.unitCost);
  }

  return {
    id: d.id, seq: d.seq, date: d.date, status: d.status, note: d.note, hasDiscrepancy: d.hasDiscrepancy,
    warehouse: { id: d.warehouseBranch.id, name: d.warehouseBranch.name },
    totalBranches: byBranch.size, totalProducts: new Set(d.lines.map((l) => l.productId)).size,
    totalQtySent: d.lines.reduce((a, l) => a + l.quantitySent, 0),
    totalStockValueCdf, totalStockValueUsd,
    lines: d.lines.map((l) => ({
      id: l.id, productId: l.productId, productName: l.product.name, unit: l.product.unit,
      branchId: l.destinationBranchId, branchName: l.destinationBranch.name,
      quantitySent: l.quantitySent, quantityConfirmed: l.quantityConfirmed,
      confirmedByName: l.confirmedBy?.name ?? null, confirmedAt: l.confirmedAt, note: l.note,
      unitCost: l.unitCost, unitCostCurrency: l.unitCostCurrency, stockValue: calculateLineTotal(l.quantitySent, l.unitCost),
    })),
    branchBreakdown,
    createdByName: d.createdBy?.name ?? "—", createdAt: d.createdAt,
    submittedAt: d.submittedAt,
    approvedByName: d.approvedBy?.name ?? null, approvedAt: d.approvedAt,
    cancelledByName: d.cancelledBy?.name ?? null, cancelledAt: d.cancelledAt, cancellationReason: d.cancellationReason,
  };
}

export type PendingConfirmation = {
  distributionId: string; seq: number; date: Date; warehouseName: string; note: string;
  lines: { lineId: string; productId: string; productName: string; unit: string; quantitySent: number }[];
};

// Distributions the warehouse has already committed stock to and dispatched (status
// "approved") with at least one still-unconfirmed line for THIS branch — feeds both the Daily
// Report wizard's confirm panel and the Branch drawer's "Pending Confirmations" figure. Filters
// both at the query level and on the returned `lines`, so a branch only ever sees (and can only
// ever submit confirmations for) its own lines, never another branch's within the same
// multi-branch Distribution.
export async function getPendingConfirmationsForBranch(branchId: string): Promise<PendingConfirmation[]> {
  const rows = await prisma.distribution.findMany({
    where: { status: "approved", lines: { some: { destinationBranchId: branchId, quantityConfirmed: null } } },
    include: { warehouseBranch: true, lines: { where: { destinationBranchId: branchId, quantityConfirmed: null }, include: { product: true } } },
    orderBy: { date: "asc" },
  });
  return rows.map((d) => ({
    distributionId: d.id, seq: d.seq, date: d.date, warehouseName: d.warehouseBranch.name, note: d.note,
    lines: d.lines.map((l) => ({ lineId: l.id, productId: l.productId, productName: l.product.name, unit: l.product.unit, quantitySent: l.quantitySent })),
  }));
}

export type ProductDistributionStats = {
  warehouseBreakdown: { branchId: string; branchName: string; available: number }[];
  totalWarehouseQty: number;
  totalDistributedQty: number; // sum quantitySent, status in [approved, completed]
  totalReceivedByBranchesQty: number; // sum quantityConfirmed, status = completed
  branchReceivedBreakdown: { branchId: string; branchName: string; confirmedQty: number }[];
  // Lifetime cumulative sum of every StockReceipt ever recorded for this product at each branch
  // (from any source — daily report, goods receipt, or distribution confirm). There is no
  // sell-through/depletion mechanism anywhere in this app (StockMovement's "sale" type is
  // declared in the schema comment but no row of that type has ever been created), so this is a
  // cumulative-received figure, not a live "net of sales" on-hand figure.
  currentBranchStock: { branchId: string; branchName: string; stockQty: number }[];
  distributionHistory: { id: string; seq: number; date: Date; destinationBranchName: string; quantitySent: number; quantityConfirmed: number | null; status: string }[];
  totalMovements: number;
};

export async function getProductDistributionStats(productId: string): Promise<ProductDistributionStats> {
  const warehouses = await getWarehouseBranches();
  const warehouseMaps = await getWarehouseStockMaps(warehouses.map((w) => w.id));
  const warehouseBreakdown = warehouses.map((w) => ({ branchId: w.id, branchName: w.name, available: warehouseMaps.get(w.id)?.get(productId) ?? 0 }));
  const totalWarehouseQty = warehouseBreakdown.reduce((a, w) => a + w.available, 0);

  const [distributedAgg, lines, branchStockRows, movementCount, branches] = await Promise.all([
    prisma.distributionLine.aggregate({ where: { productId, distribution: { status: { in: ["approved", "completed"] } } }, _sum: { quantitySent: true } }),
    prisma.distributionLine.findMany({
      where: { productId },
      include: { distribution: true, destinationBranch: true },
      orderBy: { distribution: { date: "desc" } },
    }),
    prisma.stockReceipt.groupBy({ by: ["branchId"], where: { productId }, _sum: { quantity: true } }),
    prisma.stockMovement.count({ where: { productId } }),
    prisma.branch.findMany({ select: { id: true, name: true } }),
  ]);

  const branchNameById = new Map(branches.map((b) => [b.id, b.name]));

  // A line's own quantityConfirmed is the authoritative "this branch received it" signal —
  // independent of the header's rollup status, since a sibling branch in the same multi-branch
  // Distribution may still be pending (keeping the header at "approved").
  const confirmedLines = lines.filter((l) => l.quantityConfirmed != null);
  const totalReceivedByBranchesQty = confirmedLines.reduce((a, l) => a + (l.quantityConfirmed ?? 0), 0);

  const receivedByBranch = new Map<string, number>();
  for (const l of confirmedLines) {
    const key = l.destinationBranchId;
    receivedByBranch.set(key, (receivedByBranch.get(key) ?? 0) + (l.quantityConfirmed ?? 0));
  }
  const branchReceivedBreakdown = [...receivedByBranch.entries()].map(([branchId, confirmedQty]) => ({ branchId, branchName: branchNameById.get(branchId) ?? "—", confirmedQty }));

  const currentBranchStock = branchStockRows.map((r) => ({ branchId: r.branchId, branchName: branchNameById.get(r.branchId) ?? "—", stockQty: r._sum.quantity ?? 0 }));

  const distributionHistory = lines.map((l) => ({
    id: l.distribution.id, seq: l.distribution.seq, date: l.distribution.date,
    destinationBranchName: l.destinationBranch.name,
    quantitySent: l.quantitySent, quantityConfirmed: l.quantityConfirmed, status: l.distribution.status,
  }));

  return {
    warehouseBreakdown, totalWarehouseQty,
    totalDistributedQty: distributedAgg._sum.quantitySent ?? 0,
    totalReceivedByBranchesQty,
    branchReceivedBreakdown,
    currentBranchStock,
    distributionHistory,
    totalMovements: movementCount,
  };
}

// Point-in-time total stock across every warehouse branch — the Dashboard's Warehouse Stock KPI,
// deliberately NOT date-filtered (see getWarehouseStockMap's "compute, don't store" comment above;
// there's no historical stock-level tracking to range-query even if it were).
export const getWarehouseStockTotal = cache(async (): Promise<number> => {
  const warehouses = await getWarehouseBranches();
  const warehouseMaps = await getWarehouseStockMaps(warehouses.map((w) => w.id));
  return [...warehouseMaps.values()].reduce((sum, m) => sum + [...m.values()].reduce((a, v) => a + v, 0), 0);
});

export type DistributionVsReceivedRow = { branchId: string; branchName: string; distributedQty: number; receivedQty: number };

// Per-branch Distributed vs Received for the Dashboard's comparison chart — sums every
// DistributionLine whose parent Distribution falls in [from,to), regardless of status (a line
// not yet confirmed just contributes 0 to receivedQty, same convention as quantityConfirmed
// being null everywhere else in this file).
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

// The cross-product movement ranking Faraj AI's inventory section reuses for "which product is
// moving fastest" style questions — no such ranking existed anywhere before (only the
// single-product getProductDistributionStats below). Filtered to approved/completed
// distributions only (matching getProductDistributionStats's own, more accurate precedent,
// rather than getDistributionVsReceivedByBranch's status-blind behavior above — a pre-existing
// inconsistency between those two sibling functions, left alone, not fixed here).
export type TopDistributedProduct = { productId: string; productName: string; distributedQty: number };
export async function getTopDistributedProducts(from: Date, to: Date, limit = 8): Promise<TopDistributedProduct[]> {
  const rows = await prisma.distributionLine.groupBy({
    by: ["productId"],
    where: { distribution: { date: { gte: from, lt: to }, status: { in: ["approved", "completed"] } } },
    _sum: { quantitySent: true },
    orderBy: { _sum: { quantitySent: "desc" } },
    take: limit,
  });
  const products = await prisma.product.findMany({ where: { id: { in: rows.map((r) => r.productId) } }, select: { id: true, name: true } });
  const nameById = new Map(products.map((p) => [p.id, p.name]));
  return rows
    .map((r) => ({ productId: r.productId, productName: nameById.get(r.productId) ?? "—", distributedQty: r._sum.quantitySent ?? 0 }))
    .filter((r) => r.distributedQty > 0);
}
