import Link from "next/link";
import { checkPageAccess, canManageMonthlyProfit } from "@/lib/permissions";
import { getDeletedMonthlyBranchProfits } from "@/app/actions";
import Icon from "@/components/shared/Icon";
import { getConfiguredTimezone } from "@/lib/timezone";
import AccessDenied from "@/components/shared/AccessDenied";
import MonthlyBranchProfitTrashTable from "@/components/branchProfit/MonthlyBranchProfitTrashTable";

export const dynamic = "force-dynamic";

// A Monthly Branch Profit entry is only ever soft-deleted (see deleteMonthlyBranchProfit's own
// comment in app/actions.ts — it feeds Branch Performance's running Balance After chain for every
// later month, so a hard delete would silently reshape history it doesn't own). Every other read
// path filters deletedAt: null, so without this page a deleted entry would have zero UI path at
// all. Restore-only.
export default async function MonthlyBranchProfitTrashPage() {
  const { user, allowed } = await checkPageAccess("monthly-branch-profit", "delete");
  if (!allowed || !canManageMonthlyProfit(user.roleRef?.key)) {
    return <AccessDenied module="Monthly Branch Performance Trash" reason="Monthly Branch Performance is restricted to Super Administrator and General Administrator." />;
  }
  const [rows, tz] = await Promise.all([getDeletedMonthlyBranchProfits(), getConfiguredTimezone()]);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">Monthly Branch Performance Trash</div>
          <div className="page-sub">Deleted profit/loss entries — restore one to bring it back into the running Balance After chain</div>
        </div>
        <div className="head-actions">
          <Link href="/monthly-branch-profit" className="btn"><Icon name="trendUp" className="ico" size={15} />Back to Monthly Branch Performance</Link>
        </div>
      </div>
      <MonthlyBranchProfitTrashTable rows={rows} tz={tz} />
    </>
  );
}
