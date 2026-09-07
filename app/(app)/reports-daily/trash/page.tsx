import Link from "next/link";
import { prisma } from "@/lib/db";
import { checkPageAccess } from "@/lib/permissions";
import { getBranchAccess, branchWhere } from "@/lib/branchAccess";
import Icon from "@/components/shared/Icon";
import TrashTable, { type TrashedReportRow } from "@/components/daily-reports/TrashTable";
import AccessDenied from "@/components/shared/AccessDenied";
import { fmtDateInput } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function ReportsTrashPage() {
  const { user, allowed } = await checkPageAccess("daily-reports", "delete");
  if (!allowed) return <AccessDenied module="the Daily Reports Trash" />;

  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const reports = await prisma.dailyReport.findMany({
    where: { NOT: { deletedAt: null }, ...branchWhere(access) },
    orderBy: { deletedAt: "desc" },
    include: { branch: true, deletedBy: true },
    take: 300,
  });

  const rows: TrashedReportRow[] = reports.map((r) => ({
    id: r.id,
    date: fmtDateInput(r.date),
    branchName: r.branch.name,
    branchManager: r.branch.manager,
    cashCdf: r.cashCdf,
    cashUsd: r.cashUsd,
    deletedAt: r.deletedAt as Date,
    deletedByName: r.deletedBy?.name ?? "—",
  }));

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">Trash</div>
          <div className="page-sub">Deleted daily reports — restore them or remove them for good</div>
        </div>
        <div className="head-actions">
          <Link href="/reports-daily" className="btn"><Icon name="report" className="ico" size={15} />Back to Daily Reports</Link>
        </div>
      </div>
      <TrashTable rows={rows} />
    </>
  );
}
