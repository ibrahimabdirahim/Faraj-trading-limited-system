import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";
import { hasPermission } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { listSavedStatements } from "@/lib/statementHistory";
import { getConfiguredTimezone, formatLocalDate, formatLocalTime } from "@/lib/timezone";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import ReportsTabs from "@/components/reports/ReportsTabs";
import SavedStatementRowActions from "@/components/reports/SavedStatementRowActions";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

// Saved Statements — every Supplier/Branch Statement ever generated is automatically saved as a
// locked snapshot (see getSupplierStatementAction/getBranchStatementAction in app/actions.ts);
// this lists them for View/PDF/Excel/Print later, exactly as they were at generation time. A
// branch-restricted viewer never even sees a saved statement outside their assigned branches
// here — listSavedStatements re-checks branch access at list time, not just on open.
export default async function StatementHistoryPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const [canSuppliers, canBranches] = await Promise.all([
    hasPermission(user.id, "suppliers", "view"),
    hasPermission(user.id, "branches", "view"),
  ]);
  if (!canSuppliers && !canBranches) return <AccessDenied module="Saved Statements" />;

  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const [allRows, tz] = await Promise.all([listSavedStatements(access), getConfiguredTimezone()]);
  const rows = allRows.filter((r) => (r.kind === "supplier" ? canSuppliers : canBranches));

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Saved Statements</div><div className="page-sub">Every generated Statement of Account, locked exactly as it was at generation time</div></div>
        <div className="head-actions"><Link href="/reports/history" className="btn"><Icon name="report" className="ico" size={15} />Saved Reports</Link></div>
      </div>
      <ReportsTabs />

      {rows.length === 0 ? (
        <div className="empty" style={{ padding: "36px 20px" }}><Icon name="history" className="ico" size={40} stroke={1.5} /><div>No saved statements yet — generate a Supplier or Branch Statement to see it here.</div></div>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <th>Type</th><th>Entity</th><th>Period</th><th>Currency</th><th>Created</th><th>Created By</th><th></th>
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="t-sub">{r.kind === "supplier" ? "Supplier Statement" : "Branch Statement"}</td>
                  <td className="t-name">{r.entityName}</td>
                  <td className="t-sub">{r.periodLabel}</td>
                  <td className="t-sub">{r.currencyLabel}</td>
                  <td className="t-sub">{formatLocalDate(r.generatedAt, tz)} {formatLocalTime(r.generatedAt, tz, { withZone: true })}</td>
                  <td className="t-sub">{r.generatedByName}</td>
                  <td><SavedStatementRowActions id={r.id} kind={r.kind} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
