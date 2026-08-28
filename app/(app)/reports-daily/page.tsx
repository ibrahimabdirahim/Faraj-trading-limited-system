import { prisma } from "@/lib/db";
import { startOfToday } from "@/lib/metrics";
import { getEffectivePermissions, checkPageAccess } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";
import { getBranchAccess, branchWhere, branchIdWhere } from "@/lib/branchAccess";
import DailyReportsTable, { type DailyReportRow } from "@/components/daily-reports/DailyReportsTable";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

export default async function DailyReportsPage() {
  const { user, allowed } = await checkPageAccess("daily-reports", "view");
  if (!allowed) return <AccessDenied module="Daily Reports" />;

  const access = await getBranchAccess(user.id, user.roleRef?.key);

  const [reports, branches, permissions, trashedCount] = await Promise.all([
    prisma.dailyReport.findMany({
      where: { deletedAt: null, ...branchWhere(access) },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
      include: { branch: true, expenses: true, createdBy: true, receipts: { include: { product: true } }, receiptLines: true, branchPayments: { select: { id: true } } },
      take: 300,
    }),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, manager: true } }),
    getEffectivePermissions(user.id),
    prisma.dailyReport.count({ where: { NOT: { deletedAt: null }, ...branchWhere(access) } }),
  ]);

  const today = startOfToday();
  const branchCount = branches.length;
  const reportedToday = reports.filter((r) => r.date.getTime() === today.getTime()).length;
  const pendingToday = reports.filter((r) => r.date.getTime() === today.getTime() && r.status === "pending").length;
  const missing = branchCount - reportedToday;

  const rows: DailyReportRow[] = reports.map((r) => {
    let expCdf = 0, expUsd = 0;
    for (const e of r.expenses) { if (e.currency === "USD") expUsd += e.amount; else expCdf += e.amount; }
    return {
      id: r.id,
      version: r.version,
      date: r.date,
      branchId: r.branchId,
      branchName: r.branch.name,
      branchManager: r.branch.manager,
      cashCdf: r.cashCdf,
      cashUsd: r.cashUsd,
      expCdf, expUsd,
      source: r.source,
      linkedPaymentCount: r.branchPayments.length,
      status: r.status === "approved" ? "approved" : "pending",
      locked: r.locked,
      createdByName: r.createdBy?.name ?? "—",
      note: r.note,
      expenses: r.expenses.map((e) => ({ id: e.id, description: e.description, amount: e.amount, currency: e.currency })),
      // Older reports (before manual entry was split out of the inventory ledger) may still
      // carry real StockReceipt rows — shown alongside the free-text DailyReportReceiptLine
      // rows every report uses going forward, so history never disappears from this view.
      receipts: [
        ...r.receipts.map((rc) => ({ id: rc.id, productName: rc.product.name, unit: rc.product.unit, quantity: rc.quantity, supplier: rc.supplier, note: rc.note })),
        ...r.receiptLines.map((rl) => ({ id: rl.id, productName: rl.productName, unit: "", quantity: rl.quantity, supplier: rl.supplier, note: "" })),
      ],
    };
  });

  return (
    <DailyReportsTable
      rows={rows}
      branches={branches}
      canCreate={permissions["daily-reports"].create}
      canEdit={permissions["daily-reports"].edit}
      canDelete={permissions["daily-reports"].delete}
      canExport={canExportReports(user.roleRef?.key)}
      canApprove={permissions["daily-reports"].approve}
      missing={missing}
      pendingToday={pendingToday}
      trashedCount={trashedCount}
    />
  );
}
