import Link from "next/link";
import { requireBranchManagerPage } from "@/lib/branchManagerAccess";
import { getSettings } from "@/lib/settings";
import { getConfiguredTimezone } from "@/lib/timezone";
import StatementWorkspace from "@/components/reports/StatementWorkspace";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import Icon from "@/components/shared/Icon";
import { NoBranchAssigned } from "@/components/branch-manager/NoBranchAssigned";

export const dynamic = "force-dynamic";

// /branch-manager/reports — "Report" (2026-10-01 "Branch Manager screen redesign"): the EXISTING
// Branch Statement generator (StatementWorkspace → getBranchStatementAction → getBranchStatement, the
// same builder the Admin Financial Statements tab and every export use), pinned to the manager's
// own branch: the only entity offered is the server-resolved assigned branch, the picker is not
// rendered (lockEntity), and the server action re-checks canAccessBranch on every request — a branch
// id typed into the URL or a request is refused there. Full/Summary view, currency and dates are the
// workspace's own controls. The history links below open the branch's other existing lists.
const LINKS = [
  { href: "/branch-manager/receive-goods", label: "Goods received", icon: "box" },
  { href: "/branch-manager/payments", label: "Cash Collections", icon: "coins" },
  { href: "/branch-manager/goods-settlement", label: "Goods settlements", icon: "check" },
  { href: "/branch-manager/expense/report", label: "Branch expense report (informational)", icon: "file" },
  { href: "/branch-manager/transactions", label: "All transactions", icon: "transfer" },
] as const;

export default async function BranchManagerReportsPage() {
  const { allowed, branch } = await requireBranchManagerPage("reports", "view");
  if (!allowed) return <AccessDenied module="Reports" />;
  if (!branch) return <NoBranchAssigned />;
  const [settings, tz] = await Promise.all([getSettings(), getConfiguredTimezone()]);
  return (
    <>
      <PageHeader title="Branch Reports" subtitle={`${branch.name} · statement of account and history`} />
      {/* History links as a chip strip (scrolls sideways on a phone, see .bm-chips). */}
      <nav className="bm-chips" aria-label="Branch history" style={{ marginBottom: 14 }}>
        {LINKS.map((l) => <Link key={l.href} href={l.href} className="bm-chip"><Icon name={l.icon} size={14} style={{ marginRight: 6 }} />{l.label}</Link>)}
      </nav>
      {/* .bm-stmt (2026-10-02 mobile redesign) only re-orders and widens the workspace's OWN
          controls on this page — Full/Summary → CDF/USD → dates → Generate — by CSS; the
          component, its action and its exports are untouched. The ledger keeps every column and
          scrolls sideways inside its own .table-wrap on a phone (never a hidden column). */}
      <div className="bm-stmt">
      <StatementWorkspace
        suppliers={[]} branches={[{ id: branch.id, name: branch.name }]} declarers={[]} customers={[]}
        companyName={settings.companyName} companyLogo={settings.companyLogo} tz={tz}
        canSupplier={false} canBranch canDeclarer={false} canCustomer={false}
        initialKind="branch" initialEntityId={branch.id} autoGenerate lockEntity
      />
      </div>
    </>
  );
}
