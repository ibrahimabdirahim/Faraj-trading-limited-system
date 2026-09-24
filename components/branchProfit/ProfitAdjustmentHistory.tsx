"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import Modal from "@/components/shared/Modal";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import EmptyState from "@/components/shared/EmptyState";
import EntityFilter from "@/components/shared/EntityFilter";
import { toast } from "@/lib/toast";
import { money } from "@/lib/format";
import { formatLocalDate } from "@/lib/timezone";
import { deleteProfitAdjustment, deleteProfitAdjustmentBatch, updateProfitAdjustment } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import { MONTH_NAMES } from "@/lib/branchPerformanceReport";
import type { ProfitAdjustmentBatchRow, ProfitAdjustmentLine } from "@/lib/branchProfitAdjustment";
import type { BranchMonthlyPerformanceRow } from "@/lib/metrics";
import { PROFIT_ADJUSTMENT_TYPE_LABELS, type ProfitAdjustmentType } from "@/lib/profitAdjustmentMath";

type Branch = { id: string; name: string };
const signed = (n: number, currency: string) => `${n > 0 ? "+" : ""}${money(n, currency as "CDF" | "USD")}`;
const signColor = (n: number) => (n < 0 ? "var(--crit)" : n > 0 ? "var(--good)" : undefined);

// One line's inline editor — direction, magnitude, reason. Branch and month are fixed.
function LineEditor({ line, onDone }: { line: ProfitAdjustmentLine; onDone: () => void }) {
  const [type, setType] = useState<ProfitAdjustmentType>(line.amount < 0 ? "deduction" : "addition");
  const [amount, setAmount] = useState(String(Math.abs(line.amount)));
  const [reason, setReason] = useState(line.reason);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setSaving(true); setError(null);
    try {
      const res = await updateProfitAdjustment({ id: line.id, type, amount: Number(String(amount).replace(/[^0-9.]/g, "")) || 0, reason });
      if (res.ok) { toast("Adjustment updated", line.branchName); onDone(); }
      else setError(res.error ?? "Could not update this adjustment.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally { setSaving(false); }
  }
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      <select className="field" style={{ width: "auto" }} value={type} onChange={(e) => setType(e.target.value as ProfitAdjustmentType)} aria-label="Adjustment type">
        <option value="deduction">Deduction</option><option value="addition">Addition</option>
      </select>
      <input className="field num" style={{ width: 150 }} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount" />
      <input className="field" style={{ flex: "1 1 180px" }} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} aria-label="Reason" />
      <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>{saving ? "Saving…" : "Save"}</button>
      <button type="button" className="btn" onClick={onDone} disabled={saving}>Cancel</button>
      {error && <div className="t-sub" style={{ color: "var(--crit)", width: "100%" }}>{error}</div>}
    </div>
  );
}

// "View" — one submission in full: its summary, every affected branch with the branch's
// RECORDED profit (never hidden), this line's adjustment, and the month's Adjusted Profit from
// the canonical Branch Performance rows (/api/monthly-performance-data), plus edit / remove per
// line and delete for the whole submission.
function BatchDetail({ batch, canEdit, canDelete, tz, onClose }: { batch: ProfitAdjustmentBatchRow; canEdit: boolean; canDelete: boolean; tz: string; onClose: () => void }) {
  const router = useRouter();
  const [perf, setPerf] = useState<Map<string, BranchMonthlyPerformanceRow>>(new Map());
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ProfitAdjustmentLine | null>(null);
  const [deletingBatch, setDeletingBatch] = useState(false);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch(`/api/monthly-performance-data?month=${batch.month}&year=${batch.year}`);
      const body: { rows: BranchMonthlyPerformanceRow[] } | null = res.ok ? await res.json() : null;
      if (!cancelled) setPerf(new Map((body?.rows ?? []).map((r) => [r.branchId, r])));
    })();
    return () => { cancelled = true; };
  }, [batch.batchId, batch.month, batch.year]);
  const monthLabel = `${MONTH_NAMES[batch.month - 1]} ${batch.year}`;
  return (
    <Modal icon="transfer" title="Profit Adjustment" maxWidth={860} onClose={onClose}
      footer={<>
        {canDelete && <button type="button" className="btn" style={{ color: "var(--crit)" }} onClick={() => setDeletingBatch(true)}><Icon name="trash" className="ico" size={14} />Delete adjustment</button>}
        <div className="spacer" />
        <button type="button" className="btn" onClick={onClose}>Close</button>
      </>}
    >
      <div className="review-block" style={{ marginBottom: 14 }}>
        <div className="review-line"><span className="rl">Month</span><span className="rv">{monthLabel}</span></div>
        <div className="review-line"><span className="rl">Type</span><span className="rv">{PROFIT_ADJUSTMENT_TYPE_LABELS[batch.type]}</span></div>
        <div className="review-line"><span className="rl">Branches</span><span className="rv">{batch.branchCount} branch{batch.branchCount === 1 ? "" : "es"}</span></div>
        <div className="review-line"><span className="rl">Amount</span><span className="rv" style={{ color: signColor(batch.perBranchAmount ?? batch.totalAmount) }}>{batch.perBranchAmount !== null ? `${signed(batch.perBranchAmount, batch.currency)} per branch` : "Varies per branch"}</span></div>
        <div className="review-line"><span className="rl">Total</span><span className="rv" style={{ color: signColor(batch.totalAmount) }}>{signed(batch.totalAmount, batch.currency)}</span></div>
        <div className="review-line"><span className="rl">Reason</span><span className="rv">{batch.reason || "—"}</span></div>
        <div className="review-line"><span className="rl">Created By</span><span className="rv">{batch.createdByName}</span></div>
        <div className="review-line"><span className="rl">Created</span><span className="rv">{formatLocalDate(batch.createdAt, tz)}</span></div>
      </div>
      <div style={{ fontSize: 12.5, fontWeight: 630, margin: "0 0 6px" }}>Affected branches</div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Branch</th><th className="num">Recorded Profit/Loss</th><th className="num">This adjustment</th><th className="num">Adjusted Profit/Loss ({monthLabel})</th>{(canEdit || canDelete) && <th></th>}</tr></thead>
          <tbody>
            {batch.lines.map((l) => {
              const p = perf.get(l.branchId);
              const cur = l.currency as "CDF" | "USD";
              const adjusted = p ? (cur === "USD" ? p.adjustedProfitUsd : p.adjustedProfitCdf) : null;
              return (
                <tr key={l.id}>
                  <td className="t-name"><span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><span style={{ width: 7, height: 7, borderRadius: 2, background: l.branchColor, display: "inline-block" }} />{l.branchName}</span></td>
                  <td className="num">{p ? (p.monthlyProfit ? <span style={{ color: p.monthlyProfit.amount < 0 ? "var(--crit)" : undefined }}>{money(p.monthlyProfit.amount, p.monthlyProfit.currency as "CDF" | "USD")}</span> : <span className="t-sub">Not submitted</span>) : "…"}</td>
                  <td className="num" style={{ color: signColor(l.amount) }}>
                    {editing === l.id ? <LineEditor line={l} onDone={() => { setEditing(null); router.refresh(); }} /> : <>{signed(l.amount, l.currency)}{l.reason !== batch.reason && <div className="t-sub">{l.reason}</div>}</>}
                  </td>
                  <td className="num">{adjusted === null ? "…" : <b style={{ color: adjusted < 0 ? "var(--crit)" : undefined }}>{money(adjusted, cur)}</b>}{p && p.adjustmentCount > 1 && <div className="t-sub">{p.adjustmentCount} adjustments this month</div>}</td>
                  {(canEdit || canDelete) && (
                    <td><div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                      {canEdit && editing !== l.id && <button type="button" className="icon-btn" title="Edit" aria-label={`Edit ${l.branchName}`} onClick={() => setEditing(l.id)}><Icon name="edit" size={15} /></button>}
                      {canDelete && <button type="button" className="icon-btn" title="Remove this branch's line" aria-label={`Remove ${l.branchName}`} onClick={() => setRemoving(l)}><Icon name="trash" size={15} /></button>}
                    </div></td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="t-sub" style={{ marginTop: 8 }}>Adjusted Profit/Loss includes every adjustment recorded for {monthLabel}, not only this one. Recorded profit is the branch&apos;s original figure and is never changed by an adjustment.</p>
      {removing && (
        <ConfirmDeleteModal
          title={`Remove ${removing.branchName}'s line from this profit adjustment?`}
          description={`This will remove the management adjustment (${signed(removing.amount, removing.currency)}) from the ${monthLabel} branch profit calculation for ${removing.branchName}. It will NOT modify operational transactions.`}
          onClose={() => setRemoving(null)}
          onConfirm={(password) => deleteProfitAdjustment(removing.id, password)}
          onSuccess={() => { setRemoving(null); toast("Adjustment line removed", removing.branchName); router.refresh(); if (batch.lines.length <= 1) onClose(); }}
        />
      )}
      {deletingBatch && (
        <ConfirmDeleteModal
          title="Delete this profit adjustment?"
          description={`This will remove the management adjustment from the ${monthLabel} branch profit calculation for ${batch.branchCount} branch${batch.branchCount === 1 ? "" : "es"}. It will NOT modify operational transactions.`}
          onClose={() => setDeletingBatch(false)}
          onConfirm={(password) => deleteProfitAdjustmentBatch(batch.batchId, password)}
          onSuccess={() => { setDeletingBatch(false); toast("Profit adjustment deleted", monthLabel); router.refresh(); onClose(); }}
        />
      )}
    </Modal>
  );
}

// "Recent Profit Adjustments" — one row per submission (Date, Month, Type, Apply To, Amount,
// Currency, Reason, Created By, View), optionally with Month / Year / Branch / Type filters
// (the Adjustment History tab) or pinned to one reporting month (the Profit Adjustments tab).
export default function ProfitAdjustmentHistory({ batches, branches, canEdit, canDelete, tz, withFilters = false, title = "Recent Profit Adjustments" }: {
  batches: ProfitAdjustmentBatchRow[]; branches: Branch[]; canEdit: boolean; canDelete: boolean; tz: string; withFilters?: boolean; title?: string;
}) {
  const [month, setMonth] = useState("all");
  const [year, setYear] = useState("all");
  const [branch, setBranch] = useState("all");
  const [type, setType] = useState("all");
  const [viewing, setViewing] = useState<string | null>(null);
  const years = useMemo(() => [...new Set(batches.map((b) => b.year))].sort((a, b) => b - a), [batches]);

  const filtered = useMemo(() => batches.filter((b) => {
    if (month !== "all" && String(b.month) !== month) return false;
    if (year !== "all" && String(b.year) !== year) return false;
    if (branch !== "all" && !b.lines.some((l) => l.branchId === branch)) return false;
    if (type !== "all" && b.type !== type) return false;
    return true;
  }), [batches, month, year, branch, type]);
  const current = viewing ? batches.find((b) => b.batchId === viewing) ?? null : null;

  return (
    <>
      <div style={{ fontSize: 13.5, fontWeight: 630, margin: "0 0 8px" }}>{title}</div>
      {withFilters && (
        <div className="card" style={{ padding: 14, marginBottom: 14, display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <EntityFilter value={month} onChange={setMonth} allLabel="All months" width={150} options={MONTH_NAMES.map((m, i) => ({ value: String(i + 1), label: m }))} />
          <EntityFilter value={year} onChange={setYear} allLabel="All years" width={130} options={years.map((y) => ({ value: String(y), label: String(y) }))} />
          <EntityFilter value={branch} onChange={setBranch} allLabel="All branches" width={190} options={branches.map((b) => ({ value: b.id, label: b.name }))} />
          <EntityFilter value={type} onChange={setType} allLabel="All types" width={140} options={[{ value: "deduction", label: "Deduction" }, { value: "addition", label: "Addition" }]} />
        </div>
      )}
      {batches.length === 0 ? (
        <EmptyState icon="transfer" title="No profit adjustments yet" description="Apply a deduction or addition to recorded monthly branch profit — management reporting only, never a cash transaction." />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>Date</th><th>Month</th><th>Type</th><th>Apply To</th><th className="num">Amount</th><th>Currency</th><th>Reason</th><th>Created By</th><th></th></tr></thead>
            <tbody>
              {filtered.map((b) => (
                <tr key={b.batchId}>
                  <td className="t-sub">{formatLocalDate(b.createdAt, tz)}</td>
                  <td>{MONTH_NAMES[b.month - 1].slice(0, 3)} {b.year}</td>
                  <td><span style={{ color: b.type === "deduction" ? "var(--crit)" : "var(--good)", fontWeight: 620 }}>{PROFIT_ADJUSTMENT_TYPE_LABELS[b.type]}</span></td>
                  <td className="t-sub">{b.branchCount === branches.length && branches.length > 0 ? `All branches (${b.branchCount})` : b.branchCount === 1 ? b.lines[0].branchName : `${b.branchCount} branches`}</td>
                  <td className="num" style={{ color: signColor(b.totalAmount) }}>
                    {b.perBranchAmount !== null ? <>{signed(b.perBranchAmount, b.currency)}<span className="t-sub"> per branch · total {signed(b.totalAmount, b.currency)}</span></> : <>{signed(b.totalAmount, b.currency)}<span className="t-sub"> total · varies per branch</span></>}
                  </td>
                  <td className="t-sub">{b.currency}</td>
                  <td className="t-sub">{b.reason || "—"}</td>
                  <td className="t-sub">{b.createdByName}</td>
                  <td><button type="button" className="btn" style={{ padding: "5px 10px" }} onClick={() => setViewing(b.batchId)}><Icon name="eye" className="ico" size={14} />View</button></td>
                </tr>
              ))}
              {!filtered.length && <tr><td colSpan={9} style={{ textAlign: "center", color: "var(--muted)", padding: 24 }}>No adjustments match your filters.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {current && <BatchDetail batch={current} canEdit={canEdit} canDelete={canDelete} tz={tz} onClose={() => setViewing(null)} />}
    </>
  );
}
