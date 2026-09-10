// Central (Head Office) & branch stock — live current-state figures for the Inventory and
// Products modules. Mirrors lib/metrics.ts's "Cash Calculation Service" style: everything here
// is computed live from SupplierPurchaseLine/StockReceipt/StockMovement rows — no stock-on-hand
// field is ever stored, matching this app's "compute, don't store" philosophy used everywhere
// else (Available Cash, Outstanding Supplier Balance, etc.). Product Distribution (Main
// Warehouse -> Branches transfers) was a separate feature that used to live in this file too —
// removed, but its DistributionLine table is still read here: it can carry real
// committed-but-unconfirmed stock from before removal, so getWarehouseStockMaps below still nets
// it out of central-stock availability rather than silently double-counting stock that's already
// left the warehouse.
//
// Business model (2026-09-07): Faraj OS has no warehouse-management workflow the user needs to
// operate — the model is SUPPLIER -> PURCHASE -> CENTRAL/HEAD OFFICE STOCK -> DISPATCH -> BRANCH
// STOCK. `Branch.type === "warehouse"` still exists at the schema level (kept — see
// getCentralBranch's own comment for why this isn't removed), but the user-facing concept is one
// single "Central Stock" pool, not a pickable "Warehouse A / B / C" list. A SupplierPurchase line
// with a registered `productId`, NOT linked to a GoodsReceipt (`goodsReceiptId` null) and not
// voided, now contributes its own quantity directly to Central Stock the instant it's saved — no
// separate Goods Received step required (see getWarehouseStockMaps' own comment for the exact
// rule and why a GoodsReceipt-linked purchase is deliberately excluded, to avoid double-counting
// the same physical goods twice).
import { cache } from "react";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { calculateLineTotal } from "./calc";
import { computeStockStatus, type StockStatus } from "./stockStatus";

// Accepts either the module-level PrismaClient (the default, for ordinary reads) or an
// in-progress transaction client. Exported so app/actions.ts's purchase edit/void safety checks
// (checkPurchaseStockReduction below) can run inside the SAME advisory-locked transaction other
// stock-mutating actions already use, instead of a second, out-of-transaction read.
export type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

// THE one canonical Central/Head Office Stock location — the first `type: "warehouse"` Branch
// row, ordered by sortOrder (matches "Head Office Warehouse" in this app's real data, which
// already sorts first). Branch.type: "warehouse" is kept as the underlying storage/FK target for
// BranchGoodsDispatch.warehouseId (a real schema requirement) and for any pre-existing warehouse
// rows/history (e.g. a second, currently-empty legacy warehouse branch) — nothing is deleted or
// merged — but it is no longer a user-facing CHOICE: new Supplier Purchases and new Branch
// Dispatches both resolve to this ONE branch automatically, never asking the user to "pick a
// warehouse." Returns null only if no warehouse-type branch exists at all (nothing to attribute
// central stock to yet — callers treat that as "no central stock configured," never as an error).
export async function getCentralBranch(client: PrismaOrTx = prisma): Promise<{ id: string; name: string } | null> {
  return client.branch.findFirst({ where: { type: "warehouse", active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } });
}

export async function getWarehouseBranches(): Promise<{ id: string; name: string }[]> {
  return prisma.branch.findMany({ where: { type: "warehouse", active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } });
}

// Available Central Stock per product = approved-goods-receipt StockReceipt sums (only
// StockReceipt rows tied to a GoodsReceipt whose status is "approved" count — see the
// GoodsReceipt approval workflow, kept for historical/optional-receiving compatibility — see
// this function's own "purchaseStockIn" bucket below for the current, primary stock-in path) +
// any StockReceipt rows not tied to a GoodsReceipt at all (e.g. entered directly via a Daily
// Report's Stock In step) - committed-but-not-yet-confirmed Distribution quantities (status
// "approved" or "completed" — completed still counts here since that stock has physically left
// the warehouse) + manual StockMovement "adjustment" entries (signed, see createStockAdjustment
// in app/actions.ts) + approved BranchGoodsDispatch stock-out StockMovement "dispatch" entries
// (2026-09-06, always negative — see createBranchGoodsDispatch; only counted once the parent
// dispatch's own status is "approved", same approved-only gate as the GoodsReceipt-linked
// StockReceipt bucket above, via the dispatchId join) + SupplierPurchase quantities (2026-09-07 —
// see this file's own header comment on the SUPPLIER -> PURCHASE -> CENTRAL STOCK model).
//
// A SupplierPurchaseLine counts here ONLY when: it has a registered `productId` (a free-text-only
// line has no real Product to attribute stock to — never invented), its parent purchase is not
// voided, AND its parent purchase has no linked GoodsReceipt (`goodsReceiptId === null`). The
// last condition is the anti-double-count rule: a purchase that IS linked to a GoodsReceipt keeps
// deferring to that receipt's own StockReceipt quantity exactly as it always has (preserving
// every existing historical record's calculated stock byte-for-byte, per the explicit
// no-retroactive-reinterpretation requirement) — its own `quantity` is never ALSO added on top.
// Every purchase-driven unit is attributed to the ONE canonical Central Branch (getCentralBranch)
// — Purchase has no location field of its own, and the business model has exactly one Central
// Stock pool, never a per-purchase warehouse choice.
//
// Batched form of getWarehouseStockMap — one set of queries (filtered to `branchId: { in: ... }`)
// covering every requested warehouse, instead of one set per warehouse. Callers that need every
// warehouse's stock (getProductDistributionStats, getWarehouseStockTotal, the Product Distribution
// page) previously ran `warehouses.map((w) => getWarehouseStockMap(w.id))`, which is 4 queries per
// warehouse; this is 4 queries total regardless of warehouse count.
export async function getWarehouseStockMaps(warehouseBranchIds: string[], client: PrismaOrTx = prisma): Promise<Map<string, Map<string, number>>> {
  const maps = new Map<string, Map<string, number>>();
  for (const id of warehouseBranchIds) maps.set(id, new Map());
  if (warehouseBranchIds.length === 0) return maps;

  const [approvedReceipts, directReceipts, committed, adjustments, dispatches, centralBranch, purchaseStockIn] = await Promise.all([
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
    getCentralBranch(client),
    client.supplierPurchaseLine.groupBy({
      by: ["productId"],
      where: { productId: { not: null }, purchase: { voidedAt: null, goodsReceiptId: null } },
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
  // Only attributed when the caller actually asked about the Central Branch — a caller that
  // requested some other warehouse-type branch's stock alone never sees purchase-driven units
  // misattributed to it.
  if (centralBranch && warehouseBranchIds.includes(centralBranch.id)) {
    for (const r of purchaseStockIn) add(centralBranch.id, r.productId, r._sum.quantity);
  }
  return maps;
}

// Checks whether editing or voiding a SupplierPurchase would drive any affected product's
// Central Stock negative. Unrelated to Goods Dispatch, which is deliberately allowed to send more
// than Central Stock currently holds (2026-09-07 — see approveBranchGoodsDispatch's own comment)
// — this only guards a PURCHASE edit/void from being the direct cause of stock going negative
// (a dispatch can still take it negative on its own, same as always). Only purchase lines NOT
// linked to a GoodsReceipt ever contribute to
// Central Stock (see getWarehouseStockMaps' own comment), so this compares the OLD contribution
// (old lines, only if oldGoodsReceiptId is null) against the NEW contribution (new lines, only
// if newGoodsReceiptId is null) per product, and rejects only if the NET change for some product
// would remove more than is currently available — an increase, or a change to an already-linked
// purchase that was never contributing to stock, always passes with no check at all. Returns an
// error string to reject, or null to allow. Callers pass the SAME transaction client the rest of
// their write already runs in, so this sees a consistent snapshot under whatever advisory lock
// guards that write.
export async function checkPurchaseStockReduction(
  client: PrismaOrTx,
  oldLines: { productId?: string | null; quantity: number }[], oldGoodsReceiptId: string | null,
  newLines: { productId?: string | null; quantity: number }[], newGoodsReceiptId: string | null,
): Promise<string | null> {
  const deltas = new Map<string, number>();
  if (oldGoodsReceiptId === null) {
    for (const l of oldLines) if (l.productId) deltas.set(l.productId, (deltas.get(l.productId) ?? 0) - l.quantity);
  }
  if (newGoodsReceiptId === null) {
    for (const l of newLines) if (l.productId) deltas.set(l.productId, (deltas.get(l.productId) ?? 0) + l.quantity);
  }
  const reducing = [...deltas.entries()].filter(([, d]) => d < 0);
  if (reducing.length === 0) return null;
  const centralBranch = await getCentralBranch(client);
  if (!centralBranch) return null; // no Central Branch configured yet — nothing to protect against.
  const stockMaps = await getWarehouseStockMaps([centralBranch.id], client);
  const current = stockMaps.get(centralBranch.id) ?? new Map<string, number>();
  for (const [productId, delta] of reducing) {
    const onHand = current.get(productId) ?? 0;
    if (onHand + delta < 0) {
      const product = await client.product.findUnique({ where: { id: productId }, select: { name: true } });
      return `Cannot save this change — ${product?.name ?? "a product"} would go negative in Central Stock (available: ${onHand}, this change would remove ${-delta}). Some of this purchase's stock has likely already been dispatched to branches.`;
    }
  }
  return null;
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
//
// Product.openingQuantity is folded in here too (2026-09-10), same one-time, central-branch-only
// addition getProductStockStats.totalWarehouseQty already makes — see that field's own schema
// comment ("never into any specific warehouse's own breakdown row"). getWarehouseStockMaps itself
// deliberately stays pure (no opening quantity in its own per-warehouse map, since
// checkPurchaseStockReduction and other callers read that directly), so the addition happens only
// here, attributed to whichever row is the ONE canonical Central Branch (getCentralBranch) —
// never to a second/legacy warehouse-type branch, and never more than once regardless of how many
// warehouse branches are requested.
export async function getWarehouseStockRowsForWarehouses(warehouseBranchIds: string[]): Promise<Map<string, WarehouseStockRow[]>> {
  const [stockMaps, products, centralBranch] = await Promise.all([
    getWarehouseStockMaps(warehouseBranchIds),
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, baseCost: true, currency: true, openingQuantity: true } }),
    getCentralBranch(),
  ]);
  const result = new Map<string, WarehouseStockRow[]>();
  for (const id of warehouseBranchIds) {
    const stockMap = stockMaps.get(id) ?? new Map();
    const isCentral = centralBranch?.id === id;
    result.set(id, products.map((p) => {
      const available = (stockMap.get(p.id) ?? 0) + (isCentral ? p.openingQuantity : 0);
      return { productId: p.id, productName: p.name, unit: p.unit, available, unitCost: p.baseCost, costCurrency: p.currency, stockValue: available * p.baseCost };
    }));
  }
  return result;
}

// Live current-state stock for ONE regular branch (not a warehouse) — quantity is the same
// cumulative-received figure getProductDistributionStats.currentBranchStock already establishes
// as this app's meaning of "branch stock" (every StockReceipt ever recorded there, from any
// source, since there's no sell-through/depletion tracking anywhere in this app), plus manual
// StockMovement "adjustment" entries, plus approved BranchGoodsDispatch quantity received
// (2026-09-07 — see this bucket's own comment below for why this is new and how it's gated).
// unitCost/costCurrency are live Product.baseCost/currency (current catalog cost, not a
// historical snapshot — see WarehouseStockRow's comment for why). sellingPrice/priceCurrency come
// from BranchPrice, null until the Branch Manager sets one for that product — this is the ONE
// stock view in the app that includes selling price, and it must only ever be called from Branch
// Manager/Admin-facing code, never from the Warehouse Manager's Product Distribution flow.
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
  const [approvedReceipts, directReceipts, adjustments, dispatchesIn, products, prices] = await Promise.all([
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
    // The destination-branch counterpart to getWarehouseStockMaps' own "dispatches" bucket, which
    // only ever subtracts from the SOURCE warehouse's stock — nothing previously added the
    // dispatched quantity to the RECEIVING branch's own stock at all (2026-09-07 fix; this is the
    // literal "Dispatch 300 -> Luilu1 => Luilu1 stock +300" requirement of the Central/Branch Stock
    // model). Not a groupBy — BranchGoodsDispatchLine has no branchId of its own (only its parent
    // dispatch does), same reason the "committed"/DistributionLine bucket above is fetched raw and
    // reduced in JS. Gated on `dispatch.warehouseId: { not: null }` in addition to `status:
    // "approved"` — deliberately excludes the handful of real historical dispatches created before
    // the Source Warehouse field existed (warehouseId null, confirmed via a live query against
    // production data), which also never had a matching stock-out effect on the Central side, so
    // this keeps both sides of every pre-existing historical dispatch exactly as they've always
    // been calculated: zero on this new bucket, no retroactive change to real historical figures.
    prisma.branchGoodsDispatchLine.findMany({
      where: { productId: { not: null }, dispatch: { branchId: { in: branchIds }, status: "approved", warehouseId: { not: null } } },
      select: { productId: true, quantity: true, dispatch: { select: { branchId: true } } },
    }),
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
  for (const r of dispatchesIn) add(r.dispatch.branchId, r.productId, r.quantity);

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
  // Product.minimumStock, passed straight through so the Product Detail view can show it
  // alongside totalWarehouseQty (Central Stock) without a second query — see computeStockStatus
  // below for the shared Low Stock / Out of Stock / Normal rule this and getProductStockLevels
  // both use.
  minimumStock: number;
  // The product's own starting quantity (Product.openingQuantity), set once at creation —
  // deliberately not attributed to any specific warehouse's own breakdown row above (this app's
  // stock is otherwise always location-scoped), only ever added once into totalWarehouseQty
  // below. See the schema's own comment on Product.openingQuantity.
  openingQuantity: number;
  // Lifetime cumulative sum of every StockReceipt ever recorded for this product at each branch
  // (from any source — daily report or goods receipt), plus approved BranchGoodsDispatch quantity
  // received (2026-09-07 — same bucket, same warehouseId-not-null gate, as
  // getBranchStockRowsForBranches' own comment explains). There is no sell-through/depletion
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

  const [product, approvedBranchReceipts, directBranchReceipts, dispatchesIn, movementCount, branches] = await Promise.all([
    prisma.product.findUnique({ where: { id: productId }, select: { openingQuantity: true, minimumStock: true } }),
    // Same approved-only rule as getBranchStockRowsForBranches/getWarehouseStockMaps — a
    // GoodsReceipt-linked StockReceipt only counts once its parent GoodsReceipt is approved.
    prisma.stockReceipt.groupBy({ by: ["branchId"], where: { productId, goodsReceiptId: { not: null }, goodsReceipt: { status: "approved" } }, _sum: { quantity: true } }),
    prisma.stockReceipt.groupBy({ by: ["branchId"], where: { productId, goodsReceiptId: null }, _sum: { quantity: true } }),
    // See getBranchStockRowsForBranches' own comment on this exact bucket/gate.
    prisma.branchGoodsDispatchLine.findMany({
      where: { productId, dispatch: { status: "approved", warehouseId: { not: null } } },
      select: { quantity: true, dispatch: { select: { branchId: true } } },
    }),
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
  for (const r of dispatchesIn) branchStockQty.set(r.dispatch.branchId, (branchStockQty.get(r.dispatch.branchId) ?? 0) + r.quantity);
  const currentBranchStock = [...branchStockQty.entries()].map(([branchId, stockQty]) => ({ branchId, branchName: branchNameById.get(branchId) ?? "—", stockQty }));

  return { warehouseBreakdown, totalWarehouseQty, minimumStock: product?.minimumStock ?? 0, openingQuantity, currentBranchStock, totalMovements: movementCount };
}

// Every product's live Central Stock vs. its own minimumStock — powers the Products page's Low
// Stock card/list (2026-09-07). Central Stock here is deliberately getProductStockStats'
// totalWarehouseQty (Central Stock + Opening Quantity, exactly what the Product Detail modal
// already shows) for BOTH figures, per-product, rather than a separate hand-rolled batch query —
// this app's product catalogue is small enough that the N-query cost is negligible, and reusing
// the exact same canonical function the Product Detail modal already calls guarantees this list
// can never disagree with what that modal shows for the same product. Never a second stock
// formula — see getWarehouseStockMaps' own header comment for the one engine both ultimately read.
export type ProductStockLevel = {
  productId: string; productName: string; unit: string;
  centralStock: number; minimumStock: number; difference: number; status: StockStatus;
};
export async function getProductStockLevels(): Promise<ProductStockLevel[]> {
  const products = await prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true } });
  return Promise.all(products.map(async (p) => {
    const stats = await getProductStockStats(p.id);
    const centralStock = stats.totalWarehouseQty;
    return {
      productId: p.id, productName: p.name, unit: p.unit,
      centralStock, minimumStock: stats.minimumStock, difference: centralStock - stats.minimumStock,
      status: computeStockStatus(centralStock, stats.minimumStock),
    };
  }));
}

// Point-in-time total stock across every warehouse branch — the Dashboard's Warehouse Stock KPI,
// deliberately NOT date-filtered (see this file's own top-of-file "compute, don't store" comment;
// there's no historical stock-level tracking to range-query even if it were). Plus every product's
// openingQuantity, summed once across the whole catalogue — same addition
// getWarehouseStockRowsForWarehouses makes for the Inventory page's own Central Stock table, so
// this KPI never disagrees with that table for the same underlying stock.
export const getWarehouseStockTotal = cache(async (): Promise<number> => {
  const [warehouses, openingTotal] = await Promise.all([
    getWarehouseBranches(),
    prisma.product.aggregate({ _sum: { openingQuantity: true } }),
  ]);
  const warehouseMaps = await getWarehouseStockMaps(warehouses.map((w) => w.id));
  const breakdownTotal = [...warehouseMaps.values()].reduce((sum, m) => sum + [...m.values()].reduce((a, v) => a + v, 0), 0);
  return breakdownTotal + (openingTotal._sum.openingQuantity ?? 0);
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
