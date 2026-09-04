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
// "unknown" (gray) is for a check that couldn't be meaningfully evaluated at all — distinct from
// "fail" (red, a real problem was found) and reserved for genuinely indeterminate cases, never
// used as a lazy default.
export type HealthCheckStatus = "pass" | "warning" | "fail" | "unknown";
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
    prisma.supplierPayment.count({ where: { NOT: { OR: [{ usdSettlesCdf: true }, { cdfSettlesUsd: true }] }, AND: [{ amountCdf: { not: 0 } }, { amountUsd: { not: 0 } }] } }),
    prisma.supplierGoodsSettlement.count({ where: { NOT: { currency: { in: ["CDF", "USD"] } } } }),
    prisma.branchGoodsDispatch.count({ where: { NOT: { currency: { in: ["CDF", "USD"] } } } }),
    prisma.branchPayment.count({ where: { settlementDirection: "none", AND: [{ amountCdf: { not: 0 } }, { amountUsd: { not: 0 } }] } }),
  ]);
  const issues: string[] = [];
  if (purchases) issues.push(`${purchases} SupplierPurchase row(s) with a currency other than CDF/USD`);
  if (settlements) issues.push(`${settlements} SupplierGoodsSettlement row(s) with a currency other than CDF/USD`);
  if (dispatches) issues.push(`${dispatches} BranchGoodsDispatch row(s) with a currency other than CDF/USD`);
  // A payment with both amountCdf and amountUsd nonzero is only ever valid when usdSettlesCdf or
  // cdfSettlesUsd explicitly marks it as one deliberate mixed-currency settlement (see
  // SupplierPayment schema comment) — filtered out above; anything left over here is two
  // currencies silently combined into one row outside those two sanctioned paths.
  if (payments) issues.push(`${payments} SupplierPayment row(s) mix CDF and USD amounts outside the sanctioned usdSettlesCdf/cdfSettlesUsd path`);
  if (branchPayments) issues.push(`${branchPayments} BranchPayment row(s) mix CDF and USD amounts outside the sanctioned settlementDirection path`);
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

// ---- Infrastructure status — distinct from the financial-integrity sweep above: these ask "is
// the underlying system itself working?" rather than "does the data reconcile?". Each one only
// checks PRESENCE/CONNECTIVITY, never a value — the Environment check in particular reports
// which config vars are set, never what they're set to, so a secret is never exposed here.

// A trivial round-trip query — if this resolves, Postgres is reachable and answering; if it
// throws, the caller (an admin already authenticated against that same database) is about to
// find out anyway, so surfacing the failure here is not a new information disclosure.
async function checkDatabaseStatus(): Promise<HealthCheckResult> {
  try {
    const start = Date.now();
    await prisma.$queryRaw`SELECT 1`;
    return { name: "Database", status: "pass", detail: `Connected — responded in ${Date.now() - start}ms`, issues: [] };
  } catch (err) {
    return { name: "Database", status: "fail", detail: "Could not reach the database", issues: [err instanceof Error ? err.message : String(err)] };
  }
}

// This code running at all IS the proof the server/API is up — there's no meaningful way for
// this specific check to ever report "fail" from inside its own request/response cycle, so it
// reports the one thing that IS genuinely variable: how long the process has been running.
function checkServerStatus(): HealthCheckResult {
  const uptimeSec = Math.round(process.uptime());
  const mins = Math.floor(uptimeSec / 60);
  return { name: "Server / API", status: "pass", detail: `Responding — process uptime ${mins}m`, issues: [] };
}

function checkApplicationStatus(): HealthCheckResult {
  return { name: "Application", status: "pass", detail: `Faraj OS running (Node ${process.version}, ${process.env.NODE_ENV ?? "unknown"} mode)`, issues: [] };
}

// Presence-only, deliberately: this never makes a real call to the AI provider (that costs real
// money per request — see lib/ai.ts's own cost-safety comments), so it can be run as often as an
// admin wants without any spend. "pass" means Faraj AI CAN function, not that a live call has just
// been verified — the wording says exactly that, never more. Checks whichever provider AI_PROVIDER
// actually selects (default "anthropic"), so this stays accurate under either provider.
function checkAiServiceStatus(): HealthCheckResult {
  const activeProvider = (process.env.AI_PROVIDER || "anthropic").trim().toLowerCase() === "gemini" ? "gemini" : "anthropic";
  const keyName = activeProvider === "gemini" ? "GEMINI_API_KEY" : "ANTHROPIC_API_KEY";
  const configured = !!process.env[keyName];
  return {
    name: "Faraj AI Service",
    status: configured ? "pass" : "warning",
    detail: configured
      ? `${keyName} is configured (provider: ${activeProvider}) — Business Summary and Ask About Your Business can run`
      : `${keyName} is not set (provider: ${activeProvider}) — Faraj AI's summary/Q&A features are unavailable until one is added`,
    issues: [],
  };
}

// Reports which config vars are SET, never their values — a missing required var here is real
// evidence of a broken deployment, not a secret.
function checkEnvironmentStatus(): HealthCheckResult {
  const required = ["DATABASE_URL", "SESSION_SECRET"];
  const activeProvider = (process.env.AI_PROVIDER || "anthropic").trim().toLowerCase() === "gemini" ? "gemini" : "anthropic";
  const optional = [activeProvider === "gemini" ? "GEMINI_API_KEY" : "ANTHROPIC_API_KEY"];
  const missingRequired = required.filter((k) => !process.env[k]);
  const missingOptional = optional.filter((k) => !process.env[k]);
  const issues = [
    ...missingRequired.map((k) => `${k} is not set`),
    ...missingOptional.map((k) => `${k} is not set (optional)`),
  ];
  return {
    name: "Environment / Configuration",
    status: missingRequired.length ? "fail" : missingOptional.length ? "warning" : "pass",
    detail: missingRequired.length ? `${missingRequired.length} required variable(s) missing` : missingOptional.length ? `${missingOptional.length} optional variable(s) not set` : "All required and optional configuration is present",
    issues,
  };
}

export async function runSystemHealthCheck(): Promise<HealthCheckResult[]> {
  const [dbIntegrity, supplierRecon, branchRecon, currencySep, duplicates, dbStatus] = await Promise.all([
    checkDatabaseIntegrity(),
    checkSupplierReconciliation(),
    checkBranchReconciliation(),
    checkCurrencySeparation(),
    checkDuplicateTransactions(),
    checkDatabaseStatus(),
  ]);
  return [
    dbStatus, checkServerStatus(), checkApplicationStatus(), checkAiServiceStatus(), checkEnvironmentStatus(),
    dbIntegrity, supplierRecon, branchRecon, currencySep, duplicates,
  ];
}
