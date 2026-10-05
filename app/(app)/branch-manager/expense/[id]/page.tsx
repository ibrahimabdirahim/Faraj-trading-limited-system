import Link from "next/link";
import { notFound } from "next/navigation";
import { requireBranchManagerPage } from "@/lib/branchManagerAccess";
import { getBranchExpenseRecord, branchExpenseRecordNumber } from "@/lib/branchExpenseRecords";
import { fmtDate, money } from "@/lib/format";
import { getConfiguredTimezone, formatLocalDateTime } from "@/lib/timezone";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import Icon from "@/components/shared/Icon";
import { NoBranchAssigned } from "@/components/branch-manager/NoBranchAssigned";

export const dynamic = "force-dynamic";

// /branch-manager/expense/[id] — ONE branch expense record, as stored (2026-10-02 "Complete Branch
// Expense"). The record is looked up by id AND the manager's server-resolved branch
// (getBranchExpenseRecord): an id from another branch — typed into the URL or otherwise — is
// simply "not found". Read-only: the model has no edit/delete action, and this page adds none.
// Every value is the stored one (no recomputation of the amount, no conversion).
export default async function BranchManagerExpenseDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { allowed, branch } = await requireBranchManagerPage("expense-management", "view");
  if (!allowed) return <AccessDenied module="Expenses" />;
  if (!branch) return <NoBranchAssigned />;
  const { id } = await params;
  const [record, tz] = await Promise.all([getBranchExpenseRecord(branch.id, id), getConfiguredTimezone()]);
  if (!record) notFound();
  return (
    <>
      <nav className="exr-crumbs" aria-label="Breadcrumb">
        <Link href="/branch-manager/dashboard">Branch Manager</Link><span aria-hidden="true">›</span><Link href="/branch-manager/expense">Expense</Link><span aria-hidden="true">›</span><span aria-current="page">{branchExpenseRecordNumber(record.seq)}</span>
      </nav>
      <PageHeader
        title={`Expense ${branchExpenseRecordNumber(record.seq)}`}
        subtitle={`${record.branchName} · branch expense record (record keeping only)`}
        actions={<Link href="/branch-manager/expense" className="btn">← Back to Expenses</Link>}
      />
      <div className="card bm-panel" style={{ maxWidth: 720 }}>
        <div className="bm-panel-head"><h3><Icon name="file" size={16} /> Expense details</h3></div>
        <dl className="bm-info">
          <div><dt>Expense date</dt><dd className="num">{fmtDate(record.date)}</dd></div>
          <div><dt>Expense category</dt><dd>{record.categoryName}</dd></div>
          <div><dt>Amount</dt><dd className="num" style={{ fontSize: 18 }}>{money(record.amount, record.currency)}</dd></div>
          <div><dt>Branch</dt><dd>{record.branchName}</dd></div>
          <div><dt>Recorded by</dt><dd>{record.createdByName}</dd></div>
          <div><dt>Recorded at</dt><dd>{formatLocalDateTime(record.createdAt, tz)}</dd></div>
          <div style={{ gridColumn: "1 / -1" }}><dt>Notes / description</dt><dd style={{ whiteSpace: "pre-wrap" }}>{record.notes || "—"}</dd></div>
        </dl>
        <div className="notice"><Icon name="info" className="ico" size={16} /><div>This is a documentation record for {record.branchName}. It does not change the branch balance, available cash or any other financial figure.</div></div>
      </div>
    </>
  );
}
