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
import { fmt, fmtDateInput, parseBusinessDate, endOfBusinessDate, warehouseDisplayName } from "./format";
import { computeStockStatus, type StockStatus } from "./stockStatus";
import { convertOneWay } from "./currencySettlementMath";
import { getCurrentExchangeRate } from "./currencySettlement";
import { getDeclarerDispatchedValueByProduct, type DeclarerDispatchedValue } from "./declarers";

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
// voided, its parent purchase has no linked GoodsReceipt (`goodsReceiptId === null`), AND its
// parent purchase has no Declarer attached (`declarerId === null`, 2026-09-11 — see
// SupplierPurchase.declarerId's own comment: a declarer-routed purchase's goods land in Declarer
// Stock instead, via lib/declarers.ts, and only reach here once a DeclarerDispatch for them is
// approved, added below). The goodsReceiptId condition is the pre-existing anti-double-count
// rule: a purchase that IS linked to a GoodsReceipt keeps deferring to that receipt's own
// StockReceipt quantity exactly as it always has (preserving every existing historical record's
// calculated stock byte-for-byte, per the explicit no-retroactive-reinterpretation requirement)
// — its own `quantity` is never ALSO added on top. Every purchase-driven unit is attributed to
// the ONE canonical Central Branch (getCentralBranch) — Purchase has no location field of its
// own, and the business model has exactly one Central Stock pool, never a per-purchase warehouse
// choice.
//
// GoodsReceipt bypass, audited & documented (2026-09-11, §4 of that audit): approvedReceipts/
// directReceipts below (StockReceipt rows, via GoodsReceipt) are DELIBERATELY left completely
// untouched by the Declarer redesign — they still count directly toward Central/branch stock
// exactly as before, even for a product that also has a declarer. This is intentional, not an
// oversight: GoodsReceipt is a genuinely SEPARATE, lighter-weight workflow ("record what
// physically showed up," see RecordGoodsReceivedForm.tsx) that captures productId+quantity ONLY
// — it has no unitCost/declarationFee fields anywhere in its form or schema (StockReceipt itself
// has no cost concept at all), so there is no landed cost to attribute to Declarer Stock even if
// it were routed there. A GoodsReceipt also isn't required to link to any SupplierPurchase at all
// (SupplierPurchase.goodsReceiptId is optional) and can target a regular branch directly, bypassing
// Central Stock entirely — a real, independent "goods arrived" confirmation, not a duplicate of
// the Purchase-time declarer routing this file's own header comment describes. A purchase that
// DOES go through a Declarer is expected to use Declarer Dispatch as its own "goods physically
// arrived at Central Stock" confirmation instead of a second GoodsReceipt — createSupplierPurchase/
// updateSupplierPurchase (app/actions.ts) already reject setting both goodsReceiptId AND
// declarerId on the same purchase, so a purchase can never double-contribute through both paths.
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

  const [approvedReceipts, directReceipts, committed, adjustments, dispatches, centralBranch, purchaseStockIn, declarerDispatchIn, branchSettlementIn] = await Promise.all([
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
      where: { productId: { not: null }, purchase: { voidedAt: null, goodsReceiptId: null, declarerId: null } },
      _sum: { quantity: true },
    }),
    // The Declarer Stock -> Central Stock leg (2026-09-11) — same approved-only gate as every
    // other bucket here (approvedReceipts/dispatches above): a pending DeclarerDispatch has zero
    // stock effect on either side (see getDeclarerStockRows in lib/declarers.ts for the Declarer
    // Stock side of this same transfer).
    client.declarerDispatchLine.groupBy({
      by: ["productId"],
      where: { dispatch: { status: "approved" } },
      _sum: { quantity: true },
    }),
    // The Branch Stock -> Central Stock leg (2026-09-13, Branch Goods Settlement — a RETURN of
    // goods, exact mirror-image of the Declarer Stock -> Central Stock leg above) — same
    // approved-only gate: a pending/submitted/rejected/cancelled settlement has zero stock effect
    // on either side (see the settlementsOut bucket in getBranchStockRowsForBranches below for the
    // Branch Stock side of this same transfer). Read directly from the settlement's own line
    // items, never a second StockMovement row — same "one movement record, destination read live
    // from the transfer's own lines" shape the dispatch buckets above already use.
    client.branchGoodsSettlementLine.groupBy({
      by: ["productId"],
      where: { productId: { not: null }, settlement: { status: "approved" } },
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
    for (const r of declarerDispatchIn) add(centralBranch.id, r.productId, r._sum.quantity);
    for (const r of branchSettlementIn) add(centralBranch.id, r.productId, r._sum.quantity);
  }
  return maps;
}

// Checks whether editing or voiding a SupplierPurchase would drive any affected product's
// Central Stock OR Declarer Stock negative (2026-09-11: extended to cover both — a purchase now
// contributes to exactly one of the two, never both at once, see getWarehouseStockMaps' own
// comment). Unrelated to Goods Dispatch/Declarer Dispatch, which are deliberately allowed to send
// more than the source currently holds (2026-09-07 — see approveBranchGoodsDispatch's own
// comment) — this only guards a PURCHASE edit/void from being the direct cause of stock going
// negative (a dispatch can still take it negative on its own, same as always).
//
// A purchase line only ever contributes to ONE regime at a time: Central Stock when it has no
// linked GoodsReceipt AND no Declarer; Declarer Stock (under that one specific declarer) when it
// has a Declarer attached. This compares the OLD contribution (old lines, under oldGoodsReceiptId/
// oldDeclarerId) against the NEW contribution (new lines, under newGoodsReceiptId/newDeclarerId)
// per product PER REGIME — including the edge case where an edit moves a purchase from one
// declarer to another, or between "has a declarer" and "goes straight to Central" — and rejects
// if the NET change for some product in some regime would remove more than is currently
// available there. Returns an error string to reject, or null to allow. Callers pass the SAME
// transaction client the rest of their write already runs in, so this sees a consistent snapshot
// under whatever advisory lock guards that write.
export async function checkPurchaseStockReduction(
  client: PrismaOrTx,
  oldLines: { productId?: string | null; quantity: number }[], oldGoodsReceiptId: string | null, oldDeclarerId: string | null,
  newLines: { productId?: string | null; quantity: number }[], newGoodsReceiptId: string | null, newDeclarerId: string | null,
): Promise<string | null> {
  // Central Stock regime — only lines whose purchase (old/new respectively) has neither a linked
  // GoodsReceipt nor a Declarer attached.
  const centralDeltas = new Map<string, number>();
  if (oldGoodsReceiptId === null && oldDeclarerId === null) {
    for (const l of oldLines) if (l.productId) centralDeltas.set(l.productId, (centralDeltas.get(l.productId) ?? 0) - l.quantity);
  }
  if (newGoodsReceiptId === null && newDeclarerId === null) {
    for (const l of newLines) if (l.productId) centralDeltas.set(l.productId, (centralDeltas.get(l.productId) ?? 0) + l.quantity);
  }
  const centralReducing = [...centralDeltas.entries()].filter(([, d]) => d < 0);
  if (centralReducing.length > 0) {
    const centralBranch = await getCentralBranch(client);
    if (centralBranch) {
      const stockMaps = await getWarehouseStockMaps([centralBranch.id], client);
      const current = stockMaps.get(centralBranch.id) ?? new Map<string, number>();
      for (const [productId, delta] of centralReducing) {
        const onHand = current.get(productId) ?? 0;
        if (onHand + delta < 0) {
          const product = await client.product.findUnique({ where: { id: productId }, select: { name: true } });
          return `Cannot save this change — ${product?.name ?? "a product"} would go negative in Central Stock (available: ${onHand}, this change would remove ${-delta}). Some of this purchase's stock has likely already been dispatched to branches.`;
        }
      }
    }
  }

  // Declarer Stock regime — grouped by declarer, since an edit could move a purchase from one
  // declarer to another (old declarer loses these lines' contribution, new declarer gains it).
  const declarerDeltas = new Map<string, Map<string, number>>(); // declarerId -> productId -> delta
  const bump = (declarerId: string | null, productId: string | null | undefined, delta: number) => {
    if (!declarerId || !productId) return;
    const perProduct = declarerDeltas.get(declarerId) ?? new Map<string, number>();
    perProduct.set(productId, (perProduct.get(productId) ?? 0) + delta);
    declarerDeltas.set(declarerId, perProduct);
  };
  if (oldDeclarerId) for (const l of oldLines) bump(oldDeclarerId, l.productId, -l.quantity);
  if (newDeclarerId) for (const l of newLines) bump(newDeclarerId, l.productId, l.quantity);
  if (declarerDeltas.size > 0) {
    const { getDeclarerStockMap } = await import("./declarers");
    const stockMaps = await getDeclarerStockMap([...declarerDeltas.keys()], client);
    for (const [declarerId, perProduct] of declarerDeltas) {
      const current = stockMaps.get(declarerId) ?? new Map<string, number>();
      for (const [productId, delta] of perProduct) {
        if (delta >= 0) continue;
        const onHand = current.get(productId) ?? 0;
        if (onHand + delta < 0) {
          const product = await client.product.findUnique({ where: { id: productId }, select: { name: true } });
          return `Cannot save this change — ${product?.name ?? "a product"} would go negative in Declarer Stock (available: ${onHand}, this change would remove ${-delta}). Some of this purchase's stock has likely already been dispatched to Central Stock.`;
        }
      }
    }
  }
  return null;
}

// The Central Stock counterpart to getDeclarerStockRows' own weighted-average pool (lib/
// declarers.ts) — same reasoning applied to the SUPPLIER -> PURCHASE -> CENTRAL STOCK leg instead
// of the declarer one: this app has no FIFO/batch depletion tracking (Central Stock's own quantity
// is already a plain running total, never per-batch — see getWarehouseStockMaps above), so a
// perpetual quantity-weighted average over every contributing purchase line is the correct match
// for that same quantity, not a single most-recent price. 2026-09-14 "Purchase -> Central Stock"
// fix — this DIDN'T EXIST before: getWarehouseStockRowsForWarehouses valued every non-declarer
// unit at Product.baseCost regardless of what was actually paid for it (baseCost defaults to 0 for
// a product quick-created from the Purchase form and is never updated by a purchase), so newly
// purchased stock showed a $0/0 CDF Stock Value even though the quantity itself was already
// correct — the root cause behind "Purchase → Central Stock not updating".
//
// Scoped with the EXACT SAME filter getWarehouseStockMaps' own purchaseStockIn bucket already uses
// (voidedAt: null, goodsReceiptId: null, declarerId: null) — a line only ever contributes its cost
// here when its quantity ALSO contributes to Central Stock via that bucket, so the two can never
// disagree about which lines are "in" (no double counting, no orphaned valuation).
//
// `productCurrencyById` narrows each line's cost into that PRODUCT's own catalog currency: a line
// already in that currency is summed directly (the common case, and the only case the ticket's own
// reproduction scenario exercises); a line in the OTHER currency converts via that SPECIFIC
// purchase's own stored historical exchangeRate (SupplierPurchase.exchangeRate) — never today's
// rate (rule: never fabricate/use a current rate for an old Purchase). A cross-currency line whose
// own purchase has no stored rate contributes nothing here — its quantity still counts toward
// Central Stock as always (getWarehouseStockMaps is untouched), it just falls back to
// Product.baseCost for valuation via the "other" bucket in getWarehouseStockRowsForWarehouses
// below, exactly like every other un-priceable stock source (opening quantity, Goods Receipts,
// manual adjustments) already does — never an invented rate.
export type PurchaseCostBothCurrencies = { quantity: number; costValueCdf: number; costValueUsd: number };

// 2026-09-18 "Stock valuation — historical FX, no Combined row" fix — generalizes the original
// getPurchaseCostByProduct (which computed cost in ONE target currency, the product's own) into
// BOTH currencies at once, in the same single query pass, so the General Report/Central Stock
// Report/Declarer Stock Report can show a genuine historical-cost USD figure alongside the native
// FC figure without a second query or a second costing engine. `quantity` is currency-agnostic —
// a line's full quantity counts once, regardless of which currency (or both) its cost could be
// expressed in — so a caller blending this against the declarer/baseCost buckets (see
// getWarehouseStockRowsForWarehouses below) gets the exact same purchase-sourced quantity cap for
// both currency computations; only the per-unit COST differs. A line already in a target currency
// needs no rate at all (direct sum); a line in the OTHER currency converts via THAT SPECIFIC
// purchase's own stored historical exchangeRate (SupplierPurchase.exchangeRate) — never today's
// rate, never a fabricated one. If a cross-currency line's purchase has no stored rate, that one
// target currency's costValue simply doesn't include it (quantity still counts, so the resulting
// weighted-average unit cost for that currency is a genuine average over however much COULD be
// priced — never silently zeroed, never fabricated).
export async function getPurchaseCostByProductBothCurrencies(client: PrismaOrTx = prisma): Promise<Map<string, PurchaseCostBothCurrencies>> {
  const lines = await client.supplierPurchaseLine.findMany({
    where: { productId: { not: null }, purchase: { voidedAt: null, goodsReceiptId: null, declarerId: null } },
    select: { productId: true, quantity: true, unitCost: true, purchase: { select: { currency: true, exchangeRate: true } } },
  });
  const byProduct = new Map<string, PurchaseCostBothCurrencies>();
  for (const l of lines) {
    if (!l.productId || l.quantity <= 0) continue;
    const entry = byProduct.get(l.productId) ?? { quantity: 0, costValueCdf: 0, costValueUsd: 0 };
    entry.quantity += l.quantity;
    if (l.purchase.currency === "CDF") {
      entry.costValueCdf += l.quantity * l.unitCost;
      const usdUnit = convertOneWay(l.unitCost, "CDF", l.purchase.exchangeRate ?? null);
      if (usdUnit !== null) entry.costValueUsd += l.quantity * usdUnit;
    } else {
      entry.costValueUsd += l.quantity * l.unitCost;
      const cdfUnit = convertOneWay(l.unitCost, "USD", l.purchase.exchangeRate ?? null);
      if (cdfUnit !== null) entry.costValueCdf += l.quantity * cdfUnit;
    }
    byProduct.set(l.productId, entry);
  }
  return byProduct;
}

// unitCost/costCurrency are Product.baseCost/currency, live — this is a CURRENT-STATE view
// (what's on hand right now, valued at today's catalog cost), unlike a Distribution record's own
// unitCost/unitCostCurrency, which is a snapshot of what the cost was at the moment that specific
// transfer happened (see the schema comment on DistributionLine.unitCost) — UNLESS this row's
// quantity includes stock that arrived via an approved Declarer Dispatch (2026-09-11 audit fix),
// in which case that portion keeps ITS OWN real landed cost (see below) instead of being silently
// revalued at the catalog figure the moment it crosses into Central Stock. Deliberately no
// selling-price field on this type at all — this is the Warehouse Manager's view, and the
// Warehouse Manager must never see branch selling prices (see getBranchStockRows for that).
// stockValueCdf/stockValueUsd (2026-09-18 "Stock valuation — historical FX, no Combined row" fix)
// are ADDITIVE — unitCost/costCurrency/stockValue (the product's own native-currency figure) stay
// byte-identical to before, for every existing consumer (Inventory page's own Central/Declarer
// Stock tables, etc.). The new pair values the SAME blended quantity (declarer-sourced +
// purchase-sourced + baseCost-fallback, same capping logic, computed once and shared) in BOTH
// currencies: the purchase-sourced portion via getPurchaseCostByProductBothCurrencies (each
// purchase's OWN historical exchangeRate, never today's); the declarer-sourced portion's
// cross-currency conversion and the baseCost-fallback portion both via the CURRENT company rate
// (getCurrentExchangeRate) — the same already-established convention this function already used
// for the declarer bucket's cross-currency case (never a NEW rule), and consistent with
// baseCost's own nature (a live, current-state catalog figure with no historical cost basis to
// preserve in the first place — never a violation of "never revalue historical stock at today's
// rate", since that portion never had a historical rate to begin with). A portion that can't be
// converted (no company rate configured at all) contributes 0 to it, same "no rate yet -> 0,
// never fabricated" convention this function's own declarer-bucket handling already uses — never
// null here; callers that need to distinguish "genuinely zero" from "no rate configured company-
// wide" check getCurrentExchangeRate()/ManagementSummary.stockExchangeRate directly (a single,
// simple, whole-company condition) rather than this per-row pair trying to encode it.
export type WarehouseStockRow = {
  productId: string; productName: string; unit: string; available: number; unitCost: number; costCurrency: string; stockValue: number;
  stockValueCdf: number; stockValueUsd: number;
};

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
//
// Landed-cost preservation (2026-09-11 audit fix, extended 2026-09-14 — see
// getPurchaseCostByProduct's own header comment above for the second bucket added then): for the
// Central Branch specifically, any product with approved-Declarer-Dispatch-sourced quantity AND/OR
// direct-Purchase-sourced quantity gets a BLENDED valuation instead of the plain
// `available * p.baseCost` every other row (and every non-central warehouse) still uses untouched
// — each sourced portion is valued at its own real weighted-average cost, and only whatever
// quantity remains after both (opening quantity, Goods Receipts, manual adjustments, Branch Goods
// Settlement returns — none of which carry any cost data of their own) falls back to
// Product.baseCost exactly as before. A cross-currency declarer amount (rare — a product whose
// catalog currency differs from the currency its declarer-routed purchase was recorded in) is
// converted for DISPLAY ONLY via the current company exchange rate (same informational-conversion
// convention as every other "Equivalent" figure in this app, e.g. Purchase's own Converted Value
// field) — never a second valuation engine, and the underlying DeclarerDispatchLine row itself is
// never touched or recalculated. The direct-Purchase bucket instead uses each purchase's OWN
// stored historical rate (getPurchaseCostByProduct), never today's — see that function's own
// comment for why the two buckets deliberately convert differently.
export async function getWarehouseStockRowsForWarehouses(warehouseBranchIds: string[]): Promise<Map<string, WarehouseStockRow[]>> {
  const [stockMaps, products, centralBranch, currentRate] = await Promise.all([
    getWarehouseStockMaps(warehouseBranchIds),
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, baseCost: true, currency: true, openingQuantity: true } }),
    getCentralBranch(),
    getCurrentExchangeRate(),
  ]);
  const rate = currentRate?.rate ?? null;
  const centralRequested = warehouseBranchIds.some((id) => id === centralBranch?.id);
  const [declarerValueByProduct, purchaseCostByProduct] = centralRequested
    ? await Promise.all([getDeclarerDispatchedValueByProduct(), getPurchaseCostByProductBothCurrencies()])
    : [new Map<string, DeclarerDispatchedValue>(), new Map<string, PurchaseCostBothCurrencies>()];
  const result = new Map<string, WarehouseStockRow[]>();
  for (const id of warehouseBranchIds) {
    const stockMap = stockMaps.get(id) ?? new Map();
    const isCentral = centralBranch?.id === id;
    result.set(id, products.map((p) => {
      const available = (stockMap.get(p.id) ?? 0) + (isCentral ? p.openingQuantity : 0);
      const declarerInfo = isCentral ? declarerValueByProduct.get(p.id) : undefined;
      const purchaseInfo = isCentral ? purchaseCostByProduct.get(p.id) : undefined;
      if ((!declarerInfo || declarerInfo.quantity <= 0) && (!purchaseInfo || purchaseInfo.quantity <= 0)) {
        const nativeValue = available * p.baseCost;
        // No historical cost basis at all for this row (pure catalog cost) — the "other" currency
        // can only ever come from today's company rate (never a historical one, since none applies
        // here — baseCost is itself a live, current-state figure, not a snapshot of a real past
        // transaction). 0 when no rate is configured, matching this function's own established
        // "no rate yet -> 0, never fabricated" convention for the declarer cross-currency case below.
        const stockValueCdf = p.currency === "CDF" ? nativeValue : (convertOneWay(nativeValue, "USD", rate) ?? 0);
        const stockValueUsd = p.currency === "USD" ? nativeValue : (convertOneWay(nativeValue, "CDF", rate) ?? 0);
        return { productId: p.id, productName: p.name, unit: p.unit, available, unitCost: p.baseCost, costCurrency: p.currency, stockValue: nativeValue, stockValueCdf, stockValueUsd };
      }
      let declarerValue = 0, declarerValueCdf = 0, declarerValueUsd = 0;
      if (declarerInfo && declarerInfo.quantity > 0) {
        for (const [cur, val] of declarerInfo.valueByCurrency) {
          if (cur === p.currency) declarerValue += val; else declarerValue += convertOneWay(val, cur as "CDF" | "USD", rate) ?? 0; // no company exchange rate recorded yet — that portion's value is 0 until one is, never fabricated.
          // Both-currency accumulation: native-direct for the matching currency, converted (via
          // the same current rate — this bucket has no per-line historical rate) for the other.
          if (cur === "CDF") { declarerValueCdf += val; declarerValueUsd += convertOneWay(val, "CDF", rate) ?? 0; }
          else { declarerValueUsd += val; declarerValueCdf += convertOneWay(val, "USD", rate) ?? 0; }
        }
      }
      // declarerInfo.quantity/declarerValue and purchaseInfo.quantity/costValueCdf/costValueUsd
      // are each CUMULATIVE all-time figures (getDeclarerDispatchedValueByProduct/
      // getPurchaseCostByProductBothCurrencies never decrease them when that stock later leaves
      // Central Stock via a Branch Goods Dispatch) — `available` is the CURRENT quantity, which
      // can be less than either cumulative figure once some has shipped onward. Bug fixed
      // 2026-09-12 (declarer bucket only, extended here to the same two-bucket shape): the naive
      // `available - cumulative` formula for the "remaining" share implicitly assumed available
      // >= that cumulative figure always; once it wasn't, the remaining share clamped to 0 but the
      // FULL cumulative value still got divided across only the reduced `available`, overvaluing
      // what's actually left. Since this app has no FIFO/batch cost tracking (Product.baseCost is
      // already a single "current figure", not a weighted average per batch — see this function's
      // own header comment), the correct blend caps EACH bucket at min(available so far, that
      // bucket's own cumulative quantity), declarer first (matches the pre-existing, already-
      // audited priority), then purchase, then whatever remains falls back to the catalog cost.
      // This exact same capping (declarerQtyRemaining/purchaseQtyRemaining/otherQty) is reused
      // unchanged for the CDF/USD computation below (2026-09-18 fix) — the physical quantity
      // split can never depend on which currency it's being valued in, only the per-unit cost does.
      const declarerQty = declarerInfo?.quantity ?? 0;
      const declarerQtyRemaining = Math.min(available, declarerQty);
      const purchaseQty = purchaseInfo?.quantity ?? 0;
      const purchaseQtyRemaining = Math.min(Math.max(0, available - declarerQtyRemaining), purchaseQty);
      const otherQty = Math.max(0, available - declarerQtyRemaining - purchaseQtyRemaining);
      const avgDeclarerUnitCost = declarerQty > 0 ? declarerValue / declarerQty : 0;
      const avgPurchaseUnitCostNative = purchaseQty > 0 ? (p.currency === "CDF" ? (purchaseInfo?.costValueCdf ?? 0) : (purchaseInfo?.costValueUsd ?? 0)) / purchaseQty : 0;
      const stockValue = otherQty * p.baseCost + declarerQtyRemaining * avgDeclarerUnitCost + purchaseQtyRemaining * avgPurchaseUnitCostNative;
      const unitCost = available > 0 ? stockValue / available : p.baseCost;

      // 2026-09-18 "Stock valuation — historical FX, no Combined row" fix — the CDF/USD dual
      // computation, reusing the exact same quantity split above. Purchase-sourced portion uses
      // EACH PURCHASE'S OWN historical rate (getPurchaseCostByProductBothCurrencies) — never
      // today's. Declarer-sourced and baseCost-fallback portions use the current company rate for
      // whichever side isn't already native — the same already-established convention this
      // function uses elsewhere, not a new rule.
      const avgDeclarerUnitCostCdf = declarerQty > 0 ? declarerValueCdf / declarerQty : 0;
      const avgDeclarerUnitCostUsd = declarerQty > 0 ? declarerValueUsd / declarerQty : 0;
      const avgPurchaseUnitCostCdf = purchaseQty > 0 ? (purchaseInfo?.costValueCdf ?? 0) / purchaseQty : 0;
      const avgPurchaseUnitCostUsd = purchaseQty > 0 ? (purchaseInfo?.costValueUsd ?? 0) / purchaseQty : 0;
      const otherValueNative = otherQty * p.baseCost;
      const otherValueCdf = p.currency === "CDF" ? otherValueNative : (convertOneWay(otherValueNative, "USD", rate) ?? 0);
      const otherValueUsd = p.currency === "USD" ? otherValueNative : (convertOneWay(otherValueNative, "CDF", rate) ?? 0);
      const stockValueCdf = otherValueCdf + declarerQtyRemaining * avgDeclarerUnitCostCdf + purchaseQtyRemaining * avgPurchaseUnitCostCdf;
      const stockValueUsd = otherValueUsd + declarerQtyRemaining * avgDeclarerUnitCostUsd + purchaseQtyRemaining * avgPurchaseUnitCostUsd;
      return { productId: p.id, productName: p.name, unit: p.unit, available, unitCost, costCurrency: p.currency, stockValue, stockValueCdf, stockValueUsd };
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
//
// `client`/`excludeSettlementId` (2026-09-13, Branch Goods Settlement stock validation) — mirrors
// getDeclarerStockMap's own two params exactly: `client` lets checkBranchGoodsSettlementStock run
// this inside the SAME advisory-locked transaction it's about to write with (required for the
// check-then-act to be concurrency-safe — see that function's own comment), and
// `excludeSettlementId` leaves one specific settlement's own lines out of the settlementsOut
// bucket below. In practice the latter is a no-op for every real caller today — a settlement can
// only be edited/re-approved while NOT approved (see updateBranchGoodsSettlement's own status
// check), and a not-yet-approved settlement was never counted in the first place — kept for the
// same forward-safety reason getDeclarerStockMap's own comment gives.
export async function getBranchStockRowsForBranches(branchIds: string[], client: PrismaOrTx = prisma, excludeSettlementId?: string): Promise<Map<string, BranchStockRow[]>> {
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
  const [approvedReceipts, directReceipts, adjustments, dispatchesIn, settlementsOut, products, prices] = await Promise.all([
    client.stockReceipt.groupBy({
      by: ["branchId", "productId"],
      where: { branchId: { in: branchIds }, goodsReceiptId: { not: null }, goodsReceipt: { status: "approved" } },
      _sum: { quantity: true },
    }),
    client.stockReceipt.groupBy({
      by: ["branchId", "productId"],
      where: { branchId: { in: branchIds }, goodsReceiptId: null },
      _sum: { quantity: true },
    }),
    client.stockMovement.groupBy({ by: ["branchId", "productId"], where: { branchId: { in: branchIds }, type: "adjustment" }, _sum: { quantity: true } }),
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
    client.branchGoodsDispatchLine.findMany({
      where: { productId: { not: null }, dispatch: { branchId: { in: branchIds }, status: "approved", warehouseId: { not: null } } },
      select: { productId: true, quantity: true, dispatch: { select: { branchId: true } } },
    }),
    // Branch Goods Settlement's own stock-out effect (2026-09-13) — a RETURN of goods back to
    // Central Stock, the exact mirror-image of dispatchesIn above. `type: "settlement"` rows are
    // created at settlement-creation time (always negative — see branchSettlementStockMovementData
    // in app/actions.ts) but only counted once the parent settlement's own status is "approved",
    // same approved-only gate every other bucket here already establishes. A groupBy (unlike
    // dispatchesIn) since StockMovement DOES carry its own branchId directly, same shape as the
    // "adjustments" bucket above.
    client.stockMovement.groupBy({
      by: ["branchId", "productId"],
      where: { branchId: { in: branchIds }, type: "settlement", settlementId: { not: null }, settlement: { status: "approved", ...(excludeSettlementId ? { id: { not: excludeSettlementId } } : {}) } },
      _sum: { quantity: true },
    }),
    client.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, baseCost: true, currency: true } }),
    client.branchPrice.findMany({ where: { branchId: { in: branchIds } } }),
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
  for (const r of settlementsOut) add(r.branchId, r.productId, r._sum.quantity);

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

export type BranchStockOption = { productId: string; productName: string; unit: string; available: number; unitCost: number; currency: string };

// The Branch Goods Settlement form's own "Available Branch Stock" picker (2026-09-13) — every
// product this branch currently holds any positive stock of, at Product.baseCost (the ONLY unit
// cost Branch Stock has — unlike Declarer Stock, which tracks a real per-purchase weighted-average
// landed cost, this app has no per-branch acquisition-cost ledger; see
// BranchGoodsSettlementLine.unitCost's own schema comment for why this needs no special blending
// once it reaches Central Stock). getBranchStockRowsForBranches already returns every product
// (even at 0), so unlike getDeclarerStockOptions there's no "missing from the list entirely" edge
// case to handle for an edited settlement's own referenced products — they're always present with
// their true current figure.
export async function getBranchStockOptions(branchId: string): Promise<BranchStockOption[]> {
  const rows = await getBranchStockRows(branchId);
  return rows.filter((r) => r.quantity > 0).map((r) => ({ productId: r.productId, productName: r.productName, unit: r.unit, available: r.quantity, unitCost: r.unitCost, currency: r.costCurrency }));
}

// The ONE gate a Branch Goods Settlement's requested lines must pass before they're allowed to
// become real (create, edit, or approve — see this function's three callers in app/actions.ts) —
// exact mirror of checkDeclarerDispatchStock (lib/declarers.ts), reusing
// getBranchStockRowsForBranches, the same figure the Branch Stock UI/Central Stock/Inventory
// reports already read, never a second availability formula. Every line for the SAME product is
// summed before comparing against one shared available figure. Callers MUST pass the same `client`
// they're about to write with (a `tx` from withAdvisoryLock's BRANCH_STOCK lock) — this
// check-then-act is only safe from a concurrent double-approval race because the advisory lock
// serializes it; called outside a lock it would be exactly the "two settlements both read 25
// available" race this fix exists to close (see approveBranchGoodsSettlement's own comment).
export async function checkBranchGoodsSettlementStock(
  branchId: string,
  lines: { productId: string; quantity: number }[],
  opts: { excludeSettlementId?: string; client?: PrismaOrTx } = {},
): Promise<{ ok: true } | { ok: false; error: string }> {
  const requestedByProduct = new Map<string, number>();
  for (const l of lines) {
    if (!l.productId || l.quantity <= 0) continue;
    requestedByProduct.set(l.productId, (requestedByProduct.get(l.productId) ?? 0) + l.quantity);
  }
  if (requestedByProduct.size === 0) return { ok: true };

  const client = opts.client ?? prisma;
  const rows = (await getBranchStockRowsForBranches([branchId], client, opts.excludeSettlementId)).get(branchId) ?? [];
  const rowByProduct = new Map(rows.map((r) => [r.productId, r]));

  for (const [productId, requested] of requestedByProduct) {
    const row = rowByProduct.get(productId);
    const available = row?.quantity ?? 0;
    if (requested > available) {
      return { ok: false, error: `Insufficient Branch Stock${row ? ` for ${row.productName}` : ""}. Available: ${fmt(available)} ${row?.unit ?? "units"}.` };
    }
  }
  return { ok: true };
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
      include: { branch: { select: { name: true, type: true } }, goodsReceipt: { select: { createdBy: { select: { name: true } } } }, report: { select: { createdBy: { select: { name: true } } } } },
    }),
    prisma.stockMovement.findMany({
      where: { productId }, take: SOURCE_CAP, orderBy: { date: "desc" },
      include: { branch: { select: { name: true, type: true } }, goodsReceipt: { select: { createdBy: { select: { name: true } } } }, dispatch: { select: { createdBy: { select: { name: true } } } } },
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
      branchName: warehouseDisplayName(r.branch.name, r.branch.type), quantity: r.quantity, value: null, currency: null, exchangeRate: null,
      reference: r.supplier || "—", notes: r.note,
      recordedByName: r.goodsReceipt?.createdBy?.name ?? r.report?.createdBy?.name ?? null,
    });
  }
  for (const m of movements) {
    rows.push({
      id: m.id, date: m.date, label: m.type === "adjustment" ? "Stock Adjustment" : m.type === "receipt" ? "Goods Received (movement)" : m.type === "dispatch" ? "Goods Dispatched" : m.type,
      branchName: warehouseDisplayName(m.branch.name, m.branch.type), quantity: m.quantity, value: m.value, currency: m.currency, exchangeRate: m.exchangeRate,
      // fromName/toName are free-text snapshots taken at transaction-creation time (see
      // branchDispatchStockMovementData/branchSettlementStockMovementData in app/actions.ts) — no
      // live `type` survives to this point, so this is the one place that falls back to matching
      // the known internal literal name (see warehouseDisplayName's own comment).
      reference: [warehouseDisplayName(m.fromName), warehouseDisplayName(m.toName)].filter(Boolean).join(" → ") || "—", notes: m.note,
      recordedByName: m.goodsReceipt?.createdBy?.name ?? m.dispatch?.createdBy?.name ?? null,
    });
  }
  rows.sort((a, b) => b.date.getTime() - a.date.getTime());

  const page = rows.slice(offset, offset + pageSize);
  return { items: page, hasMore: offset + pageSize < rows.length };
}

// `shared` (optional) — the exact same formula/output shape either way, never a second stock
// calculation. It only lets a caller that's about to call this once PER PRODUCT (getProductStockLevels
// below) hoist the parts that don't vary by product — getWarehouseBranches/getWarehouseStockMaps
// (the full-catalog aggregate across every warehouse) and the plain branch id/name list — out of
// the per-product loop, instead of each of N calls redundantly re-running that same catalog-wide
// computation from scratch. A single-product caller (the Product Detail modal, via
// getProductStockStatsAction) omits it and gets byte-for-byte the same behavior as before.
export async function getProductStockStats(productId: string, shared?: { warehouses: { id: string; name: string }[]; warehouseMaps: Map<string, Map<string, number>>; branches: { id: string; name: string }[] }): Promise<ProductStockStats> {
  const warehouses = shared?.warehouses ?? await getWarehouseBranches();
  const warehouseMaps = shared?.warehouseMaps ?? await getWarehouseStockMaps(warehouses.map((w) => w.id));
  // `warehouses` here is always getWarehouseBranches()' result — every row is a
  // Branch.type==="warehouse" record by construction (that's its own WHERE clause), so the
  // display name is unconditionally "Central Stock" — no type re-check needed.
  const warehouseBreakdown = warehouses.map((w) => ({ branchId: w.id, branchName: warehouseDisplayName(w.name, "warehouse"), available: warehouseMaps.get(w.id)?.get(productId) ?? 0 }));

  const [product, approvedBranchReceipts, directBranchReceipts, adjustments, dispatchesIn, settlementsOut, movementCount, branches] = await Promise.all([
    prisma.product.findUnique({ where: { id: productId }, select: { openingQuantity: true, minimumStock: true } }),
    // Same approved-only rule as getBranchStockRowsForBranches/getWarehouseStockMaps — a
    // GoodsReceipt-linked StockReceipt only counts once its parent GoodsReceipt is approved.
    prisma.stockReceipt.groupBy({ by: ["branchId"], where: { productId, goodsReceiptId: { not: null }, goodsReceipt: { status: "approved" } }, _sum: { quantity: true } }),
    prisma.stockReceipt.groupBy({ by: ["branchId"], where: { productId, goodsReceiptId: null }, _sum: { quantity: true } }),
    // Same bucket getBranchStockRowsForBranches includes (2026-09-14 fix) — a Stock Adjustment at
    // a branch used to move that branch's own Inventory page total but silently never appeared
    // here, so this same product/branch could show two different "current stock" figures
    // depending which screen you looked at.
    prisma.stockMovement.groupBy({ by: ["branchId"], where: { productId, type: "adjustment" }, _sum: { quantity: true } }),
    // See getBranchStockRowsForBranches' own comment on this exact bucket/gate.
    prisma.branchGoodsDispatchLine.findMany({
      where: { productId, dispatch: { status: "approved", warehouseId: { not: null } } },
      select: { quantity: true, dispatch: { select: { branchId: true } } },
    }),
    // Branch Goods Settlement's own stock-out effect (2026-09-13) — see
    // getBranchStockRowsForBranches' own comment on this exact bucket/gate; included here for the
    // same reason the adjustments bucket above was (keep this figure and the Inventory page's
    // Branch Stock table in permanent agreement, never a second stock formula).
    prisma.stockMovement.groupBy({ by: ["branchId"], where: { productId, type: "settlement", settlementId: { not: null }, settlement: { status: "approved" } }, _sum: { quantity: true } }),
    prisma.stockMovement.count({ where: { productId } }),
    shared?.branches ?? prisma.branch.findMany({ select: { id: true, name: true } }),
  ]);
  const openingQuantity = product?.openingQuantity ?? 0;
  // Opening Quantity is a product-level addition, never per-warehouse — see this type's own
  // comment on openingQuantity above.
  const totalWarehouseQty = warehouseBreakdown.reduce((a, w) => a + w.available, 0) + openingQuantity;

  // `branches` here is every Branch (warehouse-type included) with no `type` selected — reusing
  // the warehouse id set already fetched above (rather than adding `type` to this query) to decide
  // display name, same stable-identifier approach as everywhere else in this file.
  const warehouseIds = new Set(warehouses.map((w) => w.id));
  const branchNameById = new Map(branches.map((b) => [b.id, warehouseDisplayName(b.name, warehouseIds.has(b.id) ? "warehouse" : "branch")]));
  const branchStockQty = new Map<string, number>();
  for (const r of approvedBranchReceipts) branchStockQty.set(r.branchId, (branchStockQty.get(r.branchId) ?? 0) + (r._sum.quantity ?? 0));
  for (const r of directBranchReceipts) branchStockQty.set(r.branchId, (branchStockQty.get(r.branchId) ?? 0) + (r._sum.quantity ?? 0));
  for (const a of adjustments) branchStockQty.set(a.branchId, (branchStockQty.get(a.branchId) ?? 0) + (a._sum.quantity ?? 0));
  for (const r of dispatchesIn) branchStockQty.set(r.dispatch.branchId, (branchStockQty.get(r.dispatch.branchId) ?? 0) + r.quantity);
  for (const r of settlementsOut) branchStockQty.set(r.branchId, (branchStockQty.get(r.branchId) ?? 0) + (r._sum.quantity ?? 0));
  const currentBranchStock = [...branchStockQty.entries()].map(([branchId, stockQty]) => ({ branchId, branchName: branchNameById.get(branchId) ?? "—", stockQty }));

  return { warehouseBreakdown, totalWarehouseQty, minimumStock: product?.minimumStock ?? 0, openingQuantity, currentBranchStock, totalMovements: movementCount };
}

// Every product's live Central Stock vs. its own minimumStock — powers the Products page's Low
// Stock card/list (2026-09-07). Central Stock here is deliberately getProductStockStats'
// totalWarehouseQty (Central Stock + Opening Quantity, exactly what the Product Detail modal
// already shows) for BOTH figures, per-product, reusing the exact same canonical function the
// Product Detail modal already calls, so this list can never disagree with what that modal shows
// for the same product. Never a second stock formula — see getWarehouseStockMaps' own header
// comment for the one engine both ultimately read.
//
// The warehouses/warehouseMaps/branches fetches are identical for every product in this call (none
// of the three vary by productId), so they're computed ONCE here and passed into every
// getProductStockStats call via its `shared` param — avoiding the full-catalog
// getWarehouseStockMaps aggregate (itself several queries) being redundantly re-run once per
// product on every Dashboard/Products-page load. getProductStockStats' own per-product-scoped
// queries still run once per product as before — only the catalog-wide sub-computation is shared.
export type ProductStockLevel = {
  productId: string; productName: string; unit: string;
  centralStock: number; minimumStock: number; difference: number; status: StockStatus;
};
export async function getProductStockLevels(): Promise<ProductStockLevel[]> {
  const [products, warehouses, branches] = await Promise.all([
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true } }),
    getWarehouseBranches(),
    prisma.branch.findMany({ select: { id: true, name: true } }),
  ]);
  const warehouseMaps = await getWarehouseStockMaps(warehouses.map((w) => w.id));
  const shared = { warehouses, warehouseMaps, branches };
  return Promise.all(products.map(async (p) => {
    const stats = await getProductStockStats(p.id, shared);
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

// ---- Branch Goods Dispatch — branch-manager receipt confirmation (2026-09-19 "Daily Report
// Stock Receipt + Branch Payment Flow") ----
// Deliberately NOT built on Distribution/DistributionLine above, despite that model's
// quantitySent/quantityConfirmed shape looking like a natural fit — that whole feature was
// removed (see this file's own header comment) and has no live create/confirm path or UI
// anywhere; BranchGoodsDispatch is the actual, actively-used "Branch Goods Dispatch" feature
// (app/(app)/branches/accounts/dispatch) this ticket is about. `receivedAt`/`receivedById` on
// BranchGoodsDispatch mirror DistributionLine.confirmedAt/confirmedById's naming on purpose
// (continuity with the one place this concept was already modeled), but are a NEW, separate
// concept from BranchGoodsDispatch.status — that field is the ADMIN's own financial approval
// lifecycle (draft/submitted/approved/rejected/cancelled), never the branch's physical receipt
// acknowledgement.

export type StockReceiptDispatchLine = { id: string; productName: string; quantity: number; unitPrice: number; lineTotal: number };
export type StockReceiptDispatchRow = {
  id: string; seq: number; date: string; warehouseName: string | null; currency: string; totalValue: number;
  notes: string; lines: StockReceiptDispatchLine[];
  receivedAt: string | null; receivedByName: string | null;
};

// Daily Report Step 2 ("Stock Receipts") — the ADMIN-dispatched products actually awaiting this
// branch's confirmation. Only "approved" dispatches are shown (see approveBranchGoodsDispatch's
// own comment in app/actions.ts — only an approved dispatch is a real financial commitment; a
// draft/submitted one could still be edited or rejected by an admin, so surfacing it here as
// "incoming stock" would be premature). Bounded, not "every dispatch this branch has ever
// received": every NOT-YET-confirmed approved dispatch up to and including the report's own date
// (so nothing dispatched earlier is ever silently lost), PLUS any dispatch — confirmed or not —
// dated exactly on the report's own date (so an already-confirmed same-day dispatch still shows
// its ✓ Received state for context), rather than every historical dispatch this branch has ever
// confirmed piling up on every future report forever. No permission check here — the caller
// (app/actions.ts's getPendingDispatchesForBranchDate) already applies requirePermission +
// checkBranchAccess before calling this; kept as a plain function so it's directly testable and
// reusable outside a "use server" request context.
export async function getStockReceiptDispatchesForBranchDate(branchId: string, date: string): Promise<StockReceiptDispatchRow[]> {
  const day = parseBusinessDate(date);
  const rows = await prisma.branchGoodsDispatch.findMany({
    where: {
      branchId, status: "approved",
      OR: [{ receivedAt: null, date: { lte: endOfBusinessDate(date) } }, { date: day }],
    },
    orderBy: { date: "asc" },
    include: { lines: true, warehouse: { select: { name: true, type: true } }, receivedBy: { select: { name: true } } },
  });
  return rows.map((r) => ({
    id: r.id, seq: r.seq, date: fmtDateInput(r.date), warehouseName: r.warehouse ? warehouseDisplayName(r.warehouse.name, r.warehouse.type) : null,
    currency: r.currency, totalValue: r.totalValue, notes: r.notes,
    lines: r.lines.map((l) => ({ id: l.id, productName: l.productName, quantity: l.quantity, unitPrice: l.unitPrice, lineTotal: l.lineTotal })),
    receivedAt: r.receivedAt ? fmtDateInput(r.receivedAt) : null,
    receivedByName: r.receivedBy?.name ?? null,
  }));
}

export type ConfirmedDispatchInfo = { id: string; seq: number; branchId: string; branchName: string };

// The Branch Manager's own receipt acknowledgement — DELIBERATELY separate from
// approveBranchGoodsDispatch/rejectBranchGoodsDispatch (app/actions.ts), which gate the ADMIN's
// financial approval lifecycle and are untouched by this. Only ever flips receivedAt/receivedById
// on an already-"approved" dispatch that hasn't been confirmed yet — silently ignores any id that
// isn't (already confirmed, not yet approved, or nonexistent) rather than erroring, since the
// caller may pass a batch where some were already confirmed by someone else a moment earlier.
// Never creates a StockReceipt or StockMovement: this is a pure acknowledgement flag, zero
// inventory effect, since BranchGoodsDispatch's own stock effect is warehouse-side only and
// already fully handled by approveBranchGoodsDispatch. No permission check here — the caller
// (app/actions.ts's confirmBranchGoodsDispatchReceipt) already applies requirePermission +
// checkBranchAccess (per dispatch's own branchId) before calling this.
export async function confirmDispatchesReceived(ids: string[], userId: string): Promise<ConfirmedDispatchInfo[]> {
  if (ids.length === 0) return [];
  const dispatches = await prisma.branchGoodsDispatch.findMany({ where: { id: { in: ids } }, include: { branch: true } });
  const toConfirm = dispatches.filter((d) => d.status === "approved" && !d.receivedAt);
  if (toConfirm.length === 0) return [];
  await prisma.branchGoodsDispatch.updateMany({ where: { id: { in: toConfirm.map((d) => d.id) } }, data: { receivedAt: new Date(), receivedById: userId } });
  return toConfirm.map((d) => ({ id: d.id, seq: d.seq, branchId: d.branchId, branchName: d.branch.name }));
}
