"use client";
import { useState } from "react";
import Icon from "@/components/shared/Icon";
import { getCashFlowChartDataAction } from "@/app/actions";
import { downloadReport, printReportUrl, type ReportFilterState } from "@/lib/reportClient";
import { fmt, fmtDate } from "@/lib/format";
import { isNextRedirectError } from "@/lib/nextRedirect";
import { CASH_REPORT_CURRENT_LABEL, CASH_REPORT_CUSTOM_LABEL, CASH_REPORT_CUSTOM_NOTE } from "@/lib/cashReportLabels";
import { CASH_POSITION_LABEL } from "@/lib/cashWindow";

const EMPTY_FILTERS: ReportFilterState = { from: "", to: "", branchId: "", myBranches: "", supplierId: "", declarerId: "", customerId: "", status: "", currency: "", includeInactive: "" };

// "YYYY-MM-DD" (fmtDateInput's own shape, already what `from`/`to` state holds) -> "DD/MM/YYYY"
// for the compact filter caption (§2) — a trivial inline reslice of a string already in a known
// format, never a new date-formatting utility (nothing here parses or re-derives the date).
function ddmmyyyy(s: string): string {
  const [y, m, d] = s.split("-");
  return y && m && d ? `${d}/${m}/${y}` : s;
}

export type CashFlowRow = {
  date: string; type: string; description: string;
  inCdf: number; outCdf: number; inUsd: number; outUsd: number;
  balanceCdf: number; balanceUsd: number;
};

// "Zero reads as blank, not 0.00" — matches the reference worksheet exactly (a row only shows a
// figure in the column it actually touched) and the app-wide "zero values shown as —" convention.
// Negative shown in accounting parentheses (2026-09-14 global number-formatting fix), matching
// the Faraj General Report right above this table on the same page — never a bare "-" sign.
function cell(n: number, digits: number): string {
  if (n === 0) return "";
  const v = fmt(Math.abs(n), digits);
  return n < 0 ? `(${v})` : v;
}

// Running-balance cells (never blank at zero, unlike a debit/credit transaction cell — a true
// zero balance is real information, not "nothing happened here") — same accounting-parentheses
// negative convention as cell() above.
function balCell(n: number, digits: number): string {
  const v = fmt(Math.abs(n), digits);
  return n < 0 ? `(${v})` : v;
}

// "Faraj Cash Flow" — 2026-09-14 "match the reference accounting worksheet" redesign. A plain
// Debit/Credit cash-book table, not a dashboard: no KPI cards, no chart — see this file's own
// removal of both (superseding the 2026-09-15 dashboard-style pass). Every row comes straight
// from getCashFlowChartDataAction (app/actions.ts), itself getCashLedger — the EXACT SAME function
// the existing "cash" report (cashTable, lib/reports.ts) already reads — never a second cash
// calculation. Debit = inCdf/inUsd (cash received), Credit = outCdf/outUsd (cash paid out) — the
// traditional cash-book convention, a column RELABELING for display only. Print/PDF/Excel/CSV go
// through the ordinary "cash" report export routes with the SAME from/to this table is currently
// showing, so the exported document can never disagree with what's on screen.
//
// 2026-09-25 "Cash Report / Dashboard date-window parity": `initialFrom`/`initialTo` are THE
// canonical cash window (getCanonicalCashWindow, lib/metrics.ts — the Opening Cash Balance's
// effective date, or empty when none is effective yet, through today's business date), resolved
// server-side by app/(app)/reports/page.tsx — so on open, the sheet's "Cash at Hand" IS the
// Dashboard's Available Cash (same ledger, same window). The user may still pick any custom
// range; the sheet then says so plainly (CUSTOM PERIOD — it OPENS with the balance brought forward from every eligible transaction before the start date
// (getCashLedger's "Opening Balance (Balance Brought Forward)" row, dated the selected From; a start before the Opening Cash Balance opens with the stored balance rolled BACK over the eligible transactions between the start and its effective date) and its closing balance is the balance at the end of the
// period, not Available Cash) and offers "Current cash position" to return to the canonical window. The
// distinction is decided by comparing the picker's own from/to with the canonical strings, never
// by re-deriving a window here; Print/PDF/Excel/CSV receive the exact same from/to and cashTable
// prints the same mode on the document.
export default function CashFlowPanel({
  initialFrom, initialTo, initialRows, openingEffective, currentLabel,
}: {
  // currentLabel: the canonical window's one shared label (describeCashWindow, lib/cashWindow.ts)
  // — the identical string the Dashboard's Available Cash card shows.
  initialFrom: string; initialTo: string; initialRows: CashFlowRow[]; openingEffective: boolean; currentLabel: string;
}) {
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [rows, setRows] = useState<CashFlowRow[]>(initialRows);
  const [loading, setLoading] = useState(false);
  // The range the rows on screen were generated for (the picker may have been edited since).
  const [shown, setShown] = useState({ from: initialFrom, to: initialTo });

  async function generateRange(f: string, t: string) {
    if (!t) return;
    setLoading(true);
    try {
      const data = await getCashFlowChartDataAction(f, t);
      setRows(data);
      setShown({ from: f, to: t });
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
    } finally {
      setLoading(false);
    }
  }
  const generate = () => generateRange(from, to);
  function resetToCurrent() { setFrom(initialFrom); setTo(initialTo); generateRange(initialFrom, initialTo); }

  const isCurrent = shown.from === initialFrom && shown.to === initialTo;
  const filters: ReportFilterState = { ...EMPTY_FILTERS, from: shown.from, to: shown.to };
  // "Cash at hand" = the closing running balance — the LAST row's own balance, never re-summed
  // or re-derived here (getCashLedger already computes the running balance as it builds the rows).
  const last = rows[rows.length - 1];
  const fromLabel = shown.from ? fmtDate(shown.from) : "the beginning";

  return (
    <div className="mgmt-sheet">
      <div className="mgmt-sheet-title">Faraj Cash Flow</div>
      <div className="mgmt-sheet-subtitle">Cash movements and running balances in USD and CDF</div>
      <hr className="mgmt-sheet-rule" />

      <div className="mgmt-sheet-date-row" style={{ justifyContent: "center" }}>
        <label>From</label>
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
        <label>To</label>
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
        <button className="btn btn-primary" style={{ padding: "5px 12px", fontSize: 11.5 }} disabled={loading} onClick={generate}>
          {loading ? "Loading…" : "Generate Report"}
        </button>
        {!isCurrent && (
          <button className="btn" style={{ padding: "5px 12px", fontSize: 11.5 }} disabled={loading} onClick={resetToCurrent} title="Back to the canonical cash window — the Dashboard's Available Cash">
            <Icon name="coins" className="ico" size={12} />{CASH_REPORT_CURRENT_LABEL}
          </button>
        )}
      </div>
      <div className="cash-window-date" data-testid="cash-window-date">
        Reporting date: FROM {shown.from ? ddmmyyyy(shown.from) : "the beginning"} · TO {ddmmyyyy(shown.to)}
      </div>
      <div className="cash-window-mode" data-mode={isCurrent ? "current" : "custom"} style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <span className={`tag ${isCurrent ? "good" : "warn"}`} style={{ textTransform: "uppercase" }}>{isCurrent ? CASH_REPORT_CURRENT_LABEL : CASH_REPORT_CUSTOM_LABEL}</span>
        <span style={{ color: "var(--text-2)" }}>
          {isCurrent
            ? <>{CASH_POSITION_LABEL} <b>{currentLabel}</b>{openingEffective ? " · from the Opening Cash Balance through today" : " · no Opening Cash Balance in effect — every transaction through today"} · Cash at Hand = Dashboard Available Cash</>
            : <><b>{fromLabel} — {fmtDate(shown.to)}</b> · {CASH_REPORT_CUSTOM_NOTE}</>}
        </span>
      </div>

      <div className="mgmt-sheet-actions">
        <button className="btn" onClick={() => window.open(printReportUrl("cash", { filters }), "_blank")}><Icon name="printer" className="ico" size={12} />Print</button>
        <button className="btn" onClick={() => downloadReport({ slug: "cash", kind: "pdf", filters, title: "Faraj Cash Flow" })}><Icon name="download" className="ico" size={12} />PDF</button>
        <button className="btn" onClick={() => downloadReport({ slug: "cash", kind: "excel", filters, title: "Faraj Cash Flow" })}><Icon name="download" className="ico" size={12} />Excel</button>
        <button className="btn" onClick={() => downloadReport({ slug: "cash", kind: "csv", filters, title: "Faraj Cash Flow" })}><Icon name="download" className="ico" size={12} />CSV</button>
      </div>

      {rows.length === 0 ? (
        <div style={{ padding: "16px 0", textAlign: "center", color: "var(--muted)", fontSize: 12.5 }}>{loading ? "Loading…" : "No cash movement for the selected period."}</div>
      ) : (
        <div className="mgmt-table-scroll">
          <table className="mgmt-worksheet cashflow-table">
            <thead>
              <tr>
                <th>Date</th>
                <th className="mgmt-desc-col">Description</th>
                <th className="num cf-debit">Debit USD</th>
                <th className="num cf-debit">Debit CDF</th>
                <th className="num cf-credit">Credit USD</th>
                <th className="num cf-credit">Credit CDF</th>
                <th className="num cf-bal">Balance USD</th>
                <th className="num cf-bal">Balance CDF</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td>{fmtDate(r.date)}</td>
                  <td className="mgmt-desc-col">{r.description || r.type}</td>
                  <td className="num cf-debit">{cell(r.inUsd, 2)}</td>
                  <td className="num cf-debit">{cell(r.inCdf, 0)}</td>
                  <td className="num cf-credit">{cell(r.outUsd, 2)}</td>
                  <td className="num cf-credit">{cell(r.outCdf, 0)}</td>
                  <td className="num cf-bal">{balCell(r.balanceUsd, 2)}</td>
                  <td className="num cf-bal">{balCell(r.balanceCdf, 0)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="mgmt-worksheet-total-row">
                <td colSpan={6}>{isCurrent ? "Cash at Hand" : `Closing balance — ${CASH_REPORT_CUSTOM_LABEL.toLowerCase()} (not Available Cash)`}</td>
                <td className="num cf-bal">{last ? balCell(last.balanceUsd, 2) : "0.00"}</td>
                <td className="num cf-bal">{last ? balCell(last.balanceCdf, 0) : "0"}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
