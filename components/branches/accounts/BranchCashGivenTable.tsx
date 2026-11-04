"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import EntityFilter from "@/components/shared/EntityFilter";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import Pagination from "@/components/shared/Pagination";
import { useSortableRows } from "@/lib/useSortableRows";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useLoadMore } from "@/lib/useLoadMore";
import { deleteBranchCashGiven, approveBranchCashGiven, unapproveBranchCashGiven, getBranchCashGivenPage, getBranchCashGivenExportData } from "@/app/actions";
import StatusBadge from "@/components/shared/StatusBadge";
import RecordBranchPaymentForm from "./RecordBranchPaymentForm";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import { toast } from "@/lib/toast";
import { fmt, fmtDate, branchCashGivenNumber } from "@/lib/format";

const PAGE_SIZE = 300;
const FILTER_DEFAULTS = { q: "", from: "", to: "", branchId: "all" };

type Branch = { id: string; name: string };

export type BranchCashGivenRow = {
  id: string; seq: number; branchId: string; branchName: string; date: string;
  amountCdf: number; amountUsd: number; exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string; createdByName: string;
  // Approval lifecycle (2026-11-02) — pending until approved; only an approved record has moved the branch balance / Available Cash.
  version: number; status: string; locked: boolean; charges: number; chargesCurrency: string;
};

const SORTERS = {
  seq: (r: BranchCashGivenRow) => r.seq, date: (r: BranchCashGivenRow) => r.date, branch: (r: BranchCashGivenRow) => r.branchName,
  cdf: (r: BranchCashGivenRow) => r.amountCdf, usd: (r: BranchCashGivenRow) => r.amountUsd, rate: (r: BranchCashGivenRow) => r.exchangeRate,
  status: (r: BranchCashGivenRow) => r.status, method: (r: BranchCashGivenRow) => r.method, reference: (r: BranchCashGivenRow) => r.referenceNumber, user: (r: BranchCashGivenRow) => r.createdByName,
};

// getBranchCashGivenPage's items are structurally identical to BranchCashGivenRow (same mapping
// the page.tsx server component already applies for the first page) — same cast convention every
// other paginated table's own fetcher uses (see BranchPaymentsTable's fetchBranchPaymentsPage).
async function fetchBranchCashGivenPage(offset: number, filters?: Parameters<typeof getBranchCashGivenPage>[1]): Promise<{ items: BranchCashGivenRow[]; hasMore: boolean }> {
  const page = await getBranchCashGivenPage(offset, filters);
  return { items: page.items, hasMore: page.hasMore };
}

// "Give Cash" records (BranchCashGiven) — cash Faraj handed TO a branch, its own Prisma model,
// never mixed into the Branch Payments table (see BranchPaymentsTable.tsx, which only ever reads
// branchPayment/dailyReport) so a cash-out can never be read as a payment received. Each one
// increased that branch's outstanding balance and reduced Available Cash the moment it was saved;
// deleting one (password-protected) reverses both.
//
// 2026-09-22 "Branch Payment vs Give Cash — completely separate lists": brought up to the exact
// same standard as every other list in the app (Search/date/branch filters querying the server via
// the canonical branchCashGivenWhere, "Load more" past the initial capped 300, a server-verified
// total, and CSV/Excel/PDF/Print export) — this table previously had none of that at all.
export default function BranchCashGivenTable({ rows: initialRows, branches, tz, canEdit, canApprove, canDelete, canExport }: { rows: BranchCashGivenRow[]; branches: Branch[]; tz: string; canEdit: boolean; canApprove: boolean; canDelete: boolean; canExport?: boolean }) {
  const router = useRouter();
  const [deleting, setDeleting] = useState<BranchCashGivenRow | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  async function run(row: BranchCashGivenRow, fn: () => Promise<{ ok: boolean; error?: string }>, okTitle: string) {
    setBusyId(row.id);
    try {
      const res = await fn();
      if (!res.ok) { toast("Could not update", res.error ?? "Please try again.", "err"); return; }
      toast(okTitle, row.branchName); router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not update", "Something went wrong. Please try again.", "err");
    } finally { setBusyId(null); }
  }
  const [{ q, from, to, branchId }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);
  const { items: rows, hasMore, loading, loadMore } = useLoadMore<BranchCashGivenRow>({
    initialItems: initialRows, pageSize: PAGE_SIZE, fetchPage: fetchBranchCashGivenPage,
    // Active filters go to the server too, so a search reaches rows not loaded into the browser yet.
    filters: q || from || to || branchId !== "all" ? { q: q || undefined, from: from || undefined, to: to || undefined, branchId: branchId !== "all" ? branchId : undefined } : null,
  });

  const filtered = useMemo(() => rows.filter((r) => {
    if (q && !`${r.branchName} ${r.referenceNumber} ${r.method}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (branchId !== "all" && r.branchId !== branchId) return false;
    // Plain string comparison — r.date/from/to are all "YYYY-MM-DD"; never round-tripped through
    // Date for this, matching every other table's own rule (see BranchPaymentsTable's comment).
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  }), [rows, q, branchId, from, to]);
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS, { key: "date", dir: "desc" });
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  // Totals over the currently visible (filtered/sorted) rows — an instant fallback while the
  // accurate server-verified total (below) is in flight, same convention as every other
  // "Load more" table's own totals row.
  const clientTotalCdf = useMemo(() => sorted.filter((r) => r.status === "approved").reduce((a, r) => a + r.amountCdf, 0), [sorted]);
  const clientTotalUsd = useMemo(() => sorted.filter((r) => r.status === "approved").reduce((a, r) => a + r.amountUsd, 0), [sorted]);

  const [serverTotals, setServerTotals] = useState<{ totalCdf: number; totalUsd: number } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      const data = await getBranchCashGivenExportData({ q: q || undefined, from: from || undefined, to: to || undefined, branchId: branchId !== "all" ? branchId : undefined });
      if (!cancelled) setServerTotals({ totalCdf: data.totalCdf, totalUsd: data.totalUsd });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q, branchId, from, to]);
  const totalCdf = serverTotals?.totalCdf ?? clientTotalCdf;
  const totalUsd = serverTotals?.totalUsd ?? clientTotalUsd;

  const exportColumns = ["Give Cash #", "Date", "Branch", "CDF Given", "USD Given", "Rate", "Method", "Reference", "User", "Status"];
  const exportRows = sorted.map((r) => [branchCashGivenNumber(r.seq), fmtDate(r.date), r.branchName, r.amountCdf, r.amountUsd, r.exchangeRate ?? "—", r.method, r.referenceNumber || "—", r.createdByName, r.status === "approved" ? "Approved" : "Pending"]);
  // Never exports just the currently-loaded page(s) — re-queries the complete filtered dataset
  // fresh on every export click, matching every other table's own established pattern.
  const fetchAllExportRows = () => getBranchCashGivenExportData({ q: q || undefined, from: from || undefined, to: to || undefined, branchId: branchId !== "all" ? branchId : undefined }).then((data) =>
    data.rows.map((r) => [branchCashGivenNumber(r.seq), fmtDate(r.date), r.branchName, r.amountCdf, r.amountUsd, r.exchangeRate ?? "—", r.method, r.referenceNumber || "—", r.createdByName, r.status === "approved" ? "Approved" : "Pending"])
  );

  // Its own tab now (2026-09-22) — an empty tab must say so, never render nothing.
  if (rows.length === 0) {
    return <EmptyState icon="upload" title="No cash given yet" description="Record cash handed to a branch; once approved it increases the branch's outstanding balance and reduces Available Cash." />;
  }
  const active = !!(q || from || to || branchId !== "all");

  return (
    <div className="card">
      <div className="card-head"><div><h3>Cash Given to Branches</h3><div className="sub">Cash Faraj handed to a branch — once approved it increases that branch&apos;s outstanding balance and reduces Available Cash. Not a payment.</div></div></div>
      <div style={{ padding: "0 16px 16px" }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ minWidth: 220 }}>
            <label className="field-label">Search</label>
            <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search branch, reference, method…" />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">Start date</label>
            <input type="date" className="field" value={from} onChange={(e) => setFilter("from", e.target.value)} />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">End date</label>
            <input type="date" className="field" value={to} onChange={(e) => setFilter("to", e.target.value)} />
          </div>
          <div className="fg" style={{ minWidth: 160 }}>
            <label className="field-label">Branch</label>
            <EntityFilter value={branchId} onChange={(v) => setFilter("branchId", v)} allLabel="All branches" options={branches.map((b) => ({ value: b.id, label: b.name }))} />
          </div>
          {active && <button className="btn" onClick={resetFilters}><Icon name="x" size={14} className="ico" />Reset filters</button>}
          {canExport && <ExportToolbar filename="branch-cash-given" title="Cash Given to Branches" columns={exportColumns} rows={exportRows} fetchRows={fetchAllExportRows} />}
        </div>
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="coins" title="No Give Cash records match these filters" action={<button className="btn" onClick={resetFilters}>Reset filters</button>} />
      ) : (
      <div className="table-wrap">
        <table>
          <thead><tr>
            {h("Give Cash #", "seq")}{h("Date", "date")}{h("Branch", "branch")}{h("CDF Given", "cdf", "num")}{h("USD Given", "usd", "num")}{h("Rate", "rate", "num")}
            {h("Method", "method")}{h("Reference", "reference")}{h("User", "user")}{h("Status", "status")}<th></th>
          </tr></thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r.id} title={r.notes || undefined}>
                <td className="t-sub" style={{ fontFamily: "var(--mono)" }}>{branchCashGivenNumber(r.seq)}</td>
                <td className="num">{fmtDate(r.date)}</td>
                <td className="t-name">{r.branchName}</td>
                <td className="num">{r.amountCdf > 0 ? `${fmt(r.amountCdf)} CDF` : "—"}</td>
                <td className="num">{r.amountUsd > 0 ? `$${fmt(r.amountUsd, 2)}` : "—"}</td>
                <td className="num">{r.exchangeRate ?? "—"}</td>
                <td className="t-sub">{r.method}</td>
                <td className="t-sub">{r.referenceNumber || "—"}</td>
                <td className="t-sub">{r.createdByName}</td>
                <td><StatusBadge status={r.status} tone={r.status === "approved" ? "locked" : "pending"} label={r.status === "approved" ? "Approved" : "Pending"} /></td>
                <td>
                  <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                    {/* Editable until approved (2026-11-02): pending + unlocked, branches:edit. The server re-checks permission, branch access, status and version. */}
                    {r.status === "pending" && !r.locked && canEdit && (
                      <RecordBranchPaymentForm mode="give-cash" branches={branches} tz={tz} payment={{ id: r.id, version: r.version, branchId: r.branchId, date: r.date, amountCdf: r.amountCdf, amountUsd: r.amountUsd, exchangeRate: r.exchangeRate, method: r.method, referenceNumber: r.referenceNumber, notes: r.notes, charges: r.charges, chargesCurrency: r.chargesCurrency }} />
                    )}
                    {r.status === "pending" && canApprove && <button className="icon-btn" title="Approve — increases the branch's balance and reduces Available Cash" aria-label="Approve Give Cash" disabled={busyId === r.id} onClick={() => run(r, () => approveBranchCashGiven(r.id), "Give Cash approved")}><Icon name="check" size={15} /></button>}
                    {r.locked
                      ? (canApprove && <button className="icon-btn" title="Unapprove" aria-label="Unapprove Give Cash" disabled={busyId === r.id} onClick={() => run(r, () => unapproveBranchCashGiven(r.id), "Give Cash unapproved")}><Icon name="unlock" size={15} /></button>)
                      : (canDelete && <button className="icon-btn" title="Delete" aria-label="Delete Give Cash" onClick={() => setDeleting(r)}><Icon name="trash" size={15} /></button>)}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr className="report-totals-row">
            <td colSpan={3}>TOTAL GIVEN (approved)</td>
            <td className="num">{totalCdf > 0 ? `${fmt(totalCdf)} CDF` : "—"}</td>
            <td className="num">{totalUsd > 0 ? `$${fmt(totalUsd, 2)}` : "—"}</td>
            <td colSpan={6}></td>
          </tr></tfoot>
        </table>
      </div>
      )}
      <div style={{ padding: "0 16px 16px" }}><Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} /></div>
      {deleting && (
        <ConfirmDeleteModal
          title="Delete this Give Cash record?"
          description={`${deleting.branchName}'s Give Cash record is still pending, so no balance or cash has moved. This can't be undone.`}
          onClose={() => setDeleting(null)}
          onConfirm={(password) => deleteBranchCashGiven(deleting.id, password)}
          onSuccess={() => { const name = deleting.branchName; setDeleting(null); toast("Give Cash deleted", name); router.refresh(); }}
        />
      )}
    </div>
  );
}
