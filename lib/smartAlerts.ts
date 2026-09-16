import "server-only";
import { prisma } from "./db";
import { getSupplierPaymentSummary, getBranchesWithGoodsBalances } from "./metrics";
import { hasPermission } from "./permissions";
import type { BranchAccess } from "./branchAccess";

// Dashboard's "Smart Alerts & Tasks" panel — surfaces existing actionable system data, never a
// new calculation. Every figure here comes straight from the same canonical functions the rest
// of the app already uses (getSupplierPaymentSummary, getBranchesWithGoodsBalances, the same
// submitted/totalBranches pair the "Reports Today" KPI card itself is built from) — this module
// only filters/sorts/labels, it never re-derives a balance or a report count from scratch.
//
// Deliberately NOT built on top of getManagementSuggestions (app/actions.ts) — that's a related,
// existing "Attention Required" system (task-overdue, goal-at-risk, etc.), already surfaced
// inside the Tasks drawer via ManagementSuggestions.tsx. This panel's alert set (missing reports
// today specifically, pending expense approvals, supplier/branch outstanding balances with
// amounts) doesn't map cleanly onto that system's shape (generic view/create_task actions vs.
// this panel's specific "View Reports/Review/View Suppliers/View Branches" targets), so it's a
// separate, narrower, purpose-built read — not a second parallel notification system.
//
// "Transactions Requiring Attention" (on hold / non-compliance / review) from the original spec
// is intentionally NOT implemented: there is no such status anywhere in the schema (checked
// every status field on every model) — building it would mean inventing data that doesn't exist.

export type SmartAlert = {
  key: string;
  severity: "urgent" | "attention";
  icon: string;
  title: string;
  detail: string;
  // The same integer already embedded in `detail`'s own text (e.g. "9 reports missing today" ->
  // count: 9) — exposed as its own field so the compact header control (§4 of the "Dashboard
  // Header Final Adjustment" ticket) can badge it directly instead of parsing it back out of a
  // sentence. Never a second calculation — always the exact number `detail` was built from.
  count: number;
  cdf?: number;
  usd?: number;
  href: string;
  linkLabel: string;
};

export type SmartAlertsResult = {
  alerts: SmartAlert[];
  okMessages: string[];
};

// `submitted`/`totalBranches` are passed in rather than refetched — they're the exact same pair
// DashboardHero already computes at the top of app/(app)/page.tsx for the "Reports Today" KPI
// card, so this alert can never disagree with that card's own numbers, and costs zero extra
// queries to compute.
export async function getSmartAlerts(
  userId: string,
  access: BranchAccess,
  submitted: number,
  totalBranches: number,
): Promise<SmartAlertsResult> {
  const [canViewExpenses, canViewSuppliers, canViewBranches] = await Promise.all([
    hasPermission(userId, "expense-management", "view"),
    hasPermission(userId, "suppliers", "view"),
    hasPermission(userId, "branches", "view"),
  ]);

  const [pendingExpenseCount, supplierPaymentSummary, branchBalances] = await Promise.all([
    canViewExpenses ? prisma.companyExpense.count({ where: { status: "submitted" } }) : Promise.resolve(0),
    canViewSuppliers ? getSupplierPaymentSummary() : Promise.resolve(null),
    canViewBranches ? getBranchesWithGoodsBalances(access.allBranches ? undefined : access.branchIds) : Promise.resolve(null),
  ]);

  const alerts: SmartAlert[] = [];
  const okMessages: string[] = [];

  // 1. Missing Daily Reports — the SAME submitted/totalBranches the "Reports Today" KPI card
  // already shows; this alert references that figure as an action item, it does not recompute it.
  const missingReports = Math.max(0, totalBranches - submitted);
  if (missingReports > 0) {
    alerts.push({
      key: "missing-reports", severity: "urgent", icon: "🔴", title: "Daily Reports",
      detail: `${missingReports} report${missingReports === 1 ? "" : "s"} missing today`,
      count: missingReports,
      href: "/reports-daily", linkLabel: "View Reports",
    });
  } else if (totalBranches > 0) {
    okMessages.push(`All ${totalBranches} daily report${totalBranches === 1 ? "" : "s"} submitted.`);
  }

  // 2. Pending Approvals — expenses only (the one approval workflow the original spec's own
  // "Stock adjustments" example doesn't actually exist for in this schema; see this file's own
  // header comment). status:"submitted" is CompanyExpense's real "awaiting approval" state, same
  // field/value lib/workspace.ts and lib/expenses.ts already count elsewhere.
  if (canViewExpenses) {
    if (pendingExpenseCount > 0) {
      alerts.push({
        key: "pending-approvals", severity: "urgent", icon: "🔴", title: "Pending Approvals",
        detail: `${pendingExpenseCount} expense${pendingExpenseCount === 1 ? "" : "s"} need${pendingExpenseCount === 1 ? "s" : ""} approval`,
        count: pendingExpenseCount,
        href: "/finance/expenses", linkLabel: "Review",
      });
    } else {
      okMessages.push("No pending approvals.");
    }
  }

  // 3. Supplier Payment Attention — unpaidCount + partialCount from the SAME summary the
  // Dashboard's own Supplier Payment Summary widget already fetches; never a second balance
  // calculation. Outstanding CDF/USD shown separately, never combined into one figure.
  if (canViewSuppliers && supplierPaymentSummary) {
    const needsAttention = supplierPaymentSummary.unpaidCount + supplierPaymentSummary.partialCount;
    if (needsAttention > 0) {
      alerts.push({
        key: "supplier-payments", severity: "attention", icon: "🟠", title: "Supplier Payments",
        detail: `${needsAttention} supplier${needsAttention === 1 ? "" : "s"} need${needsAttention === 1 ? "s" : ""} payment attention`,
        count: needsAttention,
        cdf: supplierPaymentSummary.totalOutstandingCdf, usd: supplierPaymentSummary.totalOutstandingUsd,
        href: "/suppliers", linkLabel: "View Suppliers",
      });
    } else if (supplierPaymentSummary.totalSuppliers > 0) {
      okMessages.push("No supplier payments need attention.");
    }
  }

  // 4. Branch Outstanding — same canonical getBranchesWithGoodsBalances() the Branches page
  // itself uses, same sign convention (negative = branch owes the company — see that function's
  // own "Negative Balance business rule" comment in lib/metrics.ts), never re-signed or clamped.
  if (canViewBranches && branchBalances) {
    const owing = branchBalances.filter((b) => b.balanceCdf < 0 || b.balanceUsd < 0);
    if (owing.length > 0) {
      const cdf = owing.reduce((a, b) => a + (b.balanceCdf < 0 ? b.balanceCdf : 0), 0);
      const usd = owing.reduce((a, b) => a + (b.balanceUsd < 0 ? b.balanceUsd : 0), 0);
      alerts.push({
        key: "branch-outstanding", severity: "attention", icon: "🟠", title: "Branch Balances",
        detail: `${owing.length} branch${owing.length === 1 ? "" : "es"} ${owing.length === 1 ? "has" : "have"} outstanding balances`,
        count: owing.length,
        cdf, usd,
        href: "/branches", linkLabel: "View Branches",
      });
    } else if (branchBalances.length > 0) {
      okMessages.push("No branch balances need attention.");
    }
  }

  // Priority order: urgent before attention, then insertion order within each tier (Missing
  // Reports before Pending Approvals; Supplier Payments before Branch Balances) — matches the
  // spec's own numbered priority list exactly.
  const severityRank: Record<SmartAlert["severity"], number> = { urgent: 0, attention: 1 };
  alerts.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);

  return { alerts, okMessages };
}
