import "server-only";
import { prisma } from "./db";
import { getSuppliersWithBalances, getBranchesWithGoodsBalances } from "./metrics";
import { getSupplierStatement, getBranchStatement } from "./statementReport";

// Admin-only, read-only diagnostic sweep — every check here only ever SELECTs; nothing it finds
// is auto-corrected. Each check independently re-derives a fact the app already relies on
// elsewhere (a balance, a foreign key, a currency) and compares it against what's actually
// stored/displayed, so a real drift between them surfaces here even if its root cause is a bug
// in a shared function this file itself also happens to call (e.g. a reconciliation check calls
// the SAME getSuppliersWithBalances the rest of the app uses — this catches that function
// disagreeing with a fresh statement build, not just user data being wrong).
export type HealthCheckStatus = "pass" | "warning" | "fail";
export type HealthCheckResult = { name: string; status: HealthCheckStatus; detail: string; issues: string[] };

const FAR_PAST = new Date("2000-01-01");
const FAR_FUTURE = new Date("2100-01-01");
const RECON_TOLERANCE = 0.01; // absorbs sub-cent float noise (see lib/calc.ts), not real drift

async function checkSupplierReconciliation(): Promise<HealthCheckResult> {
  const suppliers = await getSuppliersWithBalances();
  const issues: string[] = [];
  for (const s of suppliers) {
    const stmt = await getSupplierStatement({ supplierId: s.id, from: FAR_PAST, to: FAR_FUTURE });
    if (!stmt) continue;
    for (const cur of stmt.statements) {
      const canonical = cur.currency === "CDF" ? s.balanceCdf : s.balanceUsd;
      if (Math.abs(cur.closingBalance - canonical) > RECON_TOLERANCE) {
        issues.push(`${s.name} (${cur.currency}): balance=${canonical.toLocaleString()} statement=${cur.closingBalance.toLocaleString()} diff=${(cur.closingBalance - canonical).toLocaleString()}`);
      }
    }
  }
  return {
    name: "Supplier Reconciliation", status: issues.length ? "warning" : "pass",
    detail: issues.length ? `${issues.length} mismatch(es) found` : `All ${suppliers.length} suppliers reconcile`, issues,
  };
}

async function checkBranchReconciliation(): Promise<HealthCheckResult> {
  const branches = await getBranchesWithGoodsBalances();
  const issues: string[] = [];
  for (const b of branches) {
    const stmt = await getBranchStatement({ branchId: b.id, from: FAR_PAST, to: FAR_FUTURE });
    if (!stmt) continue;
    for (const cur of stmt.statements) {
      const canonical = cur.currency === "CDF" ? b.balanceCdf : b.balanceUsd;
      if (Math.abs(cur.closingBalance - canonical) > RECON_TOLERANCE) {
        issues.push(`${b.name} (${cur.currency}): balance=${canonical.toLocaleString()} statement=${cur.closingBalance.toLocaleString()} diff=${(cur.closingBalance - canonical).toLocaleString()}`);
      }
    }
  }
  return {
    name: "Branch Reconciliation", status: issues.length ? "warning" : "pass",
    detail: issues.length ? `${issues.length} mismatch(es) found` : `All ${branches.length} branches reconcile`, issues,
  };
}

// Foreign keys are real Postgres constraints here (Cascade/SetNull/Restrict — see schema.prisma),
// so an orphan should be structurally impossible; this exists as a defense-in-depth tripwire in
// case of any out-of-band DB edit, not because the app can normally produce one.
async function checkDatabaseIntegrity(): Promise<HealthCheckResult> {
  const [settlementLines, dispatchLines, purchaseLines] = await Promise.all([
    prisma.supplierGoodsSettlementLine.findMany({ select: { id: true, settlementId: true }, take: 5000 }),
    prisma.branchGoodsDispatchLine.findMany({ select: { id: true, dispatchId: true }, take: 5000 }),
    prisma.supplierPurchaseLine.findMany({ select: { id: true, purchaseId: true }, take: 5000 }),
  ]);
  const [settlementIds, dispatchIds, purchaseIds] = await Promise.all([
    prisma.supplierGoodsSettlement.findMany({ select: { id: true } }).then((r) => new Set(r.map((x) => x.id))),
    prisma.branchGoodsDispatch.findMany({ select: { id: true } }).then((r) => new Set(r.map((x) => x.id))),
    prisma.supplierPurchase.findMany({ select: { id: true } }).then((r) => new Set(r.map((x) => x.id))),
  ]);
  const issues: string[] = [];
  for (const l of settlementLines) if (!settlementIds.has(l.settlementId)) issues.push(`SupplierGoodsSettlementLine ${l.id} references missing settlement ${l.settlementId}`);
  for (const l of dispatchLines) if (!dispatchIds.has(l.dispatchId)) issues.push(`BranchGoodsDispatchLine ${l.id} references missing dispatch ${l.dispatchId}`);
  for (const l of purchaseLines) if (!purchaseIds.has(l.purchaseId)) issues.push(`SupplierPurchaseLine ${l.id} references missing purchase ${l.purchaseId}`);
  return {
    name: "Database Integrity", status: issues.length ? "fail" : "pass",
    detail: issues.length ? `${issues.length} orphaned row(s) found` : "No orphaned line items found", issues,
  };
}

async function checkCurrencySeparation(): Promise<HealthCheckResult> {
  const [purchases, payments, settlements, dispatches, branchPayments] = await Promise.all([
    prisma.supplierPurchase.count({ where: { NOT: { currency: { in: ["CDF", "USD"] } } } }),
    prisma.supplierPayment.count({ where: { NOT: { usdSettlesCdf: true }, AND: [{ amountCdf: { not: 0 } }, { amountUsd: { not: 0 } }] } }),
    prisma.supplierGoodsSettlement.count({ where: { NOT: { currency: { in: ["CDF", "USD"] } } } }),
    prisma.branchGoodsDispatch.count({ where: { NOT: { currency: { in: ["CDF", "USD"] } } } }),
    prisma.branchPayment.count({ where: { AND: [{ amountCdf: { not: 0 } }, { amountUsd: { not: 0 } }] } }),
  ]);
  const issues: string[] = [];
  if (purchases) issues.push(`${purchases} SupplierPurchase row(s) with a currency other than CDF/USD`);
  if (settlements) issues.push(`${settlements} SupplierGoodsSettlement row(s) with a currency other than CDF/USD`);
  if (dispatches) issues.push(`${dispatches} BranchGoodsDispatch row(s) with a currency other than CDF/USD`);
  // A payment with both amountCdf and amountUsd nonzero is only ever valid when usdSettlesCdf
  // explicitly marks it as one deliberate mixed-currency settlement (see SupplierPayment schema
  // comment) — filtered out above; anything left over here is two currencies silently combined
  // into one row outside that one sanctioned path.
  if (payments) issues.push(`${payments} SupplierPayment row(s) mix CDF and USD amounts outside the sanctioned usdSettlesCdf path`);
  if (branchPayments) issues.push(`${branchPayments} BranchPayment row(s) carry both CDF and USD amounts in one row`);
  return {
    name: "Currency Separation", status: issues.length ? "fail" : "pass",
    detail: issues.length ? `${issues.length} issue(s) found` : "CDF and USD amounts are never combined", issues,
  };
}

// Same exact-match heuristic as the create-time duplicate guards (see DUPLICATE_SUBMIT_WINDOW_MS
// in app/actions.ts), run here as a wider-window sweep over EXISTING data — catches anything
// that slipped through before those guards existed, or a race the guard itself didn't close.
async function checkDuplicateTransactions(): Promise<HealthCheckResult> {
  const windowMs = 60_000;
  const issues: string[] = [];

  const payments = await prisma.supplierPayment.findMany({
    select: { id: true, supplierId: true, date: true, amountCdf: true, amountUsd: true, createdAt: true, supplier: { select: { name: true } } },
    orderBy: [{ supplierId: "asc" }, { createdAt: "asc" }],
  });
  for (let i = 1; i < payments.length; i++) {
    const a = payments[i - 1], b = payments[i];
    if (a.supplierId === b.supplierId && a.date.getTime() === b.date.getTime() && a.amountCdf === b.amountCdf && a.amountUsd === b.amountUsd
      && b.createdAt.getTime() - a.createdAt.getTime() < windowMs) {
      issues.push(`SupplierPayment: ${b.supplier.name} — two identical payments ${((b.createdAt.getTime() - a.createdAt.getTime()) / 1000).toFixed(1)}s apart`);
    }
  }

  const settlements = await prisma.supplierGoodsSettlement.findMany({
    select: { id: true, supplierId: true, date: true, totalValue: true, currency: true, createdAt: true, supplier: { select: { name: true } } },
    orderBy: [{ supplierId: "asc" }, { createdAt: "asc" }],
  });
  for (let i = 1; i < settlements.length; i++) {
    const a = settlements[i - 1], b = settlements[i];
    if (a.supplierId === b.supplierId && a.date.getTime() === b.date.getTime() && a.totalValue === b.totalValue && a.currency === b.currency
      && b.createdAt.getTime() - a.createdAt.getTime() < windowMs) {
      issues.push(`SupplierGoodsSettlement: ${b.supplier.name} — two identical settlements ${((b.createdAt.getTime() - a.createdAt.getTime()) / 1000).toFixed(1)}s apart`);
    }
  }

  return {
    name: "Duplicate Transactions", status: issues.length ? "warning" : "pass",
    detail: issues.length ? `${issues.length} likely duplicate pair(s) found` : "No likely duplicate submissions found", issues,
  };
}

export async function runSystemHealthCheck(): Promise<HealthCheckResult[]> {
  return Promise.all([
    checkDatabaseIntegrity(),
    checkSupplierReconciliation(),
    checkBranchReconciliation(),
    checkCurrencySeparation(),
    checkDuplicateTransactions(),
  ]);
}
