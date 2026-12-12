"use client";
import { useMemo, useRef, useState } from "react";
import SortableHeader from "@/components/shared/SortableHeader";
import { sortRows, type SortDir } from "@/lib/useSortableRows";
import { reportCellSortValue, hasRunningBalanceColumn, parseReportMoney } from "@/lib/reportCellSort";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import { fmtDate, fmtReportCell, fmtUsdCell, fmtCdfCell, money, negColor, splitCurrencyParts, uppercaseTotalsCell } from "@/lib/format";
import { formatLocalDate, formatLocalTime } from "@/lib/timezone";
import { profitMarginPct } from "@/lib/reportDerived";
import type { ReportTable, StatementSection } from "@/lib/reports";
import type { AppSettings } from "@/lib/settings";

// `tz` — the configured business timezone (Africa/Lubumbashi by default), resolved server-side
// (getConfiguredTimezone) and passed through the same JSON payload as `table`/`settings` (see
// app/api/reports/[type]/json/route.ts) — genuine INSTANT fields on this document (Generated,
// Printed) must resolve through it via formatLocalDate/formatLocalTime, the exact functions the
// Audit Log itself uses, never the viewer's own browser timezone or the server process's default.
export type ReportPreviewData = { table: ReportTable; settings: AppSettings; meta: { title: string; color: string }; userName: string; viewerName: string; tz: string };

const STATUS_PILL_CLASS: Record<string, string> = { approved: "approved", pending: "pending", missing: "missing" };
function StatusPill({ value }: { value: string }) {
  const cls = STATUS_PILL_CLASS[value.toLowerCase()];
  if (!cls) return <>{value}</>;
  return <span className={`status ${cls}`}><i />{value.charAt(0).toUpperCase() + value.slice(1)}</span>;
}

function DataTable({ columns, rows: unsortedRows, totals, numericCols }: { columns: string[]; rows: (string | number)[][]; totals?: (string | number)[]; numericCols: number[] }) {
  // Header-click sorting through the app's one comparator (sortRows). Only the record rows are
  // reordered — `totals` is a separate <tfoot> and is never touched, so every report figure stays
  // exactly what the builder computed. No initial sort: a report opens in its own order. A ledger
  // with a running balance is never sortable (see hasRunningBalanceColumn).
  const sortable = !hasRunningBalanceColumn(columns);
  const [sort, setSort] = useState<{ col: number; dir: SortDir } | null>(null);
  const rows = useMemo(() => (sort && sortable ? sortRows(unsortedRows, (row) => reportCellSortValue(row[sort.col]), sort.dir) : unsortedRows), [unsortedRows, sort, sortable]);
  const onSort = (key: string) => setSort((prev) => (prev?.col === Number(key) ? { col: prev.col, dir: prev.dir === "asc" ? "desc" : "asc" } : { col: Number(key), dir: "asc" }));
  return (
    <div className="table-wrap">
      <table>
        <thead><tr>{columns.map((c, i) => (sortable
          ? <SortableHeader key={c} label={c} sortKey={String(i)} activeKey={sort ? String(sort.col) : null} dir={sort?.dir ?? "asc"} onSort={onSort} className={numericCols.includes(i) ? "num" : undefined} />
          : <th key={c} style={{ textAlign: numericCols.includes(i) ? "right" : "left" }}>{c}</th>))}</tr></thead>
        <tbody>
          {rows.length === 0 ? (
            <tr><td colSpan={columns.length} className="t-sub" style={{ textAlign: "center", padding: "20px 0" }}>No data for this selection.</td></tr>
          ) : rows.map((row, ri) => (
            <tr key={ri}>{row.map((val, ci) => {
              const isStatus = columns[ci] === "Status" && typeof val === "string";
              const isNumeric = numericCols.includes(ci) && typeof val === "number";
              return (
                <td key={ci} className={numericCols.includes(ci) ? "num" : ""} style={{ textAlign: numericCols.includes(ci) ? "right" : "left", color: isNumeric ? negColor(val as number) : undefined }}>
                  {isStatus ? <StatusPill value={val as string} /> : isNumeric ? fmtReportCell(val as number) : String(val)}
                </td>
              );
            })}</tr>
          ))}
        </tbody>
        {totals && (
          <tfoot className="report-totals-row"><tr>{totals.map((val, ci) => {
            const v = uppercaseTotalsCell(val, ci);
            const parts = typeof v === "string" ? splitCurrencyParts(v) : null;
            const isNumeric = numericCols.includes(ci) && typeof v === "number";
            return (
              <td key={ci} style={{ textAlign: numericCols.includes(ci) ? "right" : "left", color: isNumeric ? negColor(v as number) : undefined }}>
                {parts ? parts.map((p, pi) => (
                  <span key={pi} style={{ color: p.negative ? "var(--crit)" : undefined }}>{pi > 0 ? " · " : ""}{p.text}</span>
                )) : isNumeric ? fmtReportCell(v as number) : String(v)}
              </td>
            );
          })}</tr></tfoot>
        )}
      </table>
    </div>
  );
}

function SectionBlock({ section }: { section: StatementSection }) {
  return (
    <div style={{ marginTop: 18 }}>
      <div className="report-section-title">{section.title}</div>
      <DataTable columns={section.columns} rows={section.rows} totals={section.totals} numericCols={section.numericCols} />
    </div>
  );
}

// Branch/Date/Status/Prepared By/Approved By — the statement's own identity, shown as a plain
// label/value grid (no heading of its own; it sits directly under the header). Mirrors the
// meta band ReportDocument.tsx/the PDF route already draw for this same document.
function MetaBand({ rows }: { rows: [string, string][] }) {
  return (
    <div className="report-kv-grid" style={{ marginBottom: 20 }}>
      {rows.map(([label, value]) => (
        <div key={label} className="report-kv-row"><span>{label}</span><b>{value}</b></div>
      ))}
    </div>
  );
}

function SignatureBlock({ label }: { label: string }) {
  return (
    <div style={{ flex: 1, minWidth: 180 }}>
      <div style={{ borderBottom: "1px solid var(--border-strong)", height: 40 }} />
      <div style={{ fontSize: 12, fontWeight: 650, marginTop: 6 }}>{label}</div>
      <div style={{ fontSize: 10.5, color: "var(--muted)", marginTop: 8 }}>Date: ______________________</div>
    </div>
  );
}

// Same 4-tier thresholds as PerformanceComparisonTable's scoreColor (components/branchProfit) —
// reused here so a branch's Score reads the same everywhere it appears in the app.
function scoreColor(score: number): string {
  if (score >= 85) return "var(--good)";
  if (score >= 65) return "var(--info)";
  if (score >= 40) return "var(--warn)";
  return "var(--crit)";
}

// branchTable()'s columns: Rank, Branch, Manager, Revenue CDF, Revenue USD, Expenses CDF,
// Profit CDF, Products Received, Status (see lib/reports.ts) — "Revenue" here is
// sumRevenueAndExpenses()'s sum of each branch's DailyReport.cashCdf, i.e. Cash Collected.
// Score comes from the sibling branchPerformance section (only present when the report isn't
// narrowed to one branch), matched by branch name since branchTable can be status-filtered
// while branchPerformance never is.
function BranchRankedTable({ table }: { table: ReportTable }) {
  const scoreByBranch = new Map((table.branchPerformance?.rows ?? []).map((r) => [String(r[1]), Number(r[8]) || 0]));
  const totals = table.totals;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>#</th><th>Branch</th><th>Manager</th>
            <th style={{ textAlign: "right" }}>Cash Collected</th>
            <th style={{ textAlign: "right" }}>Expenses</th>
            <th style={{ textAlign: "right" }}>Profit</th>
            <th style={{ textAlign: "right" }}>Margin</th>
            <th>Performance</th>
          </tr>
        </thead>
        <tbody>
          {table.rows.length === 0 ? (
            <tr><td colSpan={8} className="t-sub" style={{ textAlign: "center", padding: "20px 0" }}>No data for this selection.</td></tr>
          ) : table.rows.map((row, i) => {
            const rank = Number(row[0]);
            const branch = String(row[1]);
            const manager = String(row[2]);
            const cashCdf = Number(row[3]);
            const expCdf = Number(row[5]);
            const profitCdf = Number(row[6]);
            const score = scoreByBranch.get(branch) ?? 0;
            const margin = profitMarginPct(cashCdf, profitCdf);
            const rankCls = rank === 1 ? "top1" : rank === 2 ? "top2" : rank === 3 ? "top3" : "";
            return (
              <tr key={i}>
                <td><span className={`rank-badge report-rank-badge ${rankCls}`}>{rank}</span></td>
                <td className="t-name">{branch}</td>
                <td className="t-sub">{manager}</td>
                <td className="num">{money(Math.round(cashCdf), "CDF")}</td>
                <td className="num" style={{ color: "var(--crit)" }}>{money(Math.round(expCdf), "CDF")}</td>
                <td className="num" style={{ color: "var(--good)", fontWeight: 700 }}>{money(Math.round(profitCdf), "CDF")}</td>
                <td className="num">{margin.toFixed(1)}%</td>
                <td>
                  <div className="report-perf-cell">
                    <div className="rank-row-progress"><i style={{ width: `${Math.max(0, Math.min(100, score))}%`, background: scoreColor(score) }} /></div>
                    <b style={{ fontSize: 11, color: scoreColor(score), fontVariantNumeric: "tabular-nums" }}>{score}</b>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
        {totals && (
          <tfoot className="report-totals-row">
            <tr>
              <td colSpan={3}>TOTAL</td>
              <td className="num">{money(Math.round(Number(totals[3])), "CDF")}</td>
              <td className="num">{money(Math.round(Number(totals[5])), "CDF")}</td>
              <td className="num" style={{ color: "var(--good)" }}>{money(Math.round(Number(totals[6])), "CDF")}</td>
              <td className="num">{profitMarginPct(Number(totals[3]), Number(totals[6])).toFixed(1)}%</td>
              <td />
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

// 2026-09-14 "simplify report summary tables to Name + Outstanding Balance" — ONE shared
// screen-only renderer for every simplified summary table (outstanding-balance, branch-settlement,
// customer-balance, declarer-balance, central-stock, declarer-stock, company-expense): each of
// those table builders (lib/reports.ts) now returns exactly the same shape — a Name-ish first
// column plus a "… USD"/"… CDF" pair (one or both, depending on filters.currency — see
// applyCurrencyFilter) — so one generic component handles all seven instead of seven near-
// identical bespoke ones. Column headers/values come straight from `table.columns`/`table.rows`
// (never hardcoded), so this still renders correctly when a currency filter has stripped one of
// the two value columns. `rowIds` (parallel to `rows`, same order — see ReportTable's own comment)
// supplies each row's real entity/product/expense id for the "View" link; a row with no id (or no
// `viewHref` at all) simply shows no link, never a broken one. PDF/Excel/CSV/Print never use this
// component — they read table.columns/rows generically (see ReportDocument.tsx) — so removing a
// column from a table builder is the ONE place that ever needs to change for every export to agree.
// A table builder may hand over a raw number OR an already-formatted string ("$1,200.50", "(1,167,500 FC)"). Number() of the string was "$NaN" / "NaN FC";
// parse it instead, and show "—" (not available) rather than a made-up zero or NaN when it is not an amount at all.
const moneyCell = (cell: string | number | undefined, fmt: (n: number) => string) => { const n = parseReportMoney(cell); return n === null ? "—" : fmt(n); };
function SimplifiedEntityTable({ table, viewHref, viewLabel = "View" }: { table: ReportTable; viewHref?: (id: string) => string; viewLabel?: string }) {
  const totals = table.totals;
  const usdIdx = table.columns.findIndex((c) => c.includes("USD"));
  const cdfIdx = table.columns.findIndex((c) => c.includes("CDF"));
  const colCount = 1 + (usdIdx >= 0 ? 1 : 0) + (cdfIdx >= 0 ? 1 : 0) + (viewHref ? 1 : 0);
  // Same header sorting as DataTable. Each row travels WITH its own id (rowIds is a parallel
  // array), so a "View" link can never end up pointing at a different record after sorting.
  const [sort, setSort] = useState<{ col: number; dir: SortDir } | null>(null);
  const paired = useMemo(() => {
    const pairs = table.rows.map((row, i) => ({ row, id: (table.rowIds ?? [])[i] }));
    return sort ? sortRows(pairs, (p) => reportCellSortValue(p.row[sort.col]), sort.dir) : pairs;
  }, [table.rows, table.rowIds, sort]);
  const onSort = (key: string) => setSort((prev) => (prev?.col === Number(key) ? { col: prev.col, dir: prev.dir === "asc" ? "desc" : "asc" } : { col: Number(key), dir: "asc" }));
  const th = (idx: number, numeric: boolean) => <SortableHeader label={table.columns[idx]} sortKey={String(idx)} activeKey={sort ? String(sort.col) : null} dir={sort?.dir ?? "asc"} onSort={onSort} className={numeric ? "num" : undefined} />;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {th(0, false)}
            {usdIdx >= 0 && th(usdIdx, true)}
            {cdfIdx >= 0 && th(cdfIdx, true)}
            {viewHref && <th></th>}
          </tr>
        </thead>
        <tbody>
          {table.rows.length === 0 ? (
            <tr><td colSpan={colCount} className="t-sub" style={{ textAlign: "center", padding: "20px 0" }}>No data for this selection.</td></tr>
          ) : paired.map(({ row, id }, i) => {
            return (
              <tr key={i}>
                <td className="t-name">{String(row[0])}</td>
                {usdIdx >= 0 && <td className="num">{moneyCell(row[usdIdx], fmtUsdCell)}</td>}
                {cdfIdx >= 0 && <td className="num">{moneyCell(row[cdfIdx], fmtCdfCell)}</td>}
                {viewHref && <td>{id && <Link href={viewHref(id)} className="report-view-link">{viewLabel}</Link>}</td>}
              </tr>
            );
          })}
        </tbody>
        {totals && (
          <tfoot className="report-totals-row">
            <tr>
              <td>TOTAL</td>
              {usdIdx >= 0 && <td className="num">{moneyCell(totals[usdIdx], fmtUsdCell)}</td>}
              {cdfIdx >= 0 && <td className="num">{moneyCell(totals[cdfIdx], fmtCdfCell)}</td>}
              {viewHref && <td></td>}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

// 2026-09-14 "simplify report summary tables" — one "View" destination per simplified slug,
// reusing entirely existing pages: the four entity-balance slugs deep-link to that exact entity's
// own Statement of Account (StatementWorkspace's initialEntityId+autoGenerate — see that file's
// own comment; opening balance, every transaction, running balance, PDF/Excel/CSV/Print all
// already live there, never rebuilt here), company-expense links straight to that expense's own
// existing detail page, and the two stock slugs link to the Inventory page (Central/Declarer
// Stock's own "View" eye-icon there already opens that exact product's detail modal — this
// report has no product detail page of its own to link to, and building a second one would be
// exactly the "duplicate reporting system" this whole cleanup is meant to avoid).
const SIMPLIFIED_VIEW_HREF: Record<string, (id: string) => string> = {
  "outstanding-balance": (id) => `/reports/statements?kind=supplier&supplierId=${id}&auto=1`,
  "branch-settlement": (id) => `/reports/statements?kind=branch&branchId=${id}&auto=1`,
  "customer-balance": (id) => `/reports/statements?kind=customer&customerId=${id}&auto=1`,
  "declarer-balance": (id) => `/reports/statements?kind=declarer&declarerId=${id}&auto=1`,
  "central-stock": () => "/inventory",
  "declarer-stock": () => "/inventory",
};

export default function ReportPreview({ data, filterLabel }: { data: ReportPreviewData; filterLabel: string }) {
  const { table, settings, userName, tz } = data;
  const bs = table.branchStatement;
  const [fullscreen, setFullscreen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  function toggleFullscreen() {
    if (!fullscreen && rootRef.current?.requestFullscreen) rootRef.current.requestFullscreen().catch(() => {});
    else if (fullscreen && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    setFullscreen((f) => !f);
  }

  const isBranchComparison = table.slug === "branch";
  const simplifiedViewHref = SIMPLIFIED_VIEW_HREF[table.slug];
  const now = new Date();
  const contactLine = [settings.companyAddress, settings.companyPhone, settings.companyEmail, settings.companyRegistrationNumber && `Reg. No: ${settings.companyRegistrationNumber}`, settings.companyTaxNumber && `Tax No: ${settings.companyTaxNumber}`].filter(Boolean).join(" · ");

  return (
    <div ref={rootRef} className={`report-preview ${fullscreen ? "fullscreen" : ""}`}>
      <div className="report-preview-toolbar">
        <span style={{ fontSize: 12.5, fontWeight: 650, color: "var(--text-2)" }}><Icon name="eye" size={13} style={{ marginRight: 5, verticalAlign: -2 }} />Preview</span>
        <div className="spacer" />
        <button className="btn" onClick={toggleFullscreen}><Icon name={fullscreen ? "minimize" : "maximize"} size={13} className="ico" />{fullscreen ? "Exit Full Screen" : "Full Screen"}</button>
      </div>

      <div className="report-preview-body">
        <div className="report-preview-head">
          <div className="report-preview-head-brand">
            {settings.companyLogo && <img src={settings.companyLogo} alt={settings.companyName} style={{ width: 44, height: 44, objectFit: "contain", background: "var(--surface-2)", borderRadius: 8, padding: 4 }} />}
            <div>
              <div className="report-preview-company">{settings.companyName}</div>
              {contactLine && <div className="report-preview-contact">{contactLine}</div>}
            </div>
          </div>
          <div className="report-preview-head-doc">
            <div className="report-preview-title">{bs ? `Daily Operations Report — ${bs.branchName}` : table.title}</div>
            <div className="report-preview-meta-line">As of: <b>{formatLocalDate(table.generatedAt, tz)}</b></div>
            <div className="report-preview-meta-line">Period: <b>{table.reportingPeriod}</b></div>
            <div className="report-preview-meta-line">Filters: <b>{filterLabel || "Both currencies"}</b></div>
          </div>
        </div>

        {bs && (
          <MetaBand rows={[
            ["Branch", bs.branchName],
            ["Report Date", fmtDate(bs.reportDate)],
            ["Status", bs.status === "missing" ? "Not submitted" : bs.status[0].toUpperCase() + bs.status.slice(1)],
            ["Prepared By", bs.submittedBy],
            ["Approved By", bs.approvedBy ?? "—"],
          ]} />
        )}

        {bs ? (
          <>
            <SectionBlock section={bs.cashSummary} />
            <SectionBlock section={bs.goodsReceived} />
            <SectionBlock section={bs.supplierReport} />
            <SectionBlock section={bs.expenses} />
            <SectionBlock section={bs.conversions} />

            <div style={{ display: "flex", gap: 40, marginTop: 16, flexWrap: "wrap" }}>
              <SignatureBlock label="Manager Signature" />
              <SignatureBlock label="Approval Signature" />
            </div>
          </>
        ) : (
          <>
            {isBranchComparison && <BranchRankedTable table={table} />}
            {!isBranchComparison && simplifiedViewHref && <SimplifiedEntityTable table={table} viewHref={simplifiedViewHref} />}

            {!isBranchComparison && !simplifiedViewHref && table.tableCaption && <div className="report-section-title">{table.tableCaption}</div>}
            {!isBranchComparison && !simplifiedViewHref && <DataTable columns={table.columns} rows={table.rows} totals={table.totals} numericCols={table.numericCols} />}
            {table.supplierSection && <SectionBlock section={table.supplierSection} />}
            {table.branchPerformance && <SectionBlock section={table.branchPerformance} />}
            {table.missingReportsPanel && <SectionBlock section={table.missingReportsPanel} />}
            {table.branchGoodsSection && <SectionBlock section={table.branchGoodsSection} />}
            {table.expenseBalanceSection && <SectionBlock section={table.expenseBalanceSection} />}
            {/* Expense reports (2026-12-11): which amounts used a historical Finance rate and which have NO rate and are not in the figures — the same lines Print, PDF, Excel and CSV carry. */}
            {(table.slug === "company-expense" || table.slug === "expense") && table.notes?.length ? (
              <div data-testid="report-notes" role="note" style={{ marginTop: 10, fontSize: 12, lineHeight: 1.5, color: "var(--muted)" }}>
                {table.notes.map((n, i) => <div key={i}>{n.replace(/^ — /, "")}</div>)}
                <a href="/finance">Check the Finance exchange-rate history →</a>
              </div>
            ) : null}
          </>
        )}

        <div style={{ marginTop: 24, paddingTop: 10, borderTop: "1px solid var(--border)", fontSize: 11, color: "var(--muted)", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
          <span>Generated by Faraj OS · {settings.companyName} · Prepared by {bs ? bs.submittedBy : userName} · Confidential — for internal business use only</span>
          <span>Report No: {bs?.reportNumber ?? table.documentNo} · {formatLocalDate(now, tz)} {formatLocalTime(now, tz, { withZone: true })}</span>
        </div>
      </div>
    </div>
  );
}
