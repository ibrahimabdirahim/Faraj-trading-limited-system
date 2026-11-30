"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import EntityFilter from "@/components/shared/EntityFilter";
import SortableHeader, { makeSortableHeader } from "@/components/shared/SortableHeader";
import StatusBadge from "@/components/shared/StatusBadge";
import ExportToolbar from "@/components/shared/ExportToolbar";
import Pagination from "@/components/shared/Pagination";
import { useSortableRows } from "@/lib/useSortableRows";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useLoadMore } from "@/lib/useLoadMore";
import { deleteBranchPayment, approveBranchPayment, unapproveBranchPayment, getBranchPaymentsPage, getBranchPaymentsExportData } from "@/app/actions";
import { fmt, fmtDate, branchPaymentNumber } from "@/lib/format";
import { applyCurrencySettlementDirection, type SettlementDirection } from "@/lib/currencySettlementMath";
import RecordBranchPaymentForm from "./RecordBranchPaymentForm";
import BranchPaymentDetailModal from "./BranchPaymentDetailModal";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const PAGE_SIZE = 300;
const FILTER_DEFAULTS = { q: "", from: "", to: "", status: "all", branchId: "all" };

type Branch = { id: string; name: string };

export type BranchPaymentRow = {
  id: string; version: number; seq: number; branchId: string; branchName: string; date: string;
  amountCdf: number; amountUsd: number;
  settlementDirection: SettlementDirection; flowDirection: string; exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string;
  charges?: number; chargesCurrency?: string; // optional bank / transaction charges (2026-10-30)
  status: string; locked: boolean; createdByName: string;
  // Branch Manager pages only: recorded by the signed-in manager (server re-checks ownership, branch and pending status — this only decides which buttons show).
  createdById?: string | null; mine?: boolean;
  // "approved" | "pending" when this payment also counts toward that branch/day's Daily Report
  // reporting (and, once approved, the Dashboard) — null when it doesn't (see
  // BranchPayment.dailyReportId's own schema comment for the disclosed cases: a manually-typed
  // or already-locked report already exists for this branch/date, so this payment stays a
  // standalone goods-ledger transaction only).
  reportingStatus: "approved" | "pending" | null;
  // Two-way visibility (Flow A) — a genuinely manually-typed Daily Report shown here as a
  // read-only reference, not a real Branch Payment transaction: no edit/delete/approve action
  // ever renders for one (those only ever happen from Daily Reports) — see the payments page's
  // own comment for why this exists instead of creating a phantom BranchPayment row.
  isReference: boolean;
};

// USD Effect / CDF Effect (§21/§22) — the actual post-cross-conversion impact on each currency's
// balance, via the exact same shared function foldBranchGoodsBalance uses. Never a second
// formula, and never assumes "both" for historical rows that used a different direction.
function effectsOf(r: { amountCdf: number; amountUsd: number; settlementDirection: SettlementDirection; exchangeRate: number | null }) {
  return applyCurrencySettlementDirection(r.amountCdf, r.amountUsd, r.settlementDirection, r.exchangeRate);
}

// canApprove (2026-09-14 root-cause fix) — the Approve button below used to be gated on canEdit,
// the only Branch Accounts table that did (BranchDispatchRowActions/BranchGoodsSettlementRowActions
// both already used a real canApprove). approveBranchPayment (app/actions.ts) has always required
// "branches:approve" server-side, so a role holding "branches:approve" without "branches:edit"
// (or the reverse) could never actually approve a payment through this UI — the button either
// didn't render at all, or rendered and threw a permission error on click. Since ONLY an approved
// BranchPayment counts toward foldBranchGoodsBalance (lib/metrics.ts), a payment stuck in
// "pending" for exactly this reason looks identical to "the saved payment isn't affecting the
// balance" from the outside — the persistence and ledger math were never broken, the button that
// finishes the transaction just wasn't reachable by the person who needed to click it. Unapprove
// stays gated on canEdit (unapproveBranchPayment itself requires "branches:edit", not "approve").
function RowActions({ row, branches, canEdit, canApprove, canDelete, tz }: { row: BranchPaymentRow; branches: Branch[]; canEdit: boolean; canApprove: boolean; canDelete: boolean; tz: string }) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showView, setShowView] = useState(false);
  const [busy, setBusy] = useState(false);

  async function doApprove() {
    setBusy(true);
    try {
      const res = await approveBranchPayment(row.id);
      if (!res.ok) { toast("Could not approve", res.error, "err"); return; }
      toast("Payment approved", `${row.branchName} · balance updated`); router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not approve", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  async function doUnapprove() {
    setBusy(true);
    try {
      await unapproveBranchPayment(row.id);
      toast("Payment unapproved", `${row.branchName} back to pending`); router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not unapprove", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      <button className="icon-btn" title="View details" aria-label="View details" onClick={() => setShowView(true)}><Icon name="eye" size={15} /></button>
      {!row.locked && (canEdit || (row.mine && row.status === "pending")) && (
        <RecordBranchPaymentForm
          branches={branches}
          tz={tz}
          payment={{
            id: row.id, version: row.version, branchId: row.branchId, date: row.date, amountCdf: row.amountCdf, amountUsd: row.amountUsd,
            exchangeRate: row.exchangeRate,
            method: row.method, referenceNumber: row.referenceNumber, notes: row.notes, charges: row.charges, chargesCurrency: row.chargesCurrency,
            keptTreatmentNote: row.flowDirection === "us_to_branch" || row.settlementDirection !== "both" ? "This record was saved under an earlier balance rule and keeps it when edited, so the balance preview below does not apply to it." : undefined,
          }}
        />
      )}
      {row.status === "pending" && canApprove && <button className="icon-btn" title="Approve" aria-label="Approve" disabled={busy} onClick={doApprove}><Icon name="check" size={15} /></button>}
      {row.locked ? (
        canApprove && <button className="icon-btn" title="Unapprove to edit/delete" aria-label="Unapprove" disabled={busy} onClick={doUnapprove}><Icon name="unlock" size={15} /></button>
      ) : (
        (canDelete || (row.mine && row.status === "pending")) && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>
      )}
      {confirmDelete && (
        <ConfirmDeleteModal
          title="Delete this payment?"
          description={`This removes a credit, so ${row.branchName}'s outstanding balance moves back up (more owed). This can't be undone.`}
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteBranchPayment(row.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Payment deleted", row.branchName); router.refresh(); }}
        />
      )}
      {showView && <BranchPaymentDetailModal row={row} onClose={() => setShowView(false)} />}
    </div>
  );
}

// r.date is a "YYYY-MM-DD" string — sorted/compared as a STRING (lexicographic order on
// zero-padded ISO dates is chronological order), never via `new Date(r.date)`. A bare date-only
// string parses as UTC midnight; re-deriving order/bounds from that in the browser's own
// timezone is exactly the class of bug this file must never reintroduce (see lib/format.ts's
// fmtDate comment).
const SORTERS = {
  // A Daily Report reference row has no payment number / method / reference of its own (shown "—").
  seq: (r: BranchPaymentRow) => (r.isReference ? null : r.seq), date: (r: BranchPaymentRow) => r.date, branch: (r: BranchPaymentRow) => r.branchName,
  cdf: (r: BranchPaymentRow) => r.amountCdf, usd: (r: BranchPaymentRow) => r.amountUsd, rate: (r: BranchPaymentRow) => r.exchangeRate,
  usdEffect: (r: BranchPaymentRow) => effectsOf(r).usd, cdfEffect: (r: BranchPaymentRow) => effectsOf(r).cdf,
  method: (r: BranchPaymentRow) => (r.isReference ? "daily report" : r.method), reference: (r: BranchPaymentRow) => (r.isReference ? null : r.referenceNumber),
  status: (r: BranchPaymentRow) => r.status, reporting: (r: BranchPaymentRow) => r.reportingStatus, user: (r: BranchPaymentRow) => r.createdByName,
};

// getBranchPaymentsPage returns settlementDirection as a plain string (the raw Prisma column) —
// this table's own BranchPaymentRow type narrows it to the SettlementDirection union, same cast
// the page.tsx server component already applies when building the first page.
async function fetchBranchPaymentsPage(offset: number, filters?: Parameters<typeof getBranchPaymentsPage>[1]): Promise<{ items: BranchPaymentRow[]; hasMore: boolean }> {
  const page = await getBranchPaymentsPage(offset, filters);
  return { items: page.items as BranchPaymentRow[], hasMore: page.hasMore };
}

export default function BranchPaymentsTable({ rows: initialRows, branches, canEdit, canApprove, canDelete, canExport, tz }: {
  rows: BranchPaymentRow[]; branches: Branch[]; canEdit: boolean; canApprove: boolean; canDelete: boolean; canExport?: boolean; tz: string;
}) {
  // useLoadMore gives "Load more" pagination past the page's own capped initial query (both
  // merged sources were previously hard-capped at 300 with no way to see the rest).
  const [{ q, from, to, status, branchId }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);
  const { items: rows, hasMore, loading, loadMore } = useLoadMore<BranchPaymentRow>({
    initialItems: initialRows, pageSize: PAGE_SIZE, fetchPage: fetchBranchPaymentsPage,
    // Active filters go to the server too, so a search reaches rows not loaded into the browser yet.
    filters: q || from || to || status !== "all" || branchId !== "all" ? { q: q || undefined, status: status !== "all" ? status : undefined, from: from || undefined, to: to || undefined, branchId: branchId !== "all" ? branchId : undefined } : null,
  });
  const filtered = useMemo(() => rows.filter((r) => {
    if (q && !`${r.branchName} ${r.referenceNumber} ${r.method}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (status !== "all" && r.status !== status) return false;
    if (branchId !== "all" && r.branchId !== branchId) return false;
    // Plain string comparison — r.date/from/to are all "YYYY-MM-DD"; never round-tripped
    // through Date for this, so no timezone can ever shift which side of the boundary a row
    // falls on.
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  }), [rows, q, status, branchId, from, to]);
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS, { key: "date", dir: "desc" });
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  // Totals over the currently visible (filtered/sorted) rows — an instant fallback while the
  // accurate server-verified total (below) is in flight. Now that this table paginates
  // (useLoadMore), "sum of what's loaded so far" is no longer necessarily the true full-dataset
  // total. Reference (Daily Report) rows excluded from both, matching the existing rule (they
  // represent the branch's separate daily cash collection, not a real payment toward the
  // goods-ledger balance).
  const clientTotalCdf = useMemo(() => sorted.filter((r) => !r.isReference).reduce((a, r) => a + r.amountCdf, 0), [sorted]);
  const clientTotalUsd = useMemo(() => sorted.filter((r) => !r.isReference).reduce((a, r) => a + r.amountUsd, 0), [sorted]);

  const [serverTotals, setServerTotals] = useState<{ totalCdf: number; totalUsd: number } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      const data = await getBranchPaymentsExportData({ q: q || undefined, status: status !== "all" ? status : undefined, from: from || undefined, to: to || undefined, branchId: branchId !== "all" ? branchId : undefined });
      if (!cancelled) setServerTotals({ totalCdf: data.totalCdf, totalUsd: data.totalUsd });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q, status, branchId, from, to]);
  const totalCdf = serverTotals?.totalCdf ?? clientTotalCdf;
  const totalUsd = serverTotals?.totalUsd ?? clientTotalUsd;

  // Every export uses the exact same shared calculation as the UI (effectsOf ->
  // applyCurrencySettlementDirection) — never a separate export-side formula (§22).
  const exportColumns = ["Payment #", "Date", "Branch", "CDF Paid", "USD Paid", "Rate", "USD Effect", "CDF Effect", "Balance Effect", "Method", "Reference", "Status", "User"];
  // "Balance Effect", in OUTSTANDING terms (2026-09-21) — every NEW payment reduces what the branch
  // owes; "Reversed" only ever appears on a row stored as us_to_branch under an earlier rule. Never
  // a real-world payer/payee claim — see deriveBranchPaymentFlowDirection's own comment.
  const directionLabel = (fd: string) => (fd === "us_to_branch" ? "Reversed (increases amount owed)" : "Reduces amount owed");
  const exportRows = sorted.map((r) => {
    const eff = effectsOf(r);
    return [branchPaymentNumber(r.seq), fmtDate(r.date), r.branchName, r.amountCdf, r.amountUsd, r.exchangeRate ?? "—", eff.usd, eff.cdf, directionLabel(r.flowDirection), r.method, r.referenceNumber || "—", r.status, r.createdByName];
  });
  // Never exports just the currently-loaded page(s) — re-queries the complete filtered dataset
  // fresh on every export click, matching the Supplier tables' own established pattern.
  const fetchAllExportRows = () => getBranchPaymentsExportData({ q: q || undefined, status: status !== "all" ? status : undefined, from: from || undefined, to: to || undefined, branchId: branchId !== "all" ? branchId : undefined }).then((data) =>
    data.rows.map((r) => {
      const eff = effectsOf(r);
      return [r.isReference ? "—" : branchPaymentNumber(r.seq), fmtDate(r.date), r.branchName, r.amountCdf, r.amountUsd, r.exchangeRate ?? "—", eff.usd, eff.cdf, directionLabel(r.flowDirection), r.method || "—", r.referenceNumber || "—", r.status, r.createdByName];
    })
  );

  if (rows.length === 0) {
    return <EmptyState icon="coins" title="No cash collections yet" description="Record cash collected from a branch to reduce its outstanding balance." />;
  }

  const active = !!(q || from || to || status !== "all" || branchId !== "all");
  return (
    <>
      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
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
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">Status</label>
            <EntityFilter value={status} onChange={(v) => setFilter("status", v)} allLabel="Any status" options={[{ value: "approved", label: "Approved" }, { value: "pending", label: "Pending" }]} />
          </div>
          {active && <button className="btn" onClick={resetFilters}><Icon name="x" size={14} className="ico" />Reset filters</button>}
          {canExport && <ExportToolbar filename="cash-collections" title="Cash Collections" columns={exportColumns} rows={exportRows} fetchRows={fetchAllExportRows} />}
        </div>
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="coins" title="No payments match these filters" action={<button className="btn" onClick={resetFilters}>Reset filters</button>} />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              {h("Payment #", "seq")}
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Branch", "branch")}
              <SortableHeader label="CDF Paid" sortKey="cdf" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <SortableHeader label="USD Paid" sortKey="usd" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Rate", "rate")}{h("USD Effect", "usdEffect")}{h("CDF Effect", "cdfEffect")}
              {h("Method", "method")}{h("Reference", "reference")}{h("Status", "status")}{h("Reporting", "reporting")}{h("User", "user")}<th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => {
                const eff = effectsOf(r);
                return (
                <tr key={r.id} style={r.isReference ? { opacity: 0.85 } : undefined}>
                  <td className="t-sub">{r.isReference ? "—" : branchPaymentNumber(r.seq)}</td>
                  <td className="num">{fmtDate(r.date)}</td>
                  <td className="t-name">{r.branchName}</td>
                  <td className="num">{r.amountCdf > 0 ? `${fmt(r.amountCdf)} CDF` : "—"}</td>
                  <td className="num">{r.amountUsd > 0 ? `$${fmt(r.amountUsd, 2)}` : "—"}</td>
                  <td className="num">{r.exchangeRate ?? "—"}</td>
                  <td className="num">{eff.usd !== 0 ? `$${fmt(eff.usd, 2)}` : "—"}</td>
                  <td className="num">{eff.cdf !== 0 ? `${fmt(eff.cdf)} CDF` : "—"}</td>
                  <td className="t-sub">
                    {r.isReference ? <span className="tag neutral">Daily Report</span> : r.method}
                    {/* Only a row stored as us_to_branch under an earlier rule is flagged — it still
                        INCREASES the amount owed until corrected (see
                        scripts/fix-branch-payment-flow-direction.ts). A normal payment needs no tag. */}
                    {!r.isReference && r.flowDirection === "us_to_branch" && <span className="tag neutral" style={{ marginLeft: 6 }} title="Recorded under an earlier rule: this payment increases the amount owed instead of reducing it">Reversed</span>}
                  </td>
                  <td className="t-sub">{r.isReference ? "—" : (r.referenceNumber || "—")}</td>
                  <td><StatusBadge status={r.status} tone={r.status === "approved" ? "locked" : "pending"} label={r.status === "approved" ? "Approved" : "Pending"} /></td>
                  <td className="t-sub" title={r.isReference ? "A Daily Report with no Cash Collection behind it, shown here for visibility only — never a transaction; edit/approve it from Daily Reports" : r.reportingStatus ? "This payment was recorded through its branch's Daily Report — the Daily Report references this one transaction, it is not a second one" : "Not part of any Daily Report"}>
                    {r.isReference ? "Daily Report only (no payment)" : r.reportingStatus === "approved" ? "Via Daily Report · Approved" : r.reportingStatus === "pending" ? "Via Daily Report · Pending" : "—"}
                  </td>
                  <td className="t-sub">{r.createdByName}</td>
                  <td>{!r.isReference && <RowActions row={r} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} tz={tz} />}</td>
                </tr>
                );
              })}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td colSpan={3}>TOTAL PAYMENTS</td>
              <td className="num">{totalCdf > 0 ? `${fmt(totalCdf)} CDF` : "—"}</td>
              <td className="num">{totalUsd > 0 ? `$${fmt(totalUsd, 2)}` : "—"}</td>
              <td colSpan={9}></td>
            </tr></tfoot>
          </table>
        </div>
      )}
      <Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} />
    </>
  );
}
