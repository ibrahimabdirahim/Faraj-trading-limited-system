import "server-only";
// Faraj AI — TODAY_SUMMARY: a deterministic, database-only business summary for "today" that
// works with ZERO dependency on an external AI provider (see lib/ai.ts's client()/API-key gate,
// which every other Faraj AI answer requires but this one deliberately never touches). Built
// entirely from the SAME canonical functions every other Faraj OS screen and the rest of Faraj AI
// already use (getBusinessContext, foldBranchGoodsBalance/foldOpeningBalance via their own
// existing wrappers, applyCurrencySettlementDirection, getProductStockLevels/computeStockStatus)
// — nothing here re-derives a financial or inventory formula; the handful of raw Prisma queries
// below (purchases/goods-received/dispatches/branch-payments/declarations/adjustments dated
// today) exist only because no "today activity" query for these existed anywhere yet, not
// because an existing one was bypassed.
//
// Permission filtering mirrors lib/aiContext.ts's own "by construction, not by hiding fields
// after the fact" rule: a section here is only ever fetched when the SAME permission that already
// gates the equivalent BusinessContext section (suppliers/finance/inventory) is present — derived
// directly from the already-permission-filtered BusinessContext passed in, never re-checked
// separately, so this can never disagree with what the caller was actually authorized to see this
// turn.
import { prisma } from "./db";
import { resolveDateRange } from "./metrics";
import { type BusinessContext } from "./aiContext";
import { type BranchAccess } from "./branchAccess";
import { applyCurrencySettlementDirection } from "./currencySettlementMath";
import { getCurrentExchangeRate } from "./currencySettlement";
import { getProductStockLevels } from "./distribution";
import { fmt, money, fmtQty } from "./format";

export type TodaySummaryData = {
  dateLabel: string;
  context: BusinessContext;
  // Today's company-wide rate (lib/currencySettlement.ts) — used ONLY to rank "largest"/"top"
  // items below when both CDF and USD figures are present (never to recalculate a stored
  // historical amount, and never shown as a blended total — every printed figure stays
  // currency-separated). null when no rate has ever been recorded; ranking then degrades to
  // comparing CDF alone (see formatTodaySummary's own comment) rather than fabricating one.
  currentRate: number | null;
  // null = caller isn't authorized for this section at all (never rendered) — distinct from an
  // authorized section with genuinely zero activity today (rendered as "none today").
  purchases: null | {
    count: number; totalCdf: number; totalUsd: number;
    supplierNames: string[];
    largest: { supplierName: string; amount: number; currency: "CDF" | "USD"; productNames: string[] }[];
  };
  goodsReceived: null | {
    count: number;
    items: { productName: string; quantity: number; supplierName: string | null; status: string | null }[];
  };
  dispatches: null | {
    count: number; totalCdf: number; totalUsd: number;
    branchNames: string[];
    items: { productName: string; quantity: number; branchName: string; currency: "CDF" | "USD"; value: number }[];
  };
  branchStockMovement: { branchName: string; productName: string; quantity: number }[];
  branchPayments: null | {
    count: number; totalCdf: number; totalUsd: number;
    largest: { branchName: string; cdf: number; usd: number }[];
  };
  declarations: null | {
    count: number; totalCdf: number; totalUsd: number;
    items: { declarationNumber: string; supplierName: string; amount: number; currency: "CDF" | "USD" }[];
  };
  stockAdjustments: null | {
    count: number;
    items: { productName: string | null; branchName: string; quantity: number; note: string }[];
  };
  centralStock: null | {
    totalUnits: number;
    anyThresholdConfigured: boolean;
    lowStockItems: { productName: string; centralStock: number; minimumStock: number }[];
  };
};

function isCdf(currency: string): currency is "CDF" { return currency === "CDF"; }

// Ranking-only CDF-equivalent (2026-09-09) — never adds raw CDF+USD numbers together (that
// silently treats 1 CDF as worth the same as $1, producing a nonsensical order). Converts USD
// into CDF via the rate passed in (today's own rate, appropriate here — this only ever ranks
// "today"'s own live figures against each other, never recalculates a stored historical
// transaction) purely to order a list; every printed figure stays currency-separated, never
// blended into a total. Degrades to ranking by CDF alone when no rate has ever been recorded
// (applyCurrencySettlementDirection's own "both" formula already does this — no cross term
// without a rate — never fabricates one).
function cdfMagnitude(cdf: number, usd: number, rate: number | null): number {
  return applyCurrencySettlementDirection(cdf, usd, "both", rate).cdf;
}

export async function getTodaySummaryData(context: BusinessContext, access: BranchAccess, canViewProducts: boolean): Promise<TodaySummaryData> {
  const { from, to } = resolveDateRange("today");
  const dateLabel = from.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const branchIds = access.allBranches ? undefined : access.branchIds;

  const canViewSuppliers = context.suppliers !== null;
  const canViewFinance = context.branches !== null;
  const canViewInventory = context.inventory !== null;

  const [purchases, goodsReceived, dispatchRows, branchPaymentRows, declarations, adjustments, stockLevels, currentRate] = await Promise.all([
    canViewSuppliers
      ? prisma.supplierPurchase.findMany({
          where: { date: { gte: from, lt: to }, voidedAt: null },
          select: { totalAmount: true, currency: true, supplier: { select: { name: true } }, lines: { select: { productName: true } } },
        })
      : Promise.resolve([]),
    canViewSuppliers
      ? prisma.stockReceipt.findMany({
          where: { date: { gte: from, lt: to } },
          select: {
            quantity: true, product: { select: { name: true } },
            goodsReceipt: { select: { status: true, supplier: { select: { name: true } } } },
          },
        })
      : Promise.resolve([]),
    canViewFinance
      ? prisma.branchGoodsDispatch.findMany({
          where: { date: { gte: from, lt: to }, status: "approved", ...(branchIds ? { branchId: { in: branchIds } } : {}) },
          select: {
            currency: true, totalValue: true, exchangeRate: true,
            branch: { select: { name: true } },
            lines: { select: { productName: true, quantity: true } },
          },
        })
      : Promise.resolve([]),
    canViewFinance
      ? prisma.branchPayment.findMany({
          where: { date: { gte: from, lt: to }, status: "approved", ...(branchIds ? { branchId: { in: branchIds } } : {}) },
          select: { amountCdf: true, amountUsd: true, branch: { select: { name: true } } },
        })
      : Promise.resolve([]),
    canViewSuppliers
      ? prisma.declaration.findMany({
          where: { date: { gte: from, lt: to } },
          select: { declarationNumber: true, totalAmount: true, currency: true, supplier: { select: { name: true } } },
        })
      : Promise.resolve([]),
    canViewInventory
      ? prisma.stockMovement.findMany({
          where: { type: "adjustment", date: { gte: from, lt: to }, ...(branchIds ? { branchId: { in: branchIds } } : {}) },
          select: { quantity: true, note: true, product: { select: { name: true } }, branch: { select: { name: true } } },
        })
      : Promise.resolve([]),
    canViewInventory && canViewProducts ? getProductStockLevels() : Promise.resolve(null),
    canViewFinance ? getCurrentExchangeRate().then((r) => r?.rate ?? null) : Promise.resolve(null),
  ]);

  const purchasesOut = canViewSuppliers ? (() => {
    const totalCdf = purchases.filter((p) => p.currency === "CDF").reduce((a, p) => a + p.totalAmount, 0);
    const totalUsd = purchases.filter((p) => p.currency === "USD").reduce((a, p) => a + p.totalAmount, 0);
    const supplierNames = [...new Set(purchases.map((p) => p.supplier.name))];
    // Ranks by CDF-equivalent (cdfMagnitude), never by raw totalAmount — a purchase can be
    // either currency, and comparing raw numbers across currencies is exactly the "add CDF and
    // USD together" mistake this file's own cdfMagnitude helper exists to avoid.
    const largest = [...purchases].sort((a, b) => cdfMagnitude(isCdf(b.currency) ? b.totalAmount : 0, isCdf(b.currency) ? 0 : b.totalAmount, currentRate) - cdfMagnitude(isCdf(a.currency) ? a.totalAmount : 0, isCdf(a.currency) ? 0 : a.totalAmount, currentRate)).slice(0, 3)
      .map((p) => ({ supplierName: p.supplier.name, amount: p.totalAmount, currency: (isCdf(p.currency) ? "CDF" : "USD") as "CDF" | "USD", productNames: p.lines.map((l) => l.productName) }));
    return { count: purchases.length, totalCdf, totalUsd, supplierNames, largest };
  })() : null;

  const goodsReceivedOut = canViewSuppliers ? {
    count: goodsReceived.length,
    items: goodsReceived.map((r) => ({ productName: r.product.name, quantity: r.quantity, supplierName: r.goodsReceipt?.supplier.name ?? null, status: r.goodsReceipt?.status ?? null })),
  } : null;

  const dispatchesOut = canViewFinance ? (() => {
    let totalCdf = 0, totalUsd = 0;
    const items: { productName: string; quantity: number; branchName: string; currency: "CDF" | "USD"; value: number }[] = [];
    const movementKey = new Map<string, { branchName: string; productName: string; quantity: number }>();
    for (const d of dispatchRows) {
      const applied = applyCurrencySettlementDirection(d.currency === "CDF" ? d.totalValue : 0, d.currency === "USD" ? d.totalValue : 0, "both", d.exchangeRate);
      totalCdf += applied.cdf; totalUsd += applied.usd;
      for (const l of d.lines) {
        items.push({ productName: l.productName, quantity: l.quantity, branchName: d.branch.name, currency: d.currency === "USD" ? "USD" : "CDF", value: d.totalValue });
        const key = `${d.branch.name}::${l.productName}`;
        const existing = movementKey.get(key);
        movementKey.set(key, { branchName: d.branch.name, productName: l.productName, quantity: (existing?.quantity ?? 0) + l.quantity });
      }
    }
    return {
      count: dispatchRows.length, totalCdf, totalUsd,
      branchNames: [...new Set(dispatchRows.map((d) => d.branch.name))],
      items,
      _movement: [...movementKey.values()],
    };
  })() : null;

  const branchPaymentsOut = canViewFinance ? {
    count: branchPaymentRows.length,
    totalCdf: branchPaymentRows.reduce((a, p) => a + p.amountCdf, 0),
    totalUsd: branchPaymentRows.reduce((a, p) => a + p.amountUsd, 0),
    largest: [...branchPaymentRows].sort((a, b) => cdfMagnitude(b.amountCdf, b.amountUsd, currentRate) - cdfMagnitude(a.amountCdf, a.amountUsd, currentRate)).slice(0, 3)
      .map((p) => ({ branchName: p.branch.name, cdf: p.amountCdf, usd: p.amountUsd })),
  } : null;

  const declarationsOut = canViewSuppliers ? {
    count: declarations.length,
    totalCdf: declarations.filter((d) => d.currency === "CDF").reduce((a, d) => a + d.totalAmount, 0),
    totalUsd: declarations.filter((d) => d.currency === "USD").reduce((a, d) => a + d.totalAmount, 0),
    items: declarations.map((d) => ({ declarationNumber: d.declarationNumber, supplierName: d.supplier.name, amount: d.totalAmount, currency: (isCdf(d.currency) ? "CDF" : "USD") as "CDF" | "USD" })),
  } : null;

  const adjustmentsOut = canViewInventory ? {
    count: adjustments.length,
    items: adjustments.map((a) => ({ productName: a.product?.name ?? null, branchName: a.branch.name, quantity: a.quantity, note: a.note })),
  } : null;

  const centralStockOut = stockLevels ? {
    totalUnits: context.inventory?.warehouseStockTotal ?? stockLevels.reduce((a, p) => a + p.centralStock, 0),
    anyThresholdConfigured: stockLevels.some((p) => p.minimumStock > 0),
    lowStockItems: stockLevels.filter((p) => p.status !== "Normal").map((p) => ({ productName: p.productName, centralStock: p.centralStock, minimumStock: p.minimumStock })),
  } : null;

  return {
    dateLabel,
    context,
    currentRate,
    purchases: purchasesOut,
    goodsReceived: goodsReceivedOut,
    dispatches: dispatchesOut ? { count: dispatchesOut.count, totalCdf: dispatchesOut.totalCdf, totalUsd: dispatchesOut.totalUsd, branchNames: dispatchesOut.branchNames, items: dispatchesOut.items } : null,
    branchStockMovement: dispatchesOut?._movement ?? [],
    branchPayments: branchPaymentsOut,
    declarations: declarationsOut,
    stockAdjustments: adjustmentsOut,
    centralStock: centralStockOut,
  };
}

function line(label: string, value: string): string { return `- ${label}: ${value}`; }

// Pure, deterministic markdown formatter — no AI call, no network, no randomness. Given the SAME
// TodaySummaryData twice, produces byte-identical output; every number printed here traces
// directly back to a field on `data`, never invented or estimated.
export function formatTodaySummary(data: TodaySummaryData): string {
  const { context } = data;
  const out: string[] = [];
  out.push(`# 📊 Faraj OS — Today's Summary`);
  out.push(`**${data.dateLabel}**`);
  out.push("");

  if (context.cash) {
    const reportsNote = context.branches ? `${context.branches.rows.filter((r) => r.reportsSubmitted > 0).length}/${context.branches.totalBranches} branches` : "—";
    out.push(`## 💰 Cash Collected`);
    out.push(line("CDF", fmt(context.cash.collectedCdf)));
    out.push(line("USD", `$${fmt(context.cash.collectedUsd, 2)}`));
    out.push(line("Reports submitted", reportsNote));
    if (context.branches) {
      const submitted = context.branches.rows.filter((r) => r.reportsSubmitted > 0);
      const missing = context.branches.rows.filter((r) => r.reportsSubmitted === 0).map((r) => r.name);
      if (submitted.length) {
        const top = [...submitted].sort((a, b) => cdfMagnitude(b.revenueCdf, b.revenueUsd, data.currentRate) - cdfMagnitude(a.revenueCdf, a.revenueUsd, data.currentRate))[0];
        const bottom = submitted.length > 1 ? [...submitted].sort((a, b) => cdfMagnitude(a.revenueCdf, a.revenueUsd, data.currentRate) - cdfMagnitude(b.revenueCdf, b.revenueUsd, data.currentRate))[0] : null;
        out.push(line("Highest collecting branch", `${top.name} (${fmt(top.revenueCdf)} CDF / $${fmt(top.revenueUsd, 2)})`));
        if (bottom && bottom.name !== top.name) out.push(line("Lowest collecting branch", `${bottom.name} (${fmt(bottom.revenueCdf)} CDF / $${fmt(bottom.revenueUsd, 2)})`));
      }
      if (missing.length) out.push(line("Not yet submitted", missing.join(", ")));
    }
    out.push("");
  }

  if (context.expenses) {
    out.push(`## 💸 Expenses`);
    out.push(line("CDF", fmt(context.expenses.totalCdf)));
    out.push(line("USD", `$${fmt(context.expenses.totalUsd, 2)}`));
    if (context.expenses.byCategory.length) out.push(line("Categories", context.expenses.byCategory.map((c) => c.categoryName).join(", ")));
    out.push("");
  }

  if (data.purchases) {
    out.push(`## 📦 Purchases`);
    if (data.purchases.count === 0) {
      out.push("No purchases recorded today.");
    } else {
      out.push(line("Purchases", String(data.purchases.count)));
      if (data.purchases.totalCdf) out.push(line("CDF", fmt(data.purchases.totalCdf)));
      if (data.purchases.totalUsd) out.push(line("USD", `$${fmt(data.purchases.totalUsd, 2)}`));
      out.push(line("Suppliers", data.purchases.supplierNames.join(", ")));
    }
    out.push("");
  }

  if (data.goodsReceived) {
    out.push(`## 📥 Goods Received`);
    if (data.goodsReceived.count === 0) {
      out.push("No goods received recorded today.");
    } else {
      out.push(line("Receipts", String(data.goodsReceived.count)));
      for (const it of data.goodsReceived.items.slice(0, 6)) {
        out.push(`- ${it.productName}: ${fmtQty(it.quantity)}${it.supplierName ? ` (${it.supplierName})` : ""}${it.status ? ` — ${it.status}` : ""}`);
      }
    }
    out.push("");
  }

  if (data.dispatches) {
    out.push(`## 🚚 Goods Dispatched`);
    if (data.dispatches.count === 0) {
      out.push("No dispatches recorded today.");
    } else {
      out.push(line("Dispatches", String(data.dispatches.count)));
      if (data.dispatches.totalCdf) out.push(line("CDF", fmt(data.dispatches.totalCdf)));
      if (data.dispatches.totalUsd) out.push(line("USD", `$${fmt(data.dispatches.totalUsd, 2)}`));
      out.push(line("Branches", data.dispatches.branchNames.join(", ")));
    }
    out.push("");
  }

  if (data.centralStock) {
    out.push(`## 🏭 Central Stock`);
    out.push(line("Total units in stock", fmt(data.centralStock.totalUnits)));
    if (!data.centralStock.anyThresholdConfigured) {
      out.push("No reorder levels are configured, so low-stock status cannot be determined yet.");
    } else if (data.centralStock.lowStockItems.length === 0) {
      out.push("No products are below their configured reorder level.");
    } else {
      for (const it of data.centralStock.lowStockItems.slice(0, 6)) out.push(`- ${it.productName}: ${fmt(it.centralStock)} on hand (reorder level ${fmt(it.minimumStock)})`);
    }
    out.push("");
  }

  if (data.branchStockMovement.length) {
    out.push(`## 🏪 Branch Stock`);
    for (const m of data.branchStockMovement.slice(0, 8)) out.push(`- ${m.branchName}: +${fmtQty(m.quantity)} ${m.productName}`);
    out.push("");
  }

  if (data.branchPayments) {
    out.push(`## 💵 Branch Payments`);
    if (data.branchPayments.count === 0) {
      out.push("No branch payments recorded today.");
    } else {
      out.push(line("Payments", String(data.branchPayments.count)));
      if (data.branchPayments.totalCdf) out.push(line("CDF", fmt(data.branchPayments.totalCdf)));
      if (data.branchPayments.totalUsd) out.push(line("USD", `$${fmt(data.branchPayments.totalUsd, 2)}`));
    }
    out.push("");
  }

  if (context.suppliers) {
    out.push(`## 🧾 Supplier Payments`);
    if (context.suppliers.paymentsThisPeriodCount === 0) {
      out.push("No supplier payments recorded today.");
    } else {
      out.push(line("Payments", String(context.suppliers.paymentsThisPeriodCount)));
      if (context.suppliers.paymentsThisPeriodCdf) out.push(line("CDF", fmt(context.suppliers.paymentsThisPeriodCdf)));
      if (context.suppliers.paymentsThisPeriodUsd) out.push(line("USD", `$${fmt(context.suppliers.paymentsThisPeriodUsd, 2)}`));
    }
    out.push("");
  }

  if (context.branches || context.suppliers) {
    out.push(`## 📊 Outstanding Balances`);
    if (context.branches) {
      out.push(`### Branches`);
      // Mutually exclusive by construction (never `||`-filtered into two buckets at once) — CDF
      // and USD are independent balances that can legitimately disagree in sign for the same
      // branch (e.g. CDF credit, USD debt), so "owing"/"credit" here means "has a negative
      // component and no positive one" / vice versa, with a genuine mix its own bucket, never
      // silently counted twice toward both.
      const owing = context.branches.rows.filter((r) => (r.goodsOutstandingCdf < 0 || r.goodsOutstandingUsd < 0) && r.goodsOutstandingCdf <= 0 && r.goodsOutstandingUsd <= 0);
      const credit = context.branches.rows.filter((r) => (r.goodsOutstandingCdf > 0 || r.goodsOutstandingUsd > 0) && r.goodsOutstandingCdf >= 0 && r.goodsOutstandingUsd >= 0);
      const settled = context.branches.rows.filter((r) => r.goodsOutstandingCdf === 0 && r.goodsOutstandingUsd === 0);
      const mixed = context.branches.rows.filter((r) => r.goodsOutstandingCdf < 0 && r.goodsOutstandingUsd > 0 || r.goodsOutstandingCdf > 0 && r.goodsOutstandingUsd < 0);
      // CDF-ascending (most owed first) — the same primary sort key getSupplierPaymentSummary's
      // own topOutstanding already uses (lib/metrics.ts), reused here rather than a new heuristic
      // that would have to invent a cross-currency ranking (CDF and USD are never added together).
      const worst = [...owing, ...mixed].sort((a, b) => a.goodsOutstandingCdf - b.goodsOutstandingCdf).slice(0, 5);
      for (const r of worst) out.push(`- ${r.name}: ${money(r.goodsOutstandingCdf, "CDF")} / ${money(r.goodsOutstandingUsd, "USD")}`);
      out.push(line("Branches owing Faraj", String(owing.length)));
      out.push(line("Branches with credit", String(credit.length)));
      out.push(line("Settled branches", String(settled.length)));
      if (mixed.length) out.push(line("Branches with a mixed CDF/USD position", String(mixed.length)));
    }
    if (context.suppliers) {
      out.push(`### Suppliers`);
      // topBalances is already the canonical, CDF-ascending top-5 (getSupplierPaymentSummary) —
      // printed in that given order, once each, never re-bucketed by sign (see the branches note
      // above for why a per-currency sign split can't safely collapse to one label per row).
      for (const s of context.suppliers.topBalances) out.push(`- ${s.name}: ${money(s.balanceCdf, "CDF")} / ${money(s.balanceUsd, "USD")}`);
    }
    out.push("");
  }

  const otherActivity: string[] = [];
  if (data.declarations && data.declarations.count > 0) {
    otherActivity.push(`**Declarations** — ${data.declarations.count} today: ${data.declarations.items.slice(0, 4).map((d) => `${d.declarationNumber} (${d.supplierName}, ${money(d.amount, d.currency)})`).join(", ")}`);
  } else if (data.declarations) {
    otherActivity.push("No declaration activity recorded today.");
  }
  if (data.stockAdjustments && data.stockAdjustments.count > 0) {
    otherActivity.push(`**Stock Adjustments** — ${data.stockAdjustments.count} today: ${data.stockAdjustments.items.slice(0, 4).map((a) => `${a.productName ?? "—"} ${a.quantity > 0 ? "+" : ""}${fmtQty(a.quantity)} @ ${a.branchName}`).join(", ")}`);
  }
  if (otherActivity.length) {
    out.push(`## 📋 Other Activity`);
    for (const a of otherActivity) out.push(`- ${a}`);
    out.push("");
  }

  const warnings: string[] = [];
  if (context.branches) {
    const bigOutstanding = context.branches.rows.filter((r) => r.goodsOutstandingCdf <= -5_000_000 || r.goodsOutstandingUsd <= -2000);
    for (const b of bigOutstanding.slice(0, 3)) warnings.push(`⚠️ ${b.name} has a significant outstanding balance: ${money(b.goodsOutstandingCdf, "CDF")} / ${money(b.goodsOutstandingUsd, "USD")}`);
    const missing = context.branches.rows.filter((r) => r.reportsSubmitted === 0);
    if (missing.length) warnings.push(`⚠️ ${missing.length} branch${missing.length === 1 ? " has" : "es have"} not submitted today's report: ${missing.map((r) => r.name).join(", ")}`);
  }
  if (context.suppliers) {
    const bigSupplierDebt = context.suppliers.topBalances.filter((s) => s.balanceCdf <= -5_000_000 || s.balanceUsd <= -2000);
    for (const s of bigSupplierDebt.slice(0, 3)) warnings.push(`⚠️ ${s.name} balance requires payment: ${money(s.balanceCdf, "CDF")} / ${money(s.balanceUsd, "USD")}`);
  }
  if (data.centralStock) {
    if (data.centralStock.totalUnits < 0) warnings.push(`⚠️ Central Stock total is negative (${fmt(data.centralStock.totalUnits)} units)`);
    if (!data.centralStock.anyThresholdConfigured) warnings.push(`⚠️ No reorder levels are configured — low-stock detection is unavailable until at least one product has one set.`);
    else if (data.centralStock.lowStockItems.length) warnings.push(`⚠️ ${data.centralStock.lowStockItems.length} product${data.centralStock.lowStockItems.length === 1 ? " is" : "s are"} below its configured reorder level.`);
  }
  if (context.expenses) {
    const largeExpense = context.expenses.totalCdf >= 5_000_000 || context.expenses.totalUsd >= 2000;
    if (largeExpense) warnings.push(`⚠️ Today's expenses are notably high: ${fmt(context.expenses.totalCdf)} CDF / $${fmt(context.expenses.totalUsd, 2)}`);
  }
  out.push(`## ⚠️ Attention Required`);
  out.push(warnings.length ? warnings.join("\n") : "No exceptions found in today's activity.");
  out.push("");

  const activityCount = (data.purchases?.count ?? 0) + (data.goodsReceived?.count ?? 0) + (data.dispatches?.count ?? 0) + (data.branchPayments?.count ?? 0) + (context.suppliers?.paymentsThisPeriodCount ?? 0);
  out.push(`## 🧠 Faraj AI Assessment`);
  if (warnings.length === 0 && activityCount === 0) {
    out.push("No recorded activity yet today.");
  } else if (warnings.length === 0) {
    out.push("Business activity today is normal — no major exceptions found.");
  } else {
    out.push(`Today's activity requires attention — ${warnings.length} item${warnings.length === 1 ? "" : "s"} flagged above.`);
  }

  return out.join("\n");
}
