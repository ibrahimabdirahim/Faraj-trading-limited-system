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
import { getConfiguredTimezone, businessDateOfInstant } from "./timezone";
import { cache } from "react";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { fmt, fmtDateInput, unitMoney, parseBusinessDate, endOfBusinessDate, warehouseDisplayName, branchGoodsSettlementNumber, goodsSettlementNumber } from "./format";
import { computeStockStatus, type StockStatus } from "./stockStatus";
import { convertOneWay } from "./currencySettlementMath";
import { declarerStockNegativeMessages, type DeclarerStockShortfall } from "./stockGuardMessages";
import { getCurrentExchangeRate } from "./currencySettlement";
import { convertForReporting, type RateBasis } from "./reportingConversion";
import { computeMovingAverageCosts, type StockCostEvent, type StockUnitCost, type MovingAverageCost, computeMovingAverageGaps, type RateGap } from "./stockCosting";
import { branchStockValuation } from "./branchStockValuation";
import { calculateCentralStockPrice } from "./centralStockPrice";
import { transportInCurrency } from "./lineTransport";
import { declarerSourceRates } from "./centralSourceRate";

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

  const [approvedReceipts, directReceipts, committed, adjustments, dispatches, centralBranch, purchaseStockIn, declarerDispatchIn, branchSettlementIn, supplierSettlementOut, customerSaleOut] = await Promise.all([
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
    // The Central Stock -> Supplier leg (2026-09-27, Supplier Goods Settlement — the supplier takes
    // goods instead of cash). Same approved-only gate as every bucket above, read live from the
    // settlement's own line items: nothing is written at approval, so approving twice (or
    // unapproving) can never deduct twice or leave a stale deduction — the settlement's status IS
    // the switch. Only `goodsAccounted` settlements count: a settlement saved before that column
    // existed was a purely financial record and never touched stock, and still doesn't.
    client.supplierGoodsSettlementLine.groupBy({
      by: ["productId"],
      where: { productId: { not: null }, settlement: { status: "approved", goodsAccounted: true } },
      _sum: { quantity: true },
    }),
    // The Central Stock -> Customer leg (2026-10-07, Customer Sale — goods sold leave Central
    // Stock). A sale has no draft/approval state: it is live the instant it is created and voided
    // by voidedAt, so `voidedAt: null` IS the switch — read live from the sale's own catalogue
    // lines, never a second movement row, so nothing can deduct twice or go stale. Only
    // `stockAccounted` sales count: a sale saved before that column existed was a purely financial
    // record and never touched stock, and still doesn't (no backfill). Mirrors supplierSettlementOut.
    client.customerSaleLine.groupBy({
      by: ["productId"],
      where: { productId: { not: null }, sale: { voidedAt: null, stockAccounted: true } },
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
    for (const r of supplierSettlementOut) add(centralBranch.id, r.productId, r._sum.quantity ? -r._sum.quantity : 0);
    for (const r of customerSaleOut) add(centralBranch.id, r.productId, r._sum.quantity ? -r._sum.quantity : 0);
  }
  return maps;
}

// THE canonical per-product Central Stock QUANTITY (2026-09-22): the live getWarehouseStockMaps
// figure for the ONE Central Branch PLUS Product.openingQuantity (a product-level starting figure
// that has never been attributed to any location — see its schema comment). Every user-facing
// Central Stock number is this sum: the Inventory page's Central Stock table
// (getWarehouseStockRowsForWarehouses), the Product Detail modal / Products low-stock list
// (getProductStockStats.totalWarehouseQty) and the Dashboard KPI (getWarehouseStockTotal). Pure
// quantity — no cost, price, currency or valuation of any kind enters here. Any guard that asks
// "how much is actually available in Central Stock right now?" must read THIS, never the raw map
// alone: the raw map is missing openingQuantity, which is exactly how checkPurchaseStockReduction
// below used to block deleting a 1-unit purchase from a product whose screen showed 1 unit.
export function centralStockQuantity(centralStockMap: Map<string, number>, product: { id: string; openingQuantity: number }): number {
  return (centralStockMap.get(product.id) ?? 0) + product.openingQuantity;
}

// CENTRAL STOCK AVAILABILITY GATE (owner decision, 2026-10-07) for the workflows that take goods
// OUT of Central Stock — Branch Goods Dispatch (Central → branch), Supplier Goods Settlement
// (Central → supplier) and, since later the same day, Customer Sale (Central → customer; a sale
// is live on creation, so create/edit are its decisive checks — see CustomerSale.stockAccounted).
// A transaction may be created, edited or approved only when, for
// every product it lists, 0 < requested ≤ what Central Stock holds right now, so Central Stock can
// never be driven negative by either. Reads the ONE canonical figure every Central Stock screen
// shows (getWarehouseStockMaps for the Central Branch + Product.openingQuantity =
// centralStockQuantity) — never a stored or second quantity. Lines for the same product are
// summed before the comparison. A line with no catalogue product (free text) has no Central Stock
// at all and is refused the same way. Nothing is clamped and no sign is hidden: an exceeding
// request is refused with the exact figures.
// Concurrency: a check-then-act is only safe inside the SAME advisory-locked transaction the
// caller writes with — callers pass `client: tx` from LOCK.WAREHOUSE_STOCK on the Central Branch
// id (see withAdvisoryLock/withAdvisoryLocks in lib/txRetry.ts). Stock is consumed only when the
// record is APPROVED (getWarehouseStockMaps counts approved dispatches / approved+goodsAccounted
// settlements only), so the approval is the decisive, serialized check; create/edit run the same
// check so a request that cannot possibly be approved is refused before anything is written.
export const CENTRAL_STOCK_UNAVAILABLE = "Insufficient central stock. This product is not currently available in central stock.";
export type CentralStockCheck = { ok: true; available: Map<string, number> } | { ok: false; error: string };
export async function checkCentralStockAvailability(
  lines: { productId?: string | null; productName?: string | null; quantity: number }[],
  // `release`: the lines this SAME record already holds against the live figure (an edit of a
  // record whose units are already deducted — a stock-accounted Customer Sale). They are given
  // back before the comparison because the edit replaces them; nothing else is ever added back.
  opts: { client?: PrismaOrTx; release?: { productId?: string | null; quantity: number }[] } = {},
): Promise<CentralStockCheck> {
  const client = opts.client ?? prisma;
  const releaseByProduct = new Map<string, number>();
  for (const l of opts.release ?? []) if (l.productId && l.quantity > 0) releaseByProduct.set(l.productId, (releaseByProduct.get(l.productId) ?? 0) + l.quantity);
  const requestedByProduct = new Map<string, number>();
  for (const l of lines) {
    const name = (l.productName ?? "").trim();
    if (!l.productId) return { ok: false, error: `${CENTRAL_STOCK_UNAVAILABLE}${name ? ` (${name})` : ""}` };
    if (!Number.isFinite(l.quantity) || l.quantity <= 0) return { ok: false, error: `Quantity must be greater than zero${name ? ` for ${name}` : ""}.` };
    requestedByProduct.set(l.productId, (requestedByProduct.get(l.productId) ?? 0) + l.quantity);
  }
  if (requestedByProduct.size === 0) return { ok: true, available: new Map() };
  const central = await getCentralBranch(client);
  if (!central) return { ok: false, error: "No Central Stock location is configured yet — ask an administrator to set one up." };
  const [maps, products] = await Promise.all([
    getWarehouseStockMaps([central.id], client),
    client.product.findMany({ where: { id: { in: [...requestedByProduct.keys()] } }, select: { id: true, name: true, unit: true, openingQuantity: true } }),
  ]);
  const map = maps.get(central.id) ?? new Map<string, number>();
  const available = new Map<string, number>();
  const qty = (n: number) => fmt(n, Number.isInteger(n) ? 0 : 2);
  for (const [productId, requested] of requestedByProduct) {
    const product = products.find((p) => p.id === productId);
    if (!product) return { ok: false, error: `${CENTRAL_STOCK_UNAVAILABLE} (product not found)` };
    const onHand = centralStockQuantity(map, product) + (releaseByProduct.get(productId) ?? 0);
    available.set(productId, onHand);
    // Exactly zero (or less) on hand = not available at all; otherwise the request must fit.
    // The 1e-9 is IEEE float residue tolerance on decimal quantities only, never a business rounding.
    if (onHand <= 1e-9) return { ok: false, error: `${CENTRAL_STOCK_UNAVAILABLE} (${product.name})` };
    if (requested - onHand > 1e-9) return { ok: false, error: `Insufficient central stock. Available: ${qty(onHand)}${product.unit ? ` ${product.unit}` : ""}. Requested: ${qty(requested)}${product.unit ? ` ${product.unit}` : ""}. (${product.name})` };
  }
  return { ok: true, available };
}

// What the dispatch / settlement forms show next to each chosen product ("Available: 25") —
// the SAME canonical figure the gate above enforces, for every product at once. Display only:
// the server-side gate is the rule, this is the courtesy.
export async function getCentralStockAvailability(): Promise<Record<string, number>> {
  const central = await getCentralBranch();
  if (!central) return {};
  const [maps, products] = await Promise.all([
    getWarehouseStockMaps([central.id]),
    prisma.product.findMany({ select: { id: true, openingQuantity: true } }),
  ]);
  const map = maps.get(central.id) ?? new Map<string, number>();
  const out: Record<string, number> = {};
  for (const p of products) out[p.id] = centralStockQuantity(map, p);
  return out;
}

// Checks whether editing or voiding a SupplierPurchase would drive any affected product's
// Central Stock OR Declarer Stock negative (2026-09-11: extended to cover both — a purchase now
// contributes to exactly one of the two, never both at once, see getWarehouseStockMaps' own
// comment). This only guards a PURCHASE edit/void from being the direct cause of stock going
// negative; Goods Dispatch and Supplier Goods Settlement have their own gate since 2026-10-07
// (checkCentralStockAvailability above) and Declarer Dispatch its own (checkDeclarerDispatchStock).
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
      const [stockMaps, products] = await Promise.all([
        getWarehouseStockMaps([centralBranch.id], client),
        client.product.findMany({ where: { id: { in: centralReducing.map(([productId]) => productId) } }, select: { id: true, name: true, unit: true, openingQuantity: true } }),
      ]);
      const current = stockMaps.get(centralBranch.id) ?? new Map<string, number>();
      // Voiding ("Delete purchase" in the UI) hands over no new lines at all; an edit hands over
      // the replacement lines. Only the wording differs — the rule is identical.
      const removing = newLines.length === 0;
      for (const [productId, delta] of centralReducing) {
        const product = products.find((p) => p.id === productId) ?? { id: productId, name: "a product", unit: "", openingQuantity: 0 };
        // The SAME figure the Central Stock screen shows for this product (see centralStockQuantity)
        // minus what this change removes. Allowed at exactly zero; blocked only when genuinely
        // negative. The tolerance is only for IEEE float residue on decimal quantities (e.g. 0.3 −
        // 0.1 − 0.2), never a business rounding — a real −1 is still −1.
        const onHand = centralStockQuantity(current, product);
        const after = onHand + delta;
        if (after < -1e-9) {
          const qty = (n: number) => fmt(n, Number.isInteger(n) ? 0 : 2);
          const unit = product.unit ? ` ${product.unit}` : "";
          return `Cannot ${removing ? "delete" : "save"} this purchase — ${product.name} would have ${qty(after)}${unit} in Central Stock (available: ${qty(onHand)}, this change would remove ${qty(-delta)}). Some of this purchase's stock has likely already been dispatched to branches.`;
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
  return checkDeclarerStockReduction(client, declarerDeltas);
}

// THE Declarer Stock negative guard (2026-10-19 — shared by every path that can reduce a declarer's
// stock: Supplier Purchase void/edit through checkPurchaseStockReduction above, and Opening Goods
// reduction/removal through saveDeclarerOpeningStock). `declarerDeltas`: declarerId → productId →
// signed quantity change. Reads the authoritative on-hand figure (getDeclarerStockMap — the same
// source every Declarer Stock screen and dispatch check uses) inside the CALLER's transaction, which
// must hold LOCK.DECLARER_STOCK for each declarer so a concurrent dispatch/void/edit cannot pass on
// stale quantities. Returns EVERY product that would go negative, in the one standardized wording
// (lib/stockGuardMessages.ts), or null. Allowed at exactly zero; the 1e-9 tolerance only absorbs IEEE
// residue on decimal quantities, never a business rounding.
export async function checkDeclarerStockReduction(client: PrismaOrTx, declarerDeltas: Map<string, Map<string, number>>): Promise<string | null> {
  const reducing = [...declarerDeltas.entries()].filter(([, perProduct]) => [...perProduct.values()].some((d) => d < 0));
  if (reducing.length === 0) return null;
  const { getDeclarerStockMap } = await import("./declarers");
  const stockMaps = await getDeclarerStockMap(reducing.map(([declarerId]) => declarerId), client);
  const productIds = new Set<string>();
  for (const [, perProduct] of reducing) for (const [productId, delta] of perProduct) if (delta < 0) productIds.add(productId);
  const products = new Map((await client.product.findMany({ where: { id: { in: [...productIds] } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
  const shortfalls: DeclarerStockShortfall[] = [];
  for (const [declarerId, perProduct] of reducing) {
    const current = stockMaps.get(declarerId) ?? new Map<string, number>();
    for (const [productId, delta] of perProduct) {
      if (delta >= 0) continue;
      const onHand = current.get(productId) ?? 0;
      if (onHand + delta < -1e-9) shortfalls.push({ productName: products.get(productId) ?? "a product", available: onHand, removing: -delta });
    }
  }
  return declarerStockNegativeMessages(shortfalls);
}

// unitCost is the product's Central Stock price in its own catalog currency (costCurrency): the
// moving weighted average of everything received, per lib/stockCosting.ts — or Product.baseCost
// when the product has no stock history at all (and always, for a non-central warehouse).
// stockValue = available × unitCost. stockValueCdf/stockValueUsd are the same quantity valued in
// each currency: purchase costs convert at THAT purchase's own stored rate, costs with no rate of
// their own (declarer dispatch lines, baseCost) at the current company rate, and an unconvertible
// portion contributes 0 — never fabricated (see getCentralStockCostEvents). Deliberately no
// selling-price field — this is the Warehouse Manager's view (see getBranchStockRows for that).
export type WarehouseStockRow = {
  productId: string; productName: string; unit: string; available: number; unitCost: number; costCurrency: string; stockValue: number;
  // 2026-10-08: true when unitCost is the engine's own moving average (costed history exists, even
  // at 0 on hand); false when the row shows the catalog base-cost fallback for a product that
  // never had a costed inflow. The transaction forms autofill from a costed Central price only.
  costed: boolean;
  stockValueCdf: number; stockValueUsd: number;
  // RATE GAPS (2026-10-29): true when the value in that currency is NOT backed by a recorded historical rate for every inflow still
  // blended into the price (computeMovingAverageGaps) — the figure above is then today's-rate/understated, so a screen that must not use
  // a current rate shows "—" instead. false for a currency whose value needed no conversion or only recorded rates. Never changes a figure.
  rateGapCdf: boolean; rateGapUsd: boolean;
  // 2026-11-17: an active Finance → Exchange Rate existed when this row was valued — a rate-gap part is then valued at it (Finance-rate fallback, flagged), not dropped to 0. See lib/centralStockDisplay.ts.
  financeRate: boolean;
  // 2026-10-01 — a BREAKDOWN of the same landed figures above, never a second valuation: the part
  // of unitCost/stockValue that is Declarer Dispatch transport (walked through the identical moving
  // average, see getWarehouseStockRowsForWarehouses), and the goods remainder — which already holds
  // the supplier price, declaration fee and PURCHASE transport carried in each dispatch line's
  // snapshot. goodsValue + dispatchTransportValue === stockValue (each currency); goodsUnitCost +
  // dispatchTransportUnitCost === unitCost. 0 transport for every product with no dispatch transport.
  goodsUnitCost: number; goodsValue: number; goodsValueCdf: number; goodsValueUsd: number;
  dispatchTransportUnitCost: number; dispatchTransportValue: number; dispatchTransportValueCdf: number; dispatchTransportValueUsd: number;
};

// A Central Stock cost event plus, for an approved Declarer Dispatch inflow, the portion of its
// per-unit `cost` that is the dispatch's own transport (2026-10-01) — so the one reader can
// decompose the landed average into goods vs dispatch transport by walking the SAME events twice.
export type CentralStockCostEvent = StockCostEvent & { transport?: StockUnitCost };

// Every event that moves Central Stock, with a per-unit cost on the ones that bring stock IN.
// The filters mirror getWarehouseStockMaps' own buckets one-for-one (same approved-only gates,
// same purchase routing rules) so valuation can never see stock that quantity doesn't, or the
// reverse — quantity itself still comes from getWarehouseStockMaps, never from here.
//
// Cost of each inflow:
//  - direct Supplier Purchase line: its own unitCost PLUS this line's own share of the purchase's
//    transport (2026-09-28 "Fix Purchase Transport Cost and Declarer Stock Valuation" — transport
//    is part of landed cost, matching the Record Purchase form's own "Inventory Value" figure and
//    lib/declarerStockCost.ts's identical rule for Declarer Stock; a line with no transport
//    recorded is unaffected). The other currency via THAT purchase's stored historical exchangeRate
//    (never today's; no rate -> contributes 0, never fabricated) — transport is converted into the
//    purchase's own currency the SAME way, via lib/lineTransport.ts's transportInCurrency, before
//    being added.
//  - approved Declarer Dispatch line: its snapshotted landed unitCost/currency (which itself
//    already includes the PURCHASE's transport, via getDeclarerStockRows — see that function's own
//    comment) PLUS this line's own share of the DISPATCH's transport (2026-10-01 "Declarer Dispatch
//    transport not included in cost of goods" — the second, separate transport leg: moving the
//    cleared goods from the declarer into Central Stock; DeclarerDispatchLine.transportCost, a
//    line amount in the dispatch's lineAllocated Transport row's currency, never in the snapshot).
//    Cross-currency at the rate the dispatch CAPTURED AT APPROVAL (DeclarerDispatch.exchangeRate,
//    2026-10-07 "Declarer → Central transport costing" — the company rate at the moment the goods
//    entered Central Stock, so a transport recorded in a different currency than the line, and a
//    landed cost in a different currency than the product's catalog currency, are valued at ONE
//    historical rate forever). A dispatch approved before that column existed has none and keeps
//    the pre-existing rule: the current company rate. Unconvertible (no rate at all) -> 0, never
//    fabricated — which is why approveDeclarerDispatch now refuses to approve a dispatch that
//    would need a rate while none is configured.
//  - Goods Received stock linked to a Supplier Purchase: that purchase's price for the same
//    product (quantity-weighted across its lines, transport included the same way as the direct
//    bucket above). The purchase is the real cost of those exact goods — without this, stock
//    received this way stayed at the catalog price forever.
//  - anything with no cost data at all (opening quantity, unlinked receipts, positive
//    adjustments, Branch Goods Settlement returns): Product.baseCost, as before.
// Exported for the read-only trace (scripts/trace-central-stock-price.ts) and tests — the SAME
// loader the screens use, so a trace can never disagree with what is displayed.
export async function getCentralStockCostEvents(centralBranchId: string, products: { id: string; baseCost: number; currency: string; openingQuantity: number }[], rate: number | null): Promise<CentralStockCostEvent[]> {
  const [receipts, committed, movements, purchaseLines, declarerLines, settlementLines, supplierSettlementLines, customerSaleLines, priceChanges] = await Promise.all([
    prisma.stockReceipt.findMany({
      where: { branchId: centralBranchId, OR: [{ goodsReceiptId: null }, { goodsReceipt: { status: "approved" } }] },
      select: {
        productId: true, quantity: true, date: true,
        goodsReceipt: {
          select: {
            createdAt: true,
            purchases: {
              where: { voidedAt: null },
              select: {
                createdAt: true, currency: true, exchangeRate: true, lines: { select: { productId: true, quantity: true, unitCost: true, transportCost: true } },
                transports: { where: { lineAllocated: true }, select: { currency: true } },
              },
            },
          },
        },
      },
    }),
    prisma.distributionLine.findMany({
      where: { distribution: { warehouseBranchId: centralBranchId, status: { in: ["approved", "completed"] } } },
      select: { productId: true, quantitySent: true, distribution: { select: { date: true, createdAt: true } } },
    }),
    prisma.stockMovement.findMany({
      where: { branchId: centralBranchId, OR: [{ type: "adjustment" }, { type: "dispatch", dispatchId: { not: null }, dispatch: { status: "approved" } }] },
      select: { productId: true, quantity: true, date: true, dispatch: { select: { date: true, createdAt: true } } },
    }),
    prisma.supplierPurchaseLine.findMany({
      where: { productId: { not: null }, purchase: { voidedAt: null, goodsReceiptId: null, declarerId: null } },
      select: {
        productId: true, quantity: true, unitCost: true, transportCost: true,
        purchase: { select: { currency: true, exchangeRate: true, date: true, createdAt: true, transports: { where: { lineAllocated: true }, select: { currency: true } } } },
      },
    }),
    prisma.declarerDispatchLine.findMany({
      where: { dispatch: { status: "approved" } },
      select: {
        productId: true, quantity: true, unitCost: true, currency: true, transportCost: true,
        dispatch: { select: { declarerId: true, date: true, createdAt: true, exchangeRate: true, transports: { where: { lineAllocated: true }, select: { currency: true } } } },
      },
    }),
    prisma.branchGoodsSettlementLine.findMany({
      where: { productId: { not: null }, settlement: { status: "approved" } },
      select: { productId: true, quantity: true, unitCost: true, settlement: { select: { date: true, createdAt: true, currency: true, exchangeRate: true, goodsAccounted: true } } },
    }),
    prisma.supplierGoodsSettlementLine.findMany({
      where: { productId: { not: null }, settlement: { status: "approved", goodsAccounted: true } },
      select: { productId: true, quantity: true, settlement: { select: { date: true, createdAt: true } } },
    }),
    prisma.customerSaleLine.findMany({
      where: { productId: { not: null }, sale: { voidedAt: null, stockAccounted: true } },
      select: { productId: true, quantity: true, sale: { select: { date: true, createdAt: true } } },
    }),
    // Set New Price (2026-10-07): Central Stock's own price changes (declarerId null) — see
    // StockPriceChange's schema comment.
    prisma.stockPriceChange.findMany({
      where: { declarerId: null },
      select: { productId: true, unitCost: true, currency: true, exchangeRate: true, date: true, createdAt: true },
    }),
  ]);

  const productById = new Map(products.map((p) => [p.id, p]));
  // SOURCE RATES (2026-10-30): a dispatch that captured no rate of its own is valued in the other currency at the rates recorded on the
  // purchases / Opening Goods / price restarts its goods came from (lib/centralSourceRate.ts) — never today's rate. One read per source table.
  const dispatchDeclarerIds = [...new Set(declarerLines.map((l) => l.dispatch.declarerId))];
  const [srcLines, srcOpening, srcChanges] = dispatchDeclarerIds.length === 0 ? [[], [], []] : await Promise.all([
    prisma.supplierPurchaseLine.findMany({
      where: { productId: { not: null }, purchase: { voidedAt: null, declarerId: { in: dispatchDeclarerIds } } },
      select: { productId: true, quantity: true, unitCost: true, declarationFee: true, transportCost: true, purchase: { select: { declarerId: true, currency: true, exchangeRate: true, date: true, createdAt: true, transports: { where: { lineAllocated: true }, select: { currency: true } } } } },
    }),
    prisma.declarerOpeningStock.findMany({ where: { declarerId: { in: dispatchDeclarerIds } }, select: { declarerId: true, productId: true, quantity: true, unitCost: true, currency: true, exchangeRate: true } }),
    prisma.stockPriceChange.findMany({ where: { declarerId: { in: dispatchDeclarerIds } }, select: { declarerId: true, productId: true, unitCost: true, currency: true, quantity: true, date: true, createdAt: true, exchangeRate: true } }),
  ]);
  const sourceRates = new Map(dispatchDeclarerIds.map((id) => [id, declarerSourceRates({
    lines: srcLines.filter((l) => l.purchase.declarerId === id), opening: srcOpening.filter((o) => o.declarerId === id), changes: srcChanges.filter((c) => c.declarerId === id),
  })]));
  // A cost known in ONE currency, expressed in all three. `historicalRate === undefined` means the
  // source has no rate of its own, so the current company rate applies.
  const costFrom = (unit: number, cur: string, productCurrency: string, historicalRate?: number | null): StockUnitCost => {
    const r = historicalRate === undefined ? rate : historicalRate;
    const cdf = cur === "CDF" ? unit : (convertOneWay(unit, "USD", r) ?? 0);
    const usd = cur === "USD" ? unit : (convertOneWay(unit, "CDF", r) ?? 0);
    return { native: productCurrency === "CDF" ? cdf : usd, cdf, usd };
  };
  const catalogCost = (productId: string): StockUnitCost => {
    const p = productById.get(productId);
    return p ? costFrom(p.baseCost, p.currency, p.currency) : { native: 0, cdf: 0, usd: 0 };
  };
  // RATE GAPS (2026-10-29): which currency of an event's cost is NOT backed by a usable recorded historical rate. A nonzero cost known
  // in one currency needs a rate to be expressed in the other; a missing/invalid recorded rate means that other currency was valued at
  // today's company rate (historicalRate undefined) or dropped to 0 (null) — either way unavailable, never a recorded historical value.
  // Flag-only: nothing above or below reads it for a figure.
  const usableRate = (r: number | null | undefined): boolean => r != null && Number.isFinite(r) && r > 0;
  const NO_GAP: RateGap = { cdf: false, usd: false };
  const costGap = (unit: number, cur: string, historicalRate: number | null | undefined): RateGap =>
    !unit || usableRate(historicalRate) ? NO_GAP : cur === "USD" ? { cdf: true, usd: false } : { cdf: false, usd: true };
  // A transport share expressed in a different currency than its line needs the rate too; without one it was dropped (understating
  // BOTH currencies of the landed cost).
  const transportGap = (line: { quantity: number; transportCost: number }, lineCurrency: string, transportCurrency: string, recordedRate: number | null | undefined): RateGap =>
    line.quantity > 0 && line.transportCost && transportCurrency !== lineCurrency && !usableRate(recordedRate) ? { cdf: true, usd: true } : NO_GAP;
  const orGap = (...g: RateGap[]): RateGap => ({ cdf: g.some((x) => x.cdf), usd: g.some((x) => x.usd) });
  const catalogGap = (productId: string): RateGap => { const p = productById.get(productId); return p ? costGap(p.baseCost, p.currency, undefined) : NO_GAP; };
  // This line's own transport share, converted into `lineCurrency` (the SAME conversion
  // lib/declarerStockCost.ts's identical rule uses for Declarer Stock) — 0 when there is none, or
  // when it can't be converted (a currency mismatch with no rate — never fabricated). Shared by the
  // purchase bucket (at the purchase's own stored rate) and the dispatch bucket (at the current
  // company rate — a dispatch stores none); each caller passes the rate its own convention uses.
  const transportPerUnit = (line: { quantity: number; transportCost: number }, lineCurrency: string, transportCurrency: string, rateForConversion: number | null): number => {
    if (!(line.quantity > 0) || !line.transportCost) return 0;
    const t = transportInCurrency(line.transportCost, transportCurrency as "CDF" | "USD", lineCurrency as "CDF" | "USD", rateForConversion) ?? 0;
    return t / line.quantity;
  };

  const events: CentralStockCostEvent[] = [];
  const push = (productId: string | null, quantity: number | null | undefined, date: Date, createdAt: Date | null, source: string, cost?: StockUnitCost, transport?: StockUnitCost, gap?: RateGap, recorded: Date | null = createdAt) => {
    if (!productId || !quantity || !productById.has(productId)) return;
    events.push({ productId, at: date.getTime(), order: (createdAt ?? date).getTime(), ...(quantity > 0 && recorded ? { recorded: recorded.getTime() } : {}), quantity, cost: quantity > 0 ? (cost ?? catalogCost(productId)) : undefined, source: quantity > 0 && !cost ? `${source} (no cost of its own — catalog base cost)` : source, ...(quantity > 0 && transport ? { transport } : {}), ...(quantity > 0 ? { gap: cost ? (gap ?? NO_GAP) : catalogGap(productId) } : {}) });
  };

  for (const p of products) if (p.openingQuantity) events.push({ productId: p.id, at: -Infinity, order: -Infinity, quantity: p.openingQuantity, cost: catalogCost(p.id), source: "opening quantity (catalog base cost)", gap: catalogGap(p.id) });
  for (const r of receipts) {
    let cost: StockUnitCost | undefined; let lotGap = NO_GAP;
    const productCurrency = productById.get(r.productId)?.currency;
    if (productCurrency) {
      let qty = 0; const sum = { native: 0, cdf: 0, usd: 0 };
      for (const pu of r.goodsReceipt?.purchases ?? []) for (const l of pu.lines) {
        if (l.productId !== r.productId || l.quantity <= 0) continue;
        const transportCurrency = pu.transports[0]?.currency ?? pu.currency;
        // 2026-11-17 owner rule: a saved rate always wins; a purchase with NONE is valued at the active Finance rate (`undefined` → costFrom's `rate`), flagged by costGap below — never dropped to 0.
        const unitWithTransport = l.unitCost + transportPerUnit(l, pu.currency, transportCurrency, pu.exchangeRate ?? rate);
        const c = costFrom(unitWithTransport, pu.currency, productCurrency, pu.exchangeRate ?? undefined);
        lotGap = orGap(lotGap, costGap(unitWithTransport, pu.currency, pu.exchangeRate), transportGap(l, pu.currency, transportCurrency, pu.exchangeRate));
        qty += l.quantity; sum.native += l.quantity * c.native; sum.cdf += l.quantity * c.cdf; sum.usd += l.quantity * c.usd;
      }
      // The received lot's own price = its total value ÷ its quantity — the same canonical formula
      // with nothing available yet (newStockValue / newQuantity), never a second way of averaging.
      const lotPrice = (value: number) => calculateCentralStockPrice({ availableQuantity: 0, availableStockValue: 0, newQuantity: qty, newStockValue: value });
      if (qty > 0) cost = { native: lotPrice(sum.native), cdf: lotPrice(sum.cdf), usd: lotPrice(sum.usd) };
    }
    // RECORDING TIME (2026-12-07): when this stock first entered the books — the receipt, or the linked purchase if that was recorded (and counted) earlier. Never the approval time.
    const recorded = r.goodsReceipt ? new Date(Math.min(r.goodsReceipt.createdAt.getTime(), ...r.goodsReceipt.purchases.map((p) => p.createdAt.getTime()))) : null;
    push(r.productId, r.quantity, r.date, null, cost ? "goods received (linked purchase price)" : "goods received", cost, undefined, cost ? lotGap : undefined, recorded);
  }
  for (const r of committed) push(r.productId, r.quantitySent ? -r.quantitySent : 0, r.distribution.date, r.distribution.createdAt, "distribution (out)");
  for (const m of movements) push(m.productId, m.quantity, m.dispatch?.date ?? m.date, m.dispatch?.createdAt ?? null, m.dispatch ? "branch dispatch (out)" : "stock adjustment");
  for (const l of purchaseLines) {
    const productCurrency = l.productId ? productById.get(l.productId)?.currency : undefined;
    if (productCurrency) {
      const transportCurrency = l.purchase.transports[0]?.currency ?? l.purchase.currency;
      const unitWithTransport = l.unitCost + transportPerUnit(l, l.purchase.currency, transportCurrency, l.purchase.exchangeRate ?? rate);
      push(l.productId, l.quantity, l.purchase.date, l.purchase.createdAt, "supplier purchase (own unit cost)", costFrom(unitWithTransport, l.purchase.currency, productCurrency, l.purchase.exchangeRate ?? undefined), undefined,
        orGap(costGap(unitWithTransport, l.purchase.currency, l.purchase.exchangeRate), transportGap(l, l.purchase.currency, transportCurrency, l.purchase.exchangeRate)));
    }
  }
  for (const l of declarerLines) {
    const productCurrency = productById.get(l.productId)?.currency;
    if (productCurrency) {
      // The dispatch's own transport leg, per unit, expressed in the line's landed currency at the
      // rate the dispatch captured at approval (see this function's header) — the current company
      // rate only for a dispatch approved before that rate was captured. Added once here, on top
      // of the snapshot — the snapshot itself never contains it.
      const dispatchRate = l.dispatch.exchangeRate ?? rate;
      const transportCurrency = l.dispatch.transports[0]?.currency ?? l.currency;
      const dispatchShare = transportPerUnit(l, l.currency, transportCurrency, dispatchRate);
      const unitWithTransport = l.unitCost + dispatchShare;
      // The same rate carries the landed cost into the product's catalog currency: historical when
      // captured (`historicalRate`), `undefined` = costFrom's "current company rate" fallback.
      // No rate captured by the dispatch → the rate its source goods were bought at (implied by the declarer's recorded purchase/opening rates).
      const sourceRate = l.dispatch.exchangeRate ?? sourceRates.get(l.dispatch.declarerId)?.get(l.productId)?.[l.currency === "USD" ? "USD" : "CDF"] ?? null;
      const historical = sourceRate ?? undefined;
      // The transport portion rides along (same conversion) so the reader can show it separately.
      push(l.productId, l.quantity, l.dispatch.date, l.dispatch.createdAt, "declarer dispatch (snapshotted landed cost)", costFrom(unitWithTransport, l.currency, productCurrency, historical), dispatchShare ? costFrom(dispatchShare, l.currency, productCurrency, historical) : undefined,
        orGap(costGap(unitWithTransport, l.currency, sourceRate), transportGap(l, l.currency, transportCurrency, l.dispatch.exchangeRate ?? sourceRate)));
    }
  }
  for (const l of settlementLines) {
    // A goods-accounted settlement (2026-09-27) values its returned units at the unit value that
    // also reduced the branch's balance — the line's own unitCost in the settlement's currency,
    // converted at THAT settlement's stored rate (never today's) — so Central Stock's moving
    // average takes the return in at what it was accepted for. A historical settlement (goodsAccounted
    // false) keeps the catalog base cost exactly as before, so no existing valuation changes.
    const productCurrency = l.productId ? productById.get(l.productId)?.currency : undefined;
    const cost = l.settlement.goodsAccounted && productCurrency && l.unitCost > 0
      ? costFrom(l.unitCost, l.settlement.currency, productCurrency, l.settlement.exchangeRate ?? undefined)
      : undefined;
    push(l.productId, l.quantity, l.settlement.date, l.settlement.createdAt, cost ? "branch goods settlement (return, at accepted unit value)" : "branch goods settlement (return)", cost, undefined, cost ? costGap(l.unitCost, l.settlement.currency, l.settlement.exchangeRate) : undefined);
  }
  // Goods a supplier took instead of cash leave Central Stock at the current moving average, like
  // every other outflow (a negative event carries no cost of its own) — mirrors supplierSettlementOut
  // in getWarehouseStockMaps one-for-one so valuation can never see stock that quantity doesn't.
  for (const l of supplierSettlementLines) push(l.productId, -l.quantity, l.settlement.date, l.settlement.createdAt, "supplier goods settlement (out)");
  // Customer Sale (2026-10-07): goods sold leave at the running Central Stock carrying cost like
  // every other outflow — the selling price is a receivable figure and never enters valuation.
  // Mirrors customerSaleOut in getWarehouseStockMaps one-for-one.
  for (const l of customerSaleLines) push(l.productId, -l.quantity, l.sale.date, l.sale.createdAt, "customer sale (out)");
  // Set New Price (2026-10-07): a quantity-0 reprice event in the product's own valuation currency.
  // The other currency at the rate captured when the price was set; a change saved while no company
  // rate existed falls back to the current rate (same rule as a legacy dispatch), never fabricated.
  for (const c of priceChanges) {
    const productCurrency = productById.get(c.productId)?.currency;
    if (!productCurrency) continue;
    events.push({ productId: c.productId, at: c.date.getTime(), order: c.createdAt.getTime(), quantity: 0, reprice: costFrom(c.unitCost, c.currency, productCurrency, c.exchangeRate ?? undefined), source: "set new price", gap: costGap(c.unitCost, c.currency, c.exchangeRate) });
  }
  return events;
}

// Joined with Product — powers the Inventory page's per-warehouse breakdown, and every report or
// dashboard figure that shows a Central Stock price/value (they all read this one function).
//
// QUANTITY is getWarehouseStockMaps (+ Product.openingQuantity on the ONE canonical Central
// Branch only — see that field's schema comment), exactly as before.
//
// PRICE for the Central Branch is the moving weighted average from lib/stockCosting.ts, fed by
// getCentralStockCostEvents above: every receipt re-averages against the stock AVAILABLE at that
// moment, stock leaves at the current average, and stockValue = available × that price. This
// replaced an all-time-average-per-source blend (capped at what was left) that drifted as soon as
// stock was dispatched between two purchases. Historical purchase/dispatch rows are only read,
// never rewritten. Any other warehouse-type branch still values at Product.baseCost, untouched.
// `movement`: leave out Set New Price records that do not apply to a movement of that business date and recording time — one made after it was recorded (however late it is approved), or dated after it (a back-dated entry).
export async function getWarehouseStockRowsForWarehouses(warehouseBranchIds: string[], movement?: { date: Date; recordedAt: Date }): Promise<Map<string, WarehouseStockRow[]>> {
  const [stockMaps, products, centralBranch, currentRate] = await Promise.all([
    getWarehouseStockMaps(warehouseBranchIds),
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, baseCost: true, currency: true, openingQuantity: true } }),
    getCentralBranch(),
    getCurrentExchangeRate(),
  ]);
  const rate = currentRate?.rate ?? null;
  const centralRequested = !!centralBranch && warehouseBranchIds.includes(centralBranch.id);
  const allEvents = centralRequested ? await getCentralStockCostEvents(centralBranch.id, products, rate) : [];
  const events = movement ? allEvents.filter((e) => !e.reprice || (e.order <= movement.recordedAt.getTime() && e.at <= movement.date.getTime())) : allEvents;
  const averages = centralRequested ? computeMovingAverageCosts(events) : new Map<string, MovingAverageCost>();
  const gaps = centralRequested ? computeMovingAverageGaps(events) : new Map<string, RateGap>();
  // The SAME events walked once more with only each inflow's dispatch-transport portion as its
  // cost (0 for every other inflow; outflows identical) — the moving average is linear in cost, so
  // this is an EXACT decomposition of `averages` (unitCost = goods + dispatch transport), produced
  // by the one canonical engine, never a second formula. 2026-10-01.
  const ZERO_COST: StockUnitCost = { native: 0, cdf: 0, usd: 0 };
  // A Set New Price event restarts the breakdown: the new price is the whole landed cost, so its
  // dispatch-transport portion is 0 from then on (reprice → ZERO in the transport-only walk).
  const transportAverages = centralRequested
    ? computeMovingAverageCosts(events.map((e) => (e.reprice ? { ...e, reprice: ZERO_COST } : e.quantity > 0 ? { ...e, cost: e.transport ?? ZERO_COST } : e)))
    : new Map<string, MovingAverageCost>();
  const result = new Map<string, WarehouseStockRow[]>();
  for (const id of warehouseBranchIds) {
    const stockMap = stockMaps.get(id) ?? new Map();
    const isCentral = centralBranch?.id === id;
    result.set(id, products.map((p) => {
      const available = isCentral ? centralStockQuantity(stockMap, p) : (stockMap.get(p.id) ?? 0);
      const average = isCentral ? averages.get(p.id) : undefined;
      const tUnit: StockUnitCost = (isCentral ? transportAverages.get(p.id)?.unitCost : undefined) ?? ZERO_COST;
      // No costed history at all (or not the Central Branch): catalog cost, the other currency via
      // today's company rate — 0 when none is configured, never fabricated.
      const unit: StockUnitCost = average?.unitCost ?? {
        native: p.baseCost,
        cdf: p.currency === "CDF" ? p.baseCost : (convertOneWay(p.baseCost, "USD", rate) ?? 0),
        usd: p.currency === "USD" ? p.baseCost : (convertOneWay(p.baseCost, "CDF", rate) ?? 0),
      };
      return {
        productId: p.id, productName: p.name, unit: p.unit, available, unitCost: unit.native, costCurrency: p.currency, costed: average !== undefined,
        stockValue: available * unit.native, stockValueCdf: available * unit.cdf, stockValueUsd: available * unit.usd,
        // No costed history (or not Central): the catalog cost's other currency was valued at today's rate — a gap whenever it is nonzero.
        financeRate: rate != null,
        rateGapCdf: average ? (gaps.get(p.id)?.cdf ?? false) : p.currency !== "CDF" && p.baseCost !== 0, rateGapUsd: average ? (gaps.get(p.id)?.usd ?? false) : p.currency !== "USD" && p.baseCost !== 0,
        goodsUnitCost: unit.native - tUnit.native, goodsValue: available * (unit.native - tUnit.native), goodsValueCdf: available * (unit.cdf - tUnit.cdf), goodsValueUsd: available * (unit.usd - tUnit.usd),
        dispatchTransportUnitCost: tUnit.native, dispatchTransportValue: available * tUnit.native, dispatchTransportValueCdf: available * tUnit.cdf, dispatchTransportValueUsd: available * tUnit.usd,
      };
    }));
  }
  return result;
}


// THE Central Stock carrying unit cost of each product RIGHT NOW — read from the one canonical
// Central Stock reader above (the moving weighted average, or Central's own base-cost rule for a
// product with no costed history), in Central's valuation currency (the product's catalog currency).
// What approveBranchGoodsDispatch snapshots onto each dispatch line (BranchGoodsDispatchLine.
// inventoryUnitCost) at the moment the units leave Central — see that line's schema comment. Called
// inside the dispatch approval's WAREHOUSE_STOCK-locked transaction, so no concurrent approval can
// change Central between this read and the status flip (Central Stock itself is read from committed
// rows; the dispatch being approved is still "submitted" and therefore not yet an outflow).
export async function getCentralCarryingUnitCosts(productIds: string[], movement?: { date: Date; recordedAt: Date }): Promise<Map<string, { unitCost: number; currency: string }>> {
  const out = new Map<string, { unitCost: number; currency: string }>();
  const central = await getCentralBranch();
  if (!central || productIds.length === 0) return out;
  const rows = (await getWarehouseStockRowsForWarehouses([central.id], movement)).get(central.id) ?? [];
  const wanted = new Set(productIds);
  for (const r of rows) if (wanted.has(r.productId)) out.set(r.productId, { unitCost: r.unitCost, currency: r.costCurrency });
  return out;
}

export type LatestPurchasePrice = { unitCost: number; currency: string };

// The ONE canonical "what did we actually last pay for this product" lookup (2026-09-20) — every
// product's own most recent, non-voided Supplier Purchase line, reduced to "latest per product"
// here so every caller gets the exact same answer instead of re-implementing this reduction (see
// RecordBranchDispatchForm's own lastPurchasePrice/lastPurchaseCurrency comment for the original
// version of this logic, which lived inline in the dispatch page before this extraction). Ordered
// by the purchase's own date, newest first — a product bought multiple times, possibly in
// different currencies, always resolves to its single most recent price, never an average or an
// arbitrary pick. A purchase line with no recorded unitCost (>0) is never a usable saved price, so
// those are excluded at the query level rather than surfacing a $0 default.
export async function getLatestPurchasePriceByProduct(client: PrismaOrTx = prisma): Promise<Map<string, LatestPurchasePrice>> {
  const latestPurchaseLines = await client.supplierPurchaseLine.findMany({
    where: { productId: { not: null }, unitCost: { gt: 0 }, purchase: { voidedAt: null } },
    select: { productId: true, unitCost: true, purchase: { select: { currency: true, date: true } } },
    // purchase.date is a day-granularity business date, so several purchases on the same day tie —
    // without createdAt the database returns them in arbitrary order (observed: the OLDEST won).
    orderBy: [{ purchase: { date: "desc" } }, { purchase: { createdAt: "desc" } }, { id: "desc" }],
  });
  const map = new Map<string, LatestPurchasePrice>();
  for (const l of latestPurchaseLines) {
    if (!l.productId || map.has(l.productId)) continue;
    map.set(l.productId, { unitCost: l.unitCost, currency: l.purchase.currency });
  }
  return map;
}

// Live current-state stock for ONE regular branch (not a warehouse) — quantity is the same
// cumulative-received figure getProductDistributionStats.currentBranchStock already establishes
// as this app's meaning of "branch stock" (every StockReceipt ever recorded there, from any
// source, since there's no sell-through/depletion tracking anywhere in this app), plus manual
// StockMovement "adjustment" entries, plus approved BranchGoodsDispatch quantity received
// (2026-09-07 — see this bucket's own comment below for why this is new and how it's gated).
// unitCost/costCurrency are live Product.baseCost/currency (current catalog cost, not a
// historical snapshot — see WarehouseStockRow's comment for why) — UNCHANGED by
// lastPurchasePrice/lastPurchaseCurrency below (2026-09-20, purely additive): Inventory
// (app/(app)/inventory/page.tsx) and the Dashboard (lib/dashboardOverview.ts) both read
// unitCost/stockValue and must keep seeing exactly the same baseCost-derived figures they always
// have. lastPurchasePrice/lastPurchaseCurrency exist ONLY for Branch Goods Settlement's own
// "Itemize goods returned" picker/pricing (resolveBranchSettlementLineCosts in app/actions.ts) to
// prefer the branch's real last-purchase price over the arbitrary catalog baseCost when one
// exists — every other consumer of this function simply never reads these two fields.
// sellingPrice/priceCurrency come from BranchPrice, null until the Branch Manager sets one for
// that product — this is the ONE stock view in the app that includes selling price, and it must
// only ever be called from Branch Manager/Admin-facing code, never from the Warehouse Manager's
// Product Distribution flow.
// The product list the Goods Dispatched form needs (saved-price auto-fill reads
// lastPurchasePrice/lastPurchaseCurrency, falling back to baseCost/currency). One builder, so the
// Branches → Goods Dispatched page and Daily Report Step 2 always hand the form identical data.
export async function getDispatchProductOptions() {
  const [products, latest, centralPrices] = await Promise.all([
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, barcode: true, baseCost: true, currency: true } }),
    getLatestPurchasePriceByProduct(),
    getCentralStockPrices(),
  ]);
  return products.map((p) => {
    const lp = latest.get(p.id);
    const cp = centralPrices.get(p.id);
    return { ...p, lastPurchasePrice: lp?.unitCost, lastPurchaseCurrency: lp?.currency, centralUnitCost: cp?.unitCost, centralCostCurrency: cp?.currency };
  });
}

// The product list the SUPPLIER PURCHASE form needs (owner decision, 2026-10-17 "autofill the last
// product price"): the catalogue plus each product's most recent eligible purchase price
// (getLatestPurchasePriceByProduct — latest non-voided line with a real unit cost), which the form
// reads through defaultLastPurchasePriceIn (lib/productDefaultPrice.ts) when a product is picked.
// Deliberately NOT getDispatchProductOptions: a purchase happens BEFORE Central Stock, so the
// Central price is never offered to it (tests/centralStockPriceAutofill.test.ts pins that).
export async function getPurchaseProductOptions() {
  const [products, latest] = await Promise.all([
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, barcode: true } }),
    getLatestPurchasePriceByProduct(),
  ]);
  return products.map((p) => {
    const lp = latest.get(p.id);
    return { ...p, lastPurchasePrice: lp?.unitCost, lastPurchaseCurrency: lp?.currency };
  });
}

// THE current Central Stock price of every product that has one (2026-10-08 "autofill from the
// Central Stock price"): the same unitCost/costCurrency the Central Stock screen shows, read from
// the one canonical reader in ONE call for the whole catalogue — only for products with a costed
// history (`costed`); a product that never had a costed inflow (the screen's base-cost fallback) is
// absent, so no form ever autofills a catalog guess as a Central price. Feeds the transaction
// forms that take goods out of (or return goods to) Central Stock: Branch Goods Dispatch, Customer
// Sale, Supplier Goods Settlement, Branch Goods Settlement — a DEFAULT the user may edit, never the
// inventory valuation itself (the engine values outflows on its own, see getCentralStockCostEvents).
// Declarer Dispatch is deliberately NOT a consumer: before Central it prices from the declarer pool.
export async function getCentralStockPrices(): Promise<Map<string, { unitCost: number; currency: string }>> {
  const out = new Map<string, { unitCost: number; currency: string }>();
  const central = await getCentralBranch();
  if (!central) return out;
  for (const r of (await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? []) if (r.costed && r.unitCost > 0) out.set(r.productId, { unitCost: r.unitCost, currency: r.costCurrency });
  return out;
}

// BRANCH STOCK VALUE (2026-10-07): unitCost/costCurrency/stockValue are the INVENTORY CARRYING COST
// of the branch's stock — the Central Stock carrying cost the goods left Central with, snapshotted on
// each approved Branch Goods Dispatch line (BranchGoodsDispatchLine.inventoryUnitCost) and averaged
// per product by lib/branchStockValuation.ts — so what leaves Central is what arrives here. NOT
// Product.baseCost any more (that is `baseCost`/`baseCostCurrency` below, kept only for the Branch
// Goods Settlement form's unit-value default, exactly as that form has always read it).
// costedQuantity/uncostedQuantity: how many of `quantity` carry a captured cost and how many never
// had one (dispatches approved before the snapshot existed, stock received straight at the branch,
// positive adjustments) — those are reported, never valued at an invented figure, so stockValue
// covers costedQuantity only. stockValueCdf/stockValueUsd: the same value in each currency, the
// other one via the current company rate (the pre-existing display convention), 0 when none.
export type BranchStockRow = {
  productId: string; productName: string; unit: string; quantity: number;
  unitCost: number; costCurrency: string; stockValue: number;
  stockValueCdf: number; stockValueUsd: number;
  // How each currency's value was obtained (2026-11-19 Finance-rate fallback policy): SAME_CURRENCY = the native carrying value; FINANCE_FALLBACK = converted at the active Finance rate (the carrying snapshot has no rate of its own) → show "≈";
  // UNAVAILABLE = no Finance rate → NOT CONVERTED (the number above is 0 only as a placeholder and must not be read as a value).
  valueBasis?: { CDF: RateBasis; USD: RateBasis };
  costedQuantity: number; uncostedQuantity: number;
  baseCost: number; baseCostCurrency: string;
  sellingPrice: number | null; priceCurrency: string | null;
  lastPurchasePrice?: number; lastPurchaseCurrency?: string;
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
  const [approvedReceipts, directReceipts, adjustments, dispatchesIn, settlementsOut, products, prices, latestPurchasePriceByProduct, currentRate] = await Promise.all([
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
      select: { productId: true, quantity: true, inventoryUnitCost: true, inventoryCostCurrency: true, dispatch: { select: { branchId: true } } },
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
    getLatestPurchasePriceByProduct(client),
    getCurrentExchangeRate(),
  ]);
  const rate = currentRate?.rate ?? null;

  const qtyByBranch = new Map<string, Map<string, number>>();
  const add = (branchId: string, productId: string | null, qty: number | null | undefined) => {
    if (!productId || !qty) return;
    const map = qtyByBranch.get(branchId) ?? new Map<string, number>();
    map.set(productId, (map.get(productId) ?? 0) + qty);
    qtyByBranch.set(branchId, map);
  };
  // The valuation inputs per branch/product (see lib/branchStockValuation.ts): every approved dispatch
  // line with its snapshot (or NULL — uncosted), the units that arrived with no cost at all, and the
  // units that left. Quantity itself is still the plain sum above — valuation never changes a quantity.
  const valuationByBranch = new Map<string, Map<string, { inflows: { quantity: number; unitCost: number | null; currency: string | null }[]; uncostedIn: number; out: number }>>();
  const val = (branchId: string, productId: string | null) => {
    const map = valuationByBranch.get(branchId) ?? new Map();
    const v = map.get(productId!) ?? { inflows: [], uncostedIn: 0, out: 0 };
    map.set(productId!, v); valuationByBranch.set(branchId, map);
    return v as { inflows: { quantity: number; unitCost: number | null; currency: string | null }[]; uncostedIn: number; out: number };
  };
  const addUncostedIn = (branchId: string, productId: string | null, qty: number | null | undefined) => { if (productId && qty) { if (qty > 0) val(branchId, productId).uncostedIn += qty; else val(branchId, productId).out += -qty; } };
  for (const r of approvedReceipts) { add(r.branchId, r.productId, r._sum.quantity); addUncostedIn(r.branchId, r.productId, r._sum.quantity); }
  for (const r of directReceipts) { add(r.branchId, r.productId, r._sum.quantity); addUncostedIn(r.branchId, r.productId, r._sum.quantity); }
  for (const a of adjustments) { add(a.branchId, a.productId, a._sum.quantity); addUncostedIn(a.branchId, a.productId, a._sum.quantity); }
  for (const r of dispatchesIn) { add(r.dispatch.branchId, r.productId, r.quantity); if (r.productId && r.quantity > 0) val(r.dispatch.branchId, r.productId).inflows.push({ quantity: r.quantity, unitCost: r.inventoryUnitCost, currency: r.inventoryCostCurrency }); }
  for (const r of settlementsOut) { add(r.branchId, r.productId, r._sum.quantity); addUncostedIn(r.branchId, r.productId, r._sum.quantity); }

  const priceByBranch = new Map<string, Map<string, { sellingPrice: number; currency: string }>>();
  for (const p of prices) {
    const map = priceByBranch.get(p.branchId) ?? new Map();
    map.set(p.productId, { sellingPrice: p.sellingPrice, currency: p.currency });
    priceByBranch.set(p.branchId, map);
  }

  for (const branchId of branchIds) {
    const qtyByProduct = qtyByBranch.get(branchId) ?? new Map();
    const priceByProduct = priceByBranch.get(branchId) ?? new Map();
    const valuationByProduct = valuationByBranch.get(branchId) ?? new Map();
    result.set(branchId, products.map((p) => {
      const quantity = qtyByProduct.get(p.id) ?? 0;
      const price = priceByProduct.get(p.id);
      // The carrying value the goods brought from Central (lib/branchStockValuation.ts) — never
      // Product.baseCost. The other currency via the current company rate (the pre-existing display
      // convention for a figure with no rate of its own), 0 when none is configured, never fabricated.
      const v = valuationByProduct.get(p.id);
      const valuation = branchStockValuation(v?.inflows ?? [], v?.uncostedIn ?? 0, v?.out ?? 0, p.currency);
      const nativeValue = valuation.value;
      // The carrying snapshot has NO saved rate of its own, so the other currency is the ESTIMATED conversion at the active Finance rate (≈) — or NOT CONVERTED when no Finance rate exists (never a silent 0).
      const valuationCur = valuation.currency === "USD" ? "USD" : "CDF";
      const toCdf = convertForReporting(nativeValue, valuationCur, "CDF", null, rate), toUsd = convertForReporting(nativeValue, valuationCur, "USD", null, rate);
      const stockValueCdf = toCdf.value ?? 0, stockValueUsd = toUsd.value ?? 0;
      return {
        productId: p.id, productName: p.name, unit: p.unit, quantity,
        unitCost: valuation.unitCost, costCurrency: valuation.currency, stockValue: nativeValue,
        stockValueCdf, stockValueUsd, valueBasis: { CDF: nativeValue === 0 ? "SAME_CURRENCY" : toCdf.basis, USD: nativeValue === 0 ? "SAME_CURRENCY" : toUsd.basis },
        costedQuantity: valuation.costedQuantity, uncostedQuantity: valuation.uncostedQuantity,
        baseCost: p.baseCost, baseCostCurrency: p.currency,
        sellingPrice: price?.sellingPrice ?? null, priceCurrency: price?.currency ?? null,
        lastPurchasePrice: latestPurchasePriceByProduct.get(p.id)?.unitCost,
        lastPurchaseCurrency: latestPurchasePriceByProduct.get(p.id)?.currency,
      };
    }));
  }
  return result;
}

export async function getBranchStockRows(branchId: string): Promise<BranchStockRow[]> {
  const rows = await getBranchStockRowsForBranches([branchId]);
  return rows.get(branchId) ?? [];
}

export type BranchStockOption = {
  productId: string; productName: string; unit: string; available: number; unitCost: number; currency: string;
  lastPurchasePrice?: number; lastPurchaseCurrency?: string;
  // The current Central Stock price (getCentralStockPrices) — the settlement form's default unit value since 2026-10-08.
  centralUnitCost?: number; centralCostCurrency?: string;
};

// The Branch Goods Settlement form's own product picker (2026-09-13; widened 2026-09-21 "load
// EVERY saved product") — every product in the Products table, regardless of whether this branch
// currently holds any stock of it (`available` is simply 0 when it doesn't). Never filtered by
// stock/branch/price/status here — getBranchStockRows itself already returns every product for
// this branch (see getBranchStockRowsForBranches' own comment, "every product, even at 0"), so
// this is a plain pass-through, not a second product query. Actually being ABLE to return goods
// the branch has zero recorded stock of is intentional: the search/select step is separate from
// the stock-availability RULE, which is unchanged and still enforced exactly as before — a
// quantity that exceeds `available` (0, in that case) is still rejected by exceedingLine
// client-side and by checkBranchGoodsSettlementStock server-side. `unitCost`/`currency` stay
// Product.baseCost/currency exactly as always (unchanged — see BranchStockRow's own comment).
// `lastPurchasePrice`/`lastPurchaseCurrency` (2026-09-20) are passed through purely so
// resolveBranchSettlementLineCosts (app/actions.ts) and the settlement form can PREFER the
// branch's real most-recent Supplier Purchase price over the arbitrary catalog baseCost when one
// exists, matching Branch Goods Dispatch's own "prefer the real purchase price, fall back to
// baseCost" convention — every other unitCost/currency consumer of this type is untouched.
export async function getBranchStockOptions(branchId: string): Promise<BranchStockOption[]> {
  const [rows, centralPrices] = await Promise.all([getBranchStockRows(branchId), getCentralStockPrices()]);
  // unitCost/currency here are still the catalogue base cost (kept for callers that read them);
  // since 2026-10-08 the Branch Goods Settlement form's DEFAULT unit value is centralUnitCost — the
  // current Central Stock price the goods return to — never the last purchase price or the base cost.
  return rows.map((r) => ({
    productId: r.productId, productName: r.productName, unit: r.unit, available: r.quantity, unitCost: r.baseCost, currency: r.baseCostCurrency,
    lastPurchasePrice: r.lastPurchasePrice, lastPurchaseCurrency: r.lastPurchaseCurrency,
    centralUnitCost: centralPrices.get(r.productId)?.unitCost, centralCostCurrency: centralPrices.get(r.productId)?.currency,
  }));
}

// (2026-09-27) There is deliberately NO stock gate for a Branch Goods Settlement any more: a goods
// return moves goods BACK into Central Stock and must never be refused because the branch's
// calculated stock is 0 — see buildBranchSettlementEffect in app/actions.ts. Branch Stock still
// reads the return's approved stock-out movement (settlementsOut above), Central Stock its approved
// lines (branchSettlementIn); neither total is clamped, exactly like Central Stock after a dispatch.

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
  // CENTRAL STOCK LEDGER (2026-11-17). Only rows that actually change Central Stock carry these
  // (a pending / cancelled / voided record, a branch-only movement and a price event do not):
  // `source` = who the stock came from (supplier, declarer, branch, "Unknown Source") — null on an
  // issue; `received` = units added to Central (null on an issue); `balance` = Central quantity
  // right after this row, chronological from the Opening Quantity, so the newest row's balance is
  // exactly centralStockQuantity(). Display only — derived from the same sources as
  // getWarehouseStockMaps, never a second stock figure.
  // `source` is the full label ("Direct Purchase — Supplier A", "Declarer Transfer — JEFF", "Branch Return — Branch 1", "Opening Stock", "Stock Adjustment", "Dispatch — …"); `received` / `dispatched` are the units added to / taken out of Central (null otherwise).
  source?: string | null; received?: number | null; dispatched?: number | null; balance?: number | null; centralDelta?: number;
  // Set New Price (2026-10-07): a VALUATION event, not a movement — `quantity` is 0 (nothing moved)
  // and `priceChange` carries the event itself (previous → new unit price in the pool's own stored
  // currency, the units on hand it applied to). Read from the existing StockPriceChange row; never
  // a second record, never part of any total.
  priceChange?: { previousUnitCost: number; unitCost: number; currency: string; quantity: number; pool: "central" | "declarer" };
};

// Deliberately bounded per source table (a single product's own history, never company-wide
// volume) rather than true cross-table cursor pagination — merging two independently-paginated
// sources by date would need a much more involved keyset scheme for a case this app has never
// actually needed. `SOURCE_CAP` is a generous safety ceiling, not a user-facing limit: the merged,
// sorted result is then paginated in-memory via `offset`/`pageSize`, so "Load more" always reaches
// every row up to that ceiling — never an arbitrary cutoff with no way back to older records.
const SOURCE_CAP = 2000;

export async function getProductTransactionHistoryPage(productId: string, offset: number, pageSize: number): Promise<{ items: ProductTransactionRow[]; hasMore: boolean }> {
  const centralBranchRow = await getCentralBranch();
  const centralId = centralBranchRow?.id ?? null;
  const [product, receipts, movements, settlementLines, supplierSettlementLines, priceChanges, purchaseLines, declarerLines, saleLines, distributionLines] = await Promise.all([
    prisma.product.findUnique({ where: { id: productId }, select: { name: true, openingQuantity: true, createdAt: true } }),
    prisma.stockReceipt.findMany({
      where: { productId }, take: SOURCE_CAP, orderBy: { date: "desc" },
      include: { branch: { select: { name: true, type: true } }, goodsReceipt: { select: { status: true, createdBy: { select: { name: true } } } }, report: { select: { createdBy: { select: { name: true } } } } },
    }),
    prisma.stockMovement.findMany({
      where: { productId }, take: SOURCE_CAP, orderBy: { date: "desc" },
      include: { branch: { select: { name: true, type: true } }, goodsReceipt: { select: { createdBy: { select: { name: true } } } }, dispatch: { select: { status: true, createdBy: { select: { name: true } } } } },
    }),
    // The Central Stock side of an APPROVED goods return (Central quantity is read from these lines
    // — see branchSettlementIn in getWarehouseStockMaps) so the product's history shows the inflow,
    // with its value and a link (reference) to the originating settlement.
    prisma.branchGoodsSettlementLine.findMany({
      where: { productId, settlement: { status: "approved" } }, take: SOURCE_CAP, orderBy: { settlement: { date: "desc" } },
      select: { id: true, quantity: true, unitCost: true, lineTotal: true, settlement: { select: { seq: true, date: true, currency: true, exchangeRate: true, goodsAccounted: true, notes: true, branch: { select: { name: true } }, centralBranch: { select: { name: true, type: true } }, createdBy: { select: { name: true } } } } },
    }),
    // The Central Stock side of an APPROVED Supplier Goods Settlement (the supplier took these goods
    // instead of cash — see supplierSettlementOut in getWarehouseStockMaps): a traceable outflow with
    // its value, the settlement number and the supplier.
    prisma.supplierGoodsSettlementLine.findMany({
      where: { productId, settlement: { status: "approved", goodsAccounted: true } }, take: SOURCE_CAP, orderBy: { settlement: { date: "desc" } },
      select: { id: true, quantity: true, unitValue: true, lineTotal: true, settlement: { select: { seq: true, date: true, currency: true, exchangeRate: true, notes: true, supplier: { select: { name: true } }, createdBy: { select: { name: true } } } } },
    }),
    // Set New Price events (2026-10-07) — the same StockPriceChange rows the Central Stock price trace
    // and the declarer pool read (see that model's schema comment); only committed rows exist, so a
    // refused (stale, duplicate, invalid, nothing-on-hand) attempt can never appear here.
    prisma.stockPriceChange.findMany({
      where: { productId }, take: SOURCE_CAP, orderBy: [{ date: "desc" }, { createdAt: "desc" }],
      select: { id: true, date: true, unitCost: true, previousUnitCost: true, currency: true, exchangeRate: true, quantity: true, notes: true, declarerId: true, declarer: { select: { name: true } }, createdBy: { select: { name: true } } },
    }),
    // Central Stock ledger sources not shown before (each mirrors its bucket in getWarehouseStockMaps exactly).
    prisma.supplierPurchaseLine.findMany({
      where: { productId, purchase: { voidedAt: null, goodsReceiptId: null, declarerId: null } }, take: SOURCE_CAP,
      select: { id: true, quantity: true, unitCost: true, purchase: { select: { id: true, date: true, currency: true, exchangeRate: true, notes: true, supplier: { select: { name: true } }, createdBy: { select: { name: true } } } } },
    }),
    prisma.declarerDispatchLine.findMany({
      where: { productId, dispatch: { status: "approved" } }, take: SOURCE_CAP,
      select: { id: true, quantity: true, dispatch: { select: { seq: true, date: true, notes: true, declarer: { select: { name: true } }, createdBy: { select: { name: true } } } } },
    }),
    prisma.customerSaleLine.findMany({
      where: { productId, sale: { voidedAt: null, stockAccounted: true } }, take: SOURCE_CAP,
      select: { id: true, quantity: true, sale: { select: { seq: true, date: true, customer: { select: { name: true } }, createdBy: { select: { name: true } } } } },
    }),
    centralId ? prisma.distributionLine.findMany({
      where: { productId, distribution: { warehouseBranchId: centralId, status: { in: ["approved", "completed"] } } }, take: SOURCE_CAP,
      select: { id: true, quantitySent: true, distribution: { select: { seq: true, date: true, note: true, createdBy: { select: { name: true } } } } },
    }) : Promise.resolve([]),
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
      id: m.id, date: m.date, label: m.type === "adjustment" ? "Stock Adjustment" : m.type === "receipt" ? "Goods Received (movement)" : m.type === "dispatch" ? "Goods Dispatched" : m.type === "settlement" ? "Goods Return (branch stock out)" : m.type,
      branchName: warehouseDisplayName(m.branch.name, m.branch.type), quantity: m.quantity, value: m.value, currency: m.currency, exchangeRate: m.exchangeRate,
      // fromName/toName are free-text snapshots taken at transaction-creation time (see
      // branchDispatchStockMovementData/branchSettlementStockMovementData in app/actions.ts) — no
      // live `type` survives to this point, so this is the one place that falls back to matching
      // the known internal literal name (see warehouseDisplayName's own comment).
      reference: [warehouseDisplayName(m.fromName), warehouseDisplayName(m.toName)].filter(Boolean).join(" → ") || "—", notes: m.note,
      recordedByName: m.goodsReceipt?.createdBy?.name ?? m.dispatch?.createdBy?.name ?? null,
    });
  }
  for (const l of settlementLines) {
    rows.push({
      id: `settlement-in-${l.id}`, date: l.settlement.date, label: "Goods Return (branch → Central Stock)",
      branchName: warehouseDisplayName(l.settlement.centralBranch?.name ?? "Central Stock", l.settlement.centralBranch?.type ?? "warehouse"),
      quantity: l.quantity, value: l.settlement.goodsAccounted ? l.lineTotal : null, currency: l.settlement.goodsAccounted ? l.settlement.currency : null, exchangeRate: l.settlement.exchangeRate,
      reference: `${branchGoodsSettlementNumber(l.settlement.seq)} · ${l.settlement.branch.name} → ${warehouseDisplayName(l.settlement.centralBranch?.name ?? "Central Stock", l.settlement.centralBranch?.type ?? "warehouse")}`,
      notes: l.settlement.notes, recordedByName: l.settlement.createdBy?.name ?? null,
    });
  }
  const centralForHistory = await getCentralBranch();
  for (const l of supplierSettlementLines) {
    rows.push({
      id: `supplier-settlement-out-${l.id}`, date: l.settlement.date, label: "Supplier Goods Settlement (Central Stock out)",
      branchName: warehouseDisplayName(centralForHistory?.name ?? "Central Stock", "warehouse"),
      quantity: -l.quantity, value: l.lineTotal, currency: l.settlement.currency, exchangeRate: l.settlement.exchangeRate,
      reference: `${goodsSettlementNumber(l.settlement.seq)} · ${l.settlement.supplier.name}`,
      notes: l.settlement.notes, recordedByName: l.settlement.createdBy?.name ?? null,
    });
  }
  for (const c of priceChanges) {
    const cur = c.currency as "CDF" | "USD";
    rows.push({
      id: `price-change-${c.id}`, date: c.date, label: "Set New Price",
      branchName: c.declarerId ? `Declarer — ${c.declarer?.name ?? "—"}` : warehouseDisplayName(centralForHistory?.name ?? "Central Stock", "warehouse"),
      // Nothing moved: quantity 0; the price itself is NOT a line value (value null), so no total
      // can ever pick it up. Reference carries the readable event; rate = the one captured at the time.
      quantity: 0, value: null, currency: cur, exchangeRate: c.exchangeRate,
      reference: `${unitMoney(c.previousUnitCost, cur)} → ${unitMoney(c.unitCost, cur)} · ${fmt(c.quantity)} on hand`,
      notes: c.notes, recordedByName: c.createdBy?.name ?? null,
      priceChange: { previousUnitCost: c.previousUnitCost, unitCost: c.unitCost, currency: c.currency, quantity: c.quantity, pool: c.declarerId ? "declarer" : "central" },
    });
  }
  // ---- Central Stock ledger (2026-11-17): one centralDelta per row that really moves Central ----
  // Same inclusion gates as getWarehouseStockMaps; anything else (pending / voided / branch-only /
  // price event) keeps no delta and therefore no balance.
  const UNKNOWN = "Unknown Source";
  const isCentral = (branchId: string | null) => !!centralId && branchId === centralId;
  const tag = (id: string, delta: number, label: string) => { const r = rows.find((x) => x.id === id); if (r) { r.centralDelta = delta; r.source = label; } };
  tag("opening", product.openingQuantity, "Opening Stock — Opening Quantity");
  for (const r of receipts) if (isCentral(r.branchId) && (r.goodsReceiptId == null || r.goodsReceipt?.status === "approved")) tag(r.id, r.quantity, `Goods Received — ${r.supplier?.trim() || UNKNOWN}`);
  for (const m of movements) {
    if (!isCentral(m.branchId)) continue;
    if (m.type === "adjustment") tag(m.id, m.quantity, `Stock Adjustment${m.note?.trim() ? ` — ${m.note.trim()}` : ""}`);
    else if (m.type === "dispatch" && m.dispatchId && m.dispatch?.status === "approved") tag(m.id, m.quantity, `Goods Dispatched${m.toName ? ` — ${warehouseDisplayName(m.toName)}` : ""}`);
  }
  // Records that exist but do NOT move Central Stock yet (pending / unapproved) stay visible, plainly labelled, with no balance.
  for (const r of receipts) if (r.goodsReceiptId != null && r.goodsReceipt?.status !== "approved") { const x = rows.find((y) => y.id === r.id); if (x) x.label = `${x.label} (${r.goodsReceipt?.status ?? "pending"} — not counted)`; }
  for (const m of movements) if (m.type === "dispatch" && m.dispatchId && m.dispatch?.status !== "approved") { const x = rows.find((y) => y.id === m.id); if (x) x.label = `${x.label}${m.toName ? ` — ${warehouseDisplayName(m.toName)}` : ""} (${m.dispatch?.status ?? "pending"} — not counted)`; }
  for (const l of settlementLines) tag(`settlement-in-${l.id}`, l.quantity, `Branch Return — ${l.settlement.branch.name}`);
  for (const l of supplierSettlementLines) tag(`supplier-settlement-out-${l.id}`, -l.quantity, `Supplier Settlement — ${l.settlement.supplier.name}`);
  const centralName = warehouseDisplayName(centralBranchRow?.name ?? "Central Stock", "warehouse");
  for (const l of purchaseLines) rows.push({
    id: `purchase-in-${l.id}`, date: l.purchase.date, label: "Supplier Purchase (supplier → Central Stock)", branchName: centralName, quantity: l.quantity,
    value: l.unitCost * l.quantity, currency: l.purchase.currency, exchangeRate: l.purchase.exchangeRate ?? null, reference: l.purchase.supplier.name, notes: l.purchase.notes,
    recordedByName: l.purchase.createdBy?.name ?? null, centralDelta: l.quantity, source: `Supplier Purchase — ${l.purchase.supplier.name}`,
  });
  for (const l of declarerLines) rows.push({
    id: `declarer-in-${l.id}`, date: l.dispatch.date, label: "Declarer Dispatch (Declarer → Central Stock)", branchName: centralName, quantity: l.quantity,
    value: null, currency: null, exchangeRate: null, reference: `DD-${l.dispatch.seq} · ${l.dispatch.declarer.name}`, notes: l.dispatch.notes,
    recordedByName: l.dispatch.createdBy?.name ?? null, centralDelta: l.quantity, source: `Declarer Transfer — ${l.dispatch.declarer.name}`,
  });
  for (const l of saleLines) rows.push({
    id: `sale-out-${l.id}`, date: l.sale.date, label: "Customer Sale (Central Stock out)", branchName: centralName, quantity: -l.quantity,
    value: null, currency: null, exchangeRate: null, reference: `Sale ${l.sale.seq} · ${l.sale.customer.name}`, notes: "",
    recordedByName: l.sale.createdBy?.name ?? null, centralDelta: -l.quantity, source: `Customer Sale — ${l.sale.customer.name}`,
  });
  for (const l of distributionLines) rows.push({
    id: `distribution-out-${l.id}`, date: l.distribution.date, label: "Product Distribution (Central Stock out)", branchName: centralName, quantity: -l.quantitySent,
    value: null, currency: null, exchangeRate: null, reference: `Distribution ${l.distribution.seq}`, notes: l.distribution.note,
    recordedByName: l.distribution.createdBy?.name ?? null, centralDelta: -l.quantitySent, source: "Distribution",
  });
  // Chronological running balance: Opening Quantity first, then by date; on the same instant
  // receipts before issues, ties by id — deterministic, so a reload never reorders a balance.
  const ledger = rows.filter((r) => r.centralDelta !== undefined).sort((a, b) => (a.id === "opening" ? -1 : b.id === "opening" ? 1 : 0) || a.date.getTime() - b.date.getTime() || (b.centralDelta! > 0 ? 1 : 0) - (a.centralDelta! > 0 ? 1 : 0) || (a.id < b.id ? -1 : 1));
  let running = 0;
  for (const r of ledger) { running += r.centralDelta!; r.balance = Math.round(running * 1e9) / 1e9; r.received = r.centralDelta! > 0 ? r.centralDelta! : null; r.dispatched = r.centralDelta! < 0 ? -r.centralDelta! : null; }
  // Newest first for display; same-instant rows keep their ledger order reversed so the top row's balance is the current figure.
  const order = new Map(ledger.map((r, i) => [r.id, i]));
  // The Opening Quantity is the starting figure (never a dated event), so it always sits at the bottom of the newest-first list.
  const when = (r: ProductTransactionRow) => (r.id === "opening" ? -Infinity : r.date.getTime());
  rows.sort((a, b) => (when(b) === when(a) ? 0 : when(b) > when(a) ? 1 : -1) || (order.get(b.id) ?? -1) - (order.get(a.id) ?? -1));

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
  // 2026-11-17: the Opening Quantity belongs to the ONE Central Branch (the first active warehouse — the same branch getCentralBranch / centralStockQuantity use), so the breakdown line, the
  // total and the history ledger's latest balance are the same figure: movements + opening. With no warehouse configured the opening still counts in the total, as before.
  const warehouseBreakdown = warehouses.map((w, i) => ({ branchId: w.id, branchName: warehouseDisplayName(w.name, "warehouse"), available: (warehouseMaps.get(w.id)?.get(productId) ?? 0) + (i === 0 ? openingQuantity : 0) }));
  const totalWarehouseQty = warehouseBreakdown.reduce((a, w) => a + w.available, 0) + (warehouses.length === 0 ? openingQuantity : 0);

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
  const tz = await getConfiguredTimezone(); // receivedAt is an instant — its day is read in the business timezone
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
    receivedAt: r.receivedAt ? businessDateOfInstant(r.receivedAt, tz) : null,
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
