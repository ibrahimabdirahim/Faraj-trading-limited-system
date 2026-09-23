import Link from "next/link";
import Icon from "@/components/shared/Icon";

// Permission-aware shortcuts to the EXISTING pages/forms — never a new action or form. Each tile
// is shown only with the same module permission its destination action requires on the server
// (createDailyReport -> daily-reports:create; createBranchPayment/createBranchCashGiven/
// createBranchGoodsDispatch/createBranchToBranchPayment -> branches:create). Branch Expenses are
// recorded inside the Daily Report wizard, so that tile follows daily-reports:create too. Hiding
// a tile is presentation only; the destination server action still rejects an unauthorized call.
export default function BranchQuickActions({ createReport, branchCreate }: { createReport: boolean; branchCreate: boolean }) {
  const tiles = [
    { href: "/branch-manager/daily-reports?new=1", label: "Create Daily Report", icon: "report", tone: "info", show: createReport },
    { href: "/branches/accounts/payments", label: "Record Branch Payment", icon: "coins", tone: "good", show: branchCreate },
    { href: "/branches/accounts/payments", label: "Give Cash", icon: "upload", tone: "warn", show: branchCreate },
    { href: "/branches/accounts/dispatch", label: "Request Goods Dispatch", icon: "truck", tone: "purple", show: branchCreate },
    { href: "/branches/accounts/payments", label: "Branch-to-Branch Payment", icon: "transfer", tone: "crit", show: branchCreate },
  ].filter((t) => t.show);
  return (
    <div className="card bm-panel">
      <div className="bm-panel-head"><h3><Icon name="spark" size={16} /> Quick Actions</h3></div>
      {tiles.length === 0 ? <div className="bm-empty">No actions available for your role.</div> : (
        <div className="bm-qa-grid">
          {tiles.map((t) => (
            <Link key={t.label} href={t.href} className={`bm-qa tone-${t.tone}`}>
              <span className="bm-qa-ico"><Icon name={t.icon} size={18} /></span>
              <span>{t.label}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
