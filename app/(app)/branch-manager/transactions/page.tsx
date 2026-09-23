import { Suspense } from "react";
import { requireBranchManagerPage } from "@/lib/branchManagerAccess";
import { getBranchTransactionsFeed, BRANCH_TRANSACTION_KINDS, type BranchTransactionKind, type BranchTransactionFilters } from "@/lib/branchManagerDashboard";
import { isValidBusinessDate } from "@/lib/businessDate";
import { withPerf } from "@/lib/perfMonitor";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import BranchTransactionsTable from "@/components/branch-manager/BranchTransactionsTable";
import { NoBranchAssigned } from "@/components/branch-manager/NoBranchAssigned";

export const dynamic = "force-dynamic";

// Access (2026-09-23 "My Branch access audit"): this page shows the SAME assigned-branch data as
// the Branch Manager Dashboard through the same loader, so it follows the same permission —
// dashboard:view — never the Admin Branches module's branches:view, which the Branch Manager
// workspace deliberately does not expose (and which an account may have switched off). The role
// check and the ONE assigned branch (requireBranchManagerPage → getSingleAssignedBranch) are
// unchanged; the loader re-asserts the branch against getBranchAccess.
const LIMIT = 100;

// /branch-manager/transactions — ONLY the authenticated manager's branch's own transactions
// (Branch Payment, Give Cash, Goods Dispatch, Goods Settlement, Branch-to-Branch in/out, Branch
// Expense, Daily Report), through the same feed the dashboard uses. The query string carries
// FILTERS only (date range, type, status, reference search) — never a branch id; the branch is
// always the user's own assignment resolved server-side.
export default async function BranchManagerTransactionsPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; kind?: string; status?: string; q?: string }> }) {
  const { allowed, branch } = await requireBranchManagerPage("dashboard", "view");
  if (!allowed) return <AccessDenied module="Dashboard" />;
  if (!branch) return <NoBranchAssigned />;
  const sp = await searchParams;
  // Whitelisted, validated filter values only — anything else falls back to "no filter".
  const filters: Required<BranchTransactionFilters> = {
    from: sp.from && isValidBusinessDate(sp.from) ? sp.from : "",
    to: sp.to && isValidBusinessDate(sp.to) ? sp.to : "",
    kind: (BRANCH_TRANSACTION_KINDS as string[]).includes(sp.kind ?? "") ? (sp.kind as BranchTransactionKind) : "",
    status: sp.status === "approved" || sp.status === "pending" ? sp.status : "",
    q: (sp.q ?? "").slice(0, 60),
  };
  return (
    <>
      <PageHeader title="Transactions" subtitle={`${branch.name} · every transaction recorded for your branch`} />
      <Suspense fallback={<Skeleton />}>
        <Body branchId={branch.id} filters={filters} />
      </Suspense>
    </>
  );
}

async function Body({ branchId, filters }: { branchId: string; filters: Required<BranchTransactionFilters> }) {
  const rows = await withPerf("navigation:branch-manager-transactions", () => getBranchTransactionsFeed(branchId, LIMIT, filters));
  return <BranchTransactionsTable rows={rows} filters={filters} kinds={BRANCH_TRANSACTION_KINDS} limit={LIMIT} />;
}

function Skeleton() {
  return <div className="bm-page" aria-busy="true"><div className="card skel" style={{ height: 88 }} />{[0, 1, 2, 3, 4].map((i) => <div key={i} className="card skel" style={{ height: 72 }} />)}</div>;
}
