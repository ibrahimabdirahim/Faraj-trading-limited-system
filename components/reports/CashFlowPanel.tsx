"use client";
import { useState } from "react";
import Icon from "@/components/shared/Icon";
import { getCashFlowChartDataAction } from "@/app/actions";
import { downloadReport, printReportUrl, type ReportFilterState } from "@/lib/reportClient";
import { fmt, fmtDate } from "@/lib/format";
import { isNextRedirectError } from "@/lib/nextRedirect";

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
export default function CashFlowPanel({
  initialFrom, initialTo, initialRows,
}: {
  initialFrom: string; initialTo: string; initialRows: CashFlowRow[];
}) {
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [rows, setRows] = useState<CashFlowRow[]>(initialRows);
  const [loading, setLoading] = useState(false);

  async function generate() {
    setLoading(true);
    try {
      const data = await getCashFlowChartDataAction(from, to);
      setRows(data);
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
    } finally {
      setLoading(false);
    }
  }

  const filters: ReportFilterState = { ...EMPTY_FILTERS, from, to };
  // "Cash at hand" = the closing running balance — the LAST row's own balance, never re-summed
  // or re-derived here (getCashLedger already computes the running balance as it builds the rows).
  const last = rows[rows.length - 1];

  return (
    <div className="mgmt-sheet">
      <div className="mgmt-sheet-title">Faraj Cash Flow</div>
      <div className="mgmt-sheet-subtitle">Cash movements and running balances in USD and CDF</div>
      <hr className="mgmt-sheet-rule" />

      <div className="mgmt-sheet-date-row" style={{ justifyContent: "center" }}>
        <label>From</label>
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <label>To</label>
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        <button className="btn btn-primary" style={{ padding: "5px 12px", fontSize: 11.5 }} disabled={loading} onClick={generate}>
          {loading ? "Loading…" : "Generate Report"}
        </button>
      </div>
      <div style={{ textAlign: "center", fontSize: 11, color: "var(--muted)", marginTop: -8, marginBottom: 10 }}>
        FROM: {ddmmyyyy(from)} &nbsp;&nbsp; TO: {ddmmyyyy(to)}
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
          <table className="mgmt-worksheet">
            <thead>
              <tr>
                <th>Date</th>
                <th className="mgmt-desc-col">Description</th>
                <th className="num">Debit USD</th>
                <th className="num">Debit CDF</th>
                <th className="num">Credit USD</th>
                <th className="num">Credit CDF</th>
                <th className="num">Balance USD</th>
                <th className="num">Balance CDF</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td>{fmtDate(r.date)}</td>
                  <td className="mgmt-desc-col">{r.description || r.type}</td>
                  <td className="num">{cell(r.inUsd, 2)}</td>
                  <td className="num">{cell(r.inCdf, 0)}</td>
                  <td className="num">{cell(r.outUsd, 2)}</td>
                  <td className="num">{cell(r.outCdf, 0)}</td>
                  <td className="num" style={{ fontWeight: 650 }}>{balCell(r.balanceUsd, 2)}</td>
                  <td className="num" style={{ fontWeight: 650 }}>{balCell(r.balanceCdf, 0)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="mgmt-worksheet-total-row">
                <td colSpan={6}>Cash at Hand</td>
                <td className="num">{last ? balCell(last.balanceUsd, 2) : "0.00"}</td>
                <td className="num">{last ? balCell(last.balanceCdf, 0) : "0"}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
