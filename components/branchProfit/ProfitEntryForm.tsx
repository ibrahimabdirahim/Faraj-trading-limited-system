"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createMonthlyBranchProfit, updateMonthlyBranchProfit } from "@/app/actions";
import { resizeToDataUrl, fileToDataUrl } from "@/lib/image";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import { fmt, money, todayInZone } from "@/lib/format";
import type { BranchMonthlyPerformanceRow } from "@/lib/metrics";
import FormWorkspace from "@/components/shared/FormWorkspace";

type Branch = { id: string; name: string };
type ProfitRow = { id: string; branchId: string; month: number; year: number; amount: number; currency: string; notes: string; attachment: string | null };

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const EMPTY_BASE = { branchId: "", amount: "", currency: "CDF", notes: "", attachment: "" };
// The configured business timezone's own current month/year (never the browser's own local
// calendar, todayInZone's whole point) — a viewer opening this form from a different region must
// default to the same month Head Office is currently reporting for, not whatever month/year
// their own device clock happens to be in (2026-09-17 "LIVE server showing incorrect dates"
// investigation).
function currentMonthYear(tz: string): { month: number; year: number } {
  const [y, m] = todayInZone(tz).split("-").map(Number);
  return { month: m, year: y };
}
// A month can be a genuine loss, not just a profit — a leading "-" is preserved (e.g.
// "-15000000"), same convention as OpeningBalanceForm's own parseNum for the same reason.
const parseNum = (s: string) => {
  const str = String(s).trim();
  const negative = str.startsWith("-");
  const digits = str.replace(/[^0-9.]/g, "");
  const n = Number(digits) || 0;
  return negative ? -n : n;
};

export default function ProfitEntryForm({ branches, row, trigger, tz }: { branches: Branch[]; row?: ProfitRow; trigger?: React.ReactNode; tz: string }) {
  const router = useRouter();
  const editing = !!row;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState(row ? { branchId: row.branchId, month: row.month, year: row.year, amount: String(row.amount), currency: row.currency, notes: row.notes, attachment: row.attachment ?? "" } : { ...EMPTY_BASE, ...currentMonthYear(tz), branchId: branches[0]?.id ?? "" });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((p) => ({ ...p, [k]: v }));

  const [perf, setPerf] = useState<BranchMonthlyPerformanceRow | null>(null);
  const [perfLoading, setPerfLoading] = useState(false);

  // Read-only operational summary for whichever Branch/Month/Year is currently selected — never
  // used to compute the Net Profit field itself, purely context so the Administrator can see the
  // month's real cash/expense/distribution activity next to the figure they're about to enter.
  useEffect(() => {
    // Modal closed or no branch selected yet (branches list empty) — nothing to fetch, and
    // whatever's already in `perf` isn't rendered while closed, so it's left as-is rather than
    // reset synchronously here (reset() below handles clearing it on an actual close/reopen).
    if (!open || !f.branchId) return;
    let cancelled = false;
    async function load() {
      setPerfLoading(true);
      try {
        const res = await fetch(`/api/monthly-performance-data?month=${f.month}&year=${f.year}`);
        const body: { rows: BranchMonthlyPerformanceRow[] } | null = res.ok ? await res.json() : null;
        if (cancelled) return;
        setPerf(body?.rows.find((r) => r.branchId === f.branchId) ?? null);
      } finally {
        if (!cancelled) setPerfLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, [open, f.branchId, f.month, f.year]);

  function reset() { setF({ ...EMPTY_BASE, ...currentMonthYear(tz), branchId: branches[0]?.id ?? "" }); setError(null); setPerf(null); }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.type.startsWith("image/")) set("attachment", await resizeToDataUrl(file));
    else if (file.type === "application/pdf") set("attachment", await fileToDataUrl(file));
    else toast("Invalid file", "Please choose an image or PDF file.", "err");
  }

  async function save() {
    setError(null);
    const amount = parseNum(f.amount);
    if (!f.branchId || !amount) { setError("Branch and a profit amount are required — enter a negative number for a loss."); return; }
    setSaving(true);
    try {
      const input = { branchId: f.branchId, month: f.month, year: f.year, amount, currency: f.currency, notes: f.notes, attachment: f.attachment || undefined };
      const res = editing ? await updateMonthlyBranchProfit({ ...input, id: row.id }) : await createMonthlyBranchProfit(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Profit entry updated" : "Profit entry recorded", `${branches.find((b) => b.id === f.branchId)?.name ?? ""} — ${MONTH_NAMES[f.month - 1]} ${f.year}`);
        router.refresh();
      } else setError(res.error ?? "Could not save this profit entry.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  const isPdf = f.attachment.startsWith("data:application/pdf");

  return (
    <>
      {trigger ? (
        <span onClick={() => setOpen(true)}>{trigger}</span>
      ) : (
        <button className="btn btn-primary" onClick={() => { reset(); setOpen(true); }}><Icon name="plus" className="ico" size={16} />Record Profit</button>
      )}
      {open && (
        <FormWorkspace icon="trendUp" title={editing ? "Edit Monthly Profit" : "Record Monthly Profit"} subtitle="The branch's official month-end profit or loss" onClose={() => setOpen(false)} bodyClassName="txf"
          footer={<><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Record profit"}</button></>}>
          <section className="txf-section">
            <div className="txf-section-head"><h4>Branch &amp; Period</h4></div>
            <div className="field-row txf-grid">
              <div className="fg"><label className="field-label">Branch</label>
                <select className="field" value={f.branchId} disabled={editing} onChange={(e) => set("branchId", e.target.value)}>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </div>
              <div className="fg"><label className="field-label">Month</label>
                <select className="field" value={f.month} disabled={editing} onChange={(e) => set("month", Number(e.target.value))}>
                  {MONTH_NAMES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                </select>
              </div>
              <div className="fg"><label className="field-label">Year</label>
                <input type="number" className="field num" value={f.year} disabled={editing} onChange={(e) => set("year", Number(e.target.value) || f.year)} />
              </div>
            </div>
            {editing && <div className="txf-help" style={{ margin: "10px 0 0" }}>Branch/month/year can&apos;t be changed on an existing entry — delete and re-record it instead.</div>}
          </section>

          <section className="txf-section">
            <div className="txf-section-head"><h4>Monthly Performance</h4></div>
            <div className="txf-help">Branch: <b>{branches.find((b) => b.id === f.branchId)?.name ?? "—"}</b> · Month: <b>{MONTH_NAMES[f.month - 1]} {f.year}</b> (calculated automatically, read-only)</div>
            <div className="review-block" style={{ margin: 0 }}>
              {perfLoading ? (
                <div className="t-sub" style={{ padding: "8px 0" }}>Loading…</div>
              ) : perf ? (
                <>
                  <div style={{ padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
                    <div className="t-sub" style={{ marginBottom: 2 }}>Opening Balance</div>
                    <div style={{ fontSize: 12.5 }}>
                      CDF: <b style={{ color: perf.monthlyProfitOpeningCdf < 0 ? "var(--crit)" : undefined }}>{fmt(perf.monthlyProfitOpeningCdf)}</b>
                      &nbsp; USD: <b style={{ color: perf.monthlyProfitOpeningUsd < 0 ? "var(--crit)" : undefined }}>${fmt(perf.monthlyProfitOpeningUsd)}</b>
                    </div>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: "6px 16px", fontSize: 12.5, padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
                    <div>Cash Collected: <b>{fmt(perf.cashCdf)} CDF</b> · <b>${fmt(perf.cashUsd)}</b></div>
                    <div>Branch Expenses: <b>{fmt(perf.expenseCdf)} CDF</b> · <b>${fmt(perf.expenseUsd)}</b></div>
                    <div>Products Received: <b>{fmt(perf.productsReceivedQty)}</b></div>
                    <div>Products Distributed: <b>{fmt(perf.productsDistributedQty)}</b></div>
                    <div>Daily Reports Submitted: <b>{perf.reportsSubmitted} / {perf.expectedReports}</b></div>
                    <div>Report Completion: <b>{perf.completionPct}%</b></div>
                  </div>
                  <div style={{ padding: "8px 0" }}>
                    <div className="t-sub" style={{ marginBottom: 2 }}>Monthly Performance — {MONTH_NAMES[f.month - 1]} {f.year}</div>
                    <div style={{ fontSize: 12.5 }}>
                      {perf.monthlyProfit
                        ? <b style={{ color: perf.monthlyProfit.amount < 0 ? "var(--crit)" : "var(--good)" }}>
                            {perf.monthlyProfit.amount >= 0 ? "+" : ""}{money(perf.monthlyProfit.amount, perf.monthlyProfit.currency as "CDF" | "USD")}
                          </b>
                        : <span className="t-sub">Not yet submitted for this branch/period.</span>}
                    </div>
                    <div className="t-sub" style={{ marginTop: 6, marginBottom: 2 }}>Closing / Total Branch Balance</div>
                    <div style={{ fontSize: 12.5 }}>
                      CDF: <b style={{ color: perf.totalBalanceCdf < 0 ? "var(--crit)" : undefined }}>{fmt(perf.totalBalanceCdf)}</b>
                      &nbsp; USD: <b style={{ color: perf.totalBalanceUsd < 0 ? "var(--crit)" : undefined }}>${fmt(perf.totalBalanceUsd)}</b>
                    </div>
                  </div>
                </>
              ) : (
                <div className="t-sub" style={{ padding: "8px 0" }}>No operational data yet for this branch/period.</div>
              )}
            </div>
          </section>

          <section className="txf-section">
            <div className="txf-section-head"><h4>Net Profit</h4></div>
            <div className="field-row txf-amount" style={{ gridTemplateColumns: "180px minmax(0,1fr)" }}>
              <div className="fg"><label className="field-label">Currency</label>
                <select className="field" value={f.currency} onChange={(e) => set("currency", e.target.value)}><option value="CDF">CDF</option><option value="USD">USD</option></select></div>
              <div className="fg"><label className="field-label">Net Profit</label>
                <input className="field num" value={f.amount} onChange={(e) => set("amount", e.target.value)} placeholder="0" /></div>
            </div>
            <div className="txf-help" style={{ margin: "10px 0 0" }}>Type a minus sign (e.g. -15000000) if this branch had a loss this month.</div>
          </section>

          <section className="txf-section">
            <div className="txf-section-head"><h4>Notes &amp; Supporting Document</h4></div>
            <div className="field-row txf-additional">
              <div className="fg"><label className="field-label">Supporting Document (optional)</label>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  {f.attachment && (isPdf
                    ? <a href={f.attachment} target="_blank" rel="noreferrer" className="btn" style={{ padding: "6px 10px" }}><Icon name="file" size={15} className="ico" />View PDF</a>
                    : <img src={f.attachment} alt="Supporting document" style={{ width: 46, height: 46, objectFit: "cover", borderRadius: 6, border: "1px solid var(--border)" }} />
                  )}
                  <label className="btn" style={{ cursor: "pointer" }}>
                    <Icon name="upload" className="ico" size={15} />{f.attachment ? "Change file" : "Upload image or PDF"}
                    <input type="file" accept="image/*,application/pdf" hidden onChange={onFile} />
                  </label>
                </div>
              </div>
              <div className="fg"><label className="field-label">Notes (optional)</label>
                <textarea className="field" rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} /></div>
            </div>
          </section>
          {error && <p className="txf-error">{error}</p>}
        </FormWorkspace>
      )}
    </>
  );
}
