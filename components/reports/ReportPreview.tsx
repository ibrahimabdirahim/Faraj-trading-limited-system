"use client";
import { useRef, useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, fmtTime, money } from "@/lib/format";
import { buildExecutiveSummary } from "@/lib/reportSummaryText";
import { buildChartSpecs } from "@/lib/reportCharts";
import { profitMarginPct } from "@/lib/reportDerived";
import type { ReportTable, StatementSection } from "@/lib/reports";
import type { AppSettings } from "@/lib/settings";
import ReportCharts from "./ReportCharts";

export type ReportPreviewData = { table: ReportTable; settings: AppSettings; meta: { title: string; color: string }; userName: string; viewerName: string };

const STATUS_PILL_CLASS: Record<string, string> = { approved: "approved", pending: "pending", missing: "missing" };
function StatusPill({ value }: { value: string }) {
  const cls = STATUS_PILL_CLASS[value.toLowerCase()];
  if (!cls) return <>{value}</>;
  return <span className={`status ${cls}`}><i />{value.charAt(0).toUpperCase() + value.slice(1)}</span>;
}

const TONE: Record<string, { bg: string; fg: string }> = {
  neutral: { bg: "var(--surface-2)", fg: "var(--text-2)" },
  good: { bg: "var(--good-soft)", fg: "var(--good)" },
  warn: { bg: "var(--warn-soft)", fg: "var(--warn)" },
  crit: { bg: "var(--crit-soft)", fg: "var(--crit)" },
  brand: { bg: "var(--brand-soft)", fg: "var(--brand-2)" },
};

function StatCard({ label, cdf, usd, tone }: { label: string; cdf: number; usd: number; tone: keyof typeof TONE }) {
  const t = TONE[tone];
  return (
    <div style={{ flex: 1, minWidth: 150, background: t.bg, borderRadius: 10, padding: "12px 16px" }}>
      <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em", color: t.fg, opacity: 0.9 }}>{label}</div>
      <div style={{ fontSize: 17, fontWeight: 800, color: t.fg, marginTop: 5 }}>{money(Math.round(cdf), "CDF")}</div>
      <div style={{ fontSize: 12.5, fontWeight: 600, color: t.fg, opacity: 0.85 }}>{money(usd, "USD")}</div>
    </div>
  );
}

function DataTable({ columns, rows, totals, numericCols }: { columns: string[]; rows: (string | number)[][]; totals?: (string | number)[]; numericCols: number[] }) {
  return (
    <div className="table-wrap report-table-zebra">
      <table>
        <thead><tr>{columns.map((c, i) => <th key={c} style={{ textAlign: numericCols.includes(i) ? "right" : "left" }}>{c}</th>)}</tr></thead>
        <tbody>
          {rows.length === 0 ? (
            <tr><td colSpan={columns.length} className="t-sub" style={{ textAlign: "center", padding: "20px 0" }}>No data for this selection.</td></tr>
          ) : rows.map((row, ri) => (
            <tr key={ri}>{row.map((val, ci) => {
              const isStatus = columns[ci] === "Status" && typeof val === "string";
              return (
                <td key={ci} className={numericCols.includes(ci) ? "num" : ""} style={{ textAlign: numericCols.includes(ci) ? "right" : "left" }}>
                  {isStatus ? <StatusPill value={val as string} /> : numericCols.includes(ci) && typeof val === "number" ? fmt(val) : String(val)}
                </td>
              );
            })}</tr>
          ))}
        </tbody>
        {totals && (
          <tfoot><tr>{totals.map((val, ci) => <td key={ci} style={{ fontWeight: 700, textAlign: numericCols.includes(ci) ? "right" : "left" }}>{numericCols.includes(ci) && typeof val === "number" ? fmt(val) : String(val)}</td>)}</tr></tfoot>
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

function MiniStat({ label, value }: { label: string; value: number }) {
  return (
    <div style={{ flex: 1, minWidth: 150, background: "var(--surface-2)", borderRadius: 10, padding: "12px 16px" }}>
      <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em", color: "var(--text-2)", opacity: 0.9 }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 800, color: "var(--text-2)", marginTop: 5 }}>{fmt(value)}</div>
    </div>
  );
}

// Prepared/Approved/Printed By + Printed Date — only what's real (no "Reviewed By"/"Version",
// neither is a workflow concept that exists anywhere in this app).
function AuditInfoBlock({ rows }: { rows: [string, string][] }) {
  return (
    <div style={{ marginTop: 20 }}>
      <div className="report-section-title">Audit Information</div>
      <div className="report-kv-grid">
        {rows.map(([label, value]) => (
          <div key={label} className="report-kv-row"><span>{label}</span><b>{value}</b></div>
        ))}
      </div>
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

function KpiCard({ icon, label, value, sub, accent }: { icon: string; label: string; value: string; sub?: string; accent: string }) {
  return (
    <div className="report-kpi-card">
      <div className="report-kpi-ico" style={{ background: `color-mix(in srgb, ${accent} 16%, transparent)`, color: accent }}><Icon name={icon} size={16} /></div>
      <div className="report-kpi-body">
        <div className="report-kpi-label">{label}</div>
        <div className="report-kpi-value">{value}</div>
        {sub && <div className="report-kpi-sub">{sub}</div>}
      </div>
    </div>
  );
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
    <div className="table-wrap report-table-zebra">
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
          <tfoot>
            <tr>
              <td colSpan={3} style={{ fontWeight: 700 }}>Total</td>
              <td className="num" style={{ fontWeight: 700 }}>{money(Math.round(Number(totals[3])), "CDF")}</td>
              <td className="num" style={{ fontWeight: 700 }}>{money(Math.round(Number(totals[5])), "CDF")}</td>
              <td className="num" style={{ fontWeight: 700, color: "var(--good)" }}>{money(Math.round(Number(totals[6])), "CDF")}</td>
              <td className="num" style={{ fontWeight: 700 }}>{profitMarginPct(Number(totals[3]), Number(totals[6])).toFixed(1)}%</td>
              <td />
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

// outstandingBalanceTable()'s columns: Supplier, Company, Purchases CDF, Payments CDF,
// Outstanding CDF, Purchases USD, Payments USD, Outstanding USD, Days Overdue (see
// lib/reports.ts) — shows the 4 columns the Supplier Report spec asks for (no "Opening Balance":
// no such field exists anywhere in the schema, see lib/reportCategories.ts's design notes).
function SupplierBalanceTable({ table }: { table: ReportTable }) {
  const totals = table.totals;
  const sorted = [...table.rows].sort((a, b) => Number(b[4]) - Number(a[4]));
  return (
    <div className="table-wrap report-table-zebra">
      <table>
        <thead>
          <tr>
            <th>Supplier</th>
            <th style={{ textAlign: "right" }}>Purchases (CDF)</th>
            <th style={{ textAlign: "right" }}>Paid (CDF)</th>
            <th style={{ textAlign: "right" }}>Outstanding (CDF)</th>
          </tr>
        </thead>
        <tbody>
          {sorted.length === 0 ? (
            <tr><td colSpan={4} className="t-sub" style={{ textAlign: "center", padding: "20px 0" }}>No supplier balances for this selection.</td></tr>
          ) : sorted.map((row, i) => {
            const outstanding = Number(row[4]);
            return (
              <tr key={i}>
                <td className="t-name">{String(row[0])}</td>
                <td className="num">{money(Math.round(Number(row[2])), "CDF")}</td>
                <td className="num" style={{ color: "var(--good)" }}>{money(Math.round(Number(row[3])), "CDF")}</td>
                <td className="num" style={{ fontWeight: 700, color: outstanding > 0 ? "var(--crit)" : "var(--good)" }}>{money(Math.round(outstanding), "CDF")}</td>
              </tr>
            );
          })}
        </tbody>
        {totals && (
          <tfoot>
            <tr>
              <td style={{ fontWeight: 700 }}>Total</td>
              <td className="num" style={{ fontWeight: 700 }}>{money(Math.round(Number(totals[2])), "CDF")}</td>
              <td className="num" style={{ fontWeight: 700, color: "var(--good)" }}>{money(Math.round(Number(totals[3])), "CDF")}</td>
              <td className="num" style={{ fontWeight: 700, color: Number(totals[4]) > 0 ? "var(--crit)" : "var(--good)" }}>{money(Math.round(Number(totals[4])), "CDF")}</td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

export default function ReportPreview({ data, filterLabel, reportNo }: { data: ReportPreviewData; filterLabel: string; reportNo: string }) {
  const { table, settings, meta, userName, viewerName } = data;
  const bs = table.branchStatement;
  const [fullscreen, setFullscreen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  function toggleFullscreen() {
    if (!fullscreen && rootRef.current?.requestFullscreen) rootRef.current.requestFullscreen().catch(() => {});
    else if (fullscreen && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    setFullscreen((f) => !f);
  }

  const s = table.summary;
  const chartSpecs = bs ? [] : buildChartSpecs(table);
  const isBranchComparison = table.slug === "branch";
  const isSupplierReport = table.slug === "outstanding-balance";
  const totals = table.totals;
  const flagshipCashCdf = Number(totals?.[3] ?? 0);
  const flagshipCashUsd = Number(totals?.[4] ?? 0);
  const flagshipExpCdf = Number(totals?.[5] ?? 0);
  const flagshipProfitCdf = Number(totals?.[6] ?? 0);
  const flagshipMargin = profitMarginPct(flagshipCashCdf, flagshipProfitCdf);
  const supplierPurchasesCdf = Number(totals?.[2] ?? 0);
  const supplierPaidCdf = Number(totals?.[3] ?? 0);
  const supplierOutstandingCdf = Number(totals?.[4] ?? 0);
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
        <div className="report-preview-head" style={{ background: `linear-gradient(135deg, ${meta.color}, var(--brand-2))` }}>
          {settings.companyLogo && <img src={settings.companyLogo} alt={settings.companyName} style={{ width: 46, height: 46, objectFit: "contain", background: "#fff", borderRadius: 8, padding: 4 }} />}
          <div style={{ flex: 1, minWidth: 200 }}>
            <div style={{ fontSize: 18, fontWeight: 700 }}>{settings.companyName}</div>
            {bs && <div style={{ fontSize: 10.5, opacity: 0.85, marginTop: 1 }}>Faraj OS – Business Operating System</div>}
            <div style={{ fontSize: 12, opacity: 0.9, marginTop: 2 }}>{bs ? `Daily Operations Report — ${bs.branchName}` : table.title}</div>
            {contactLine && <div style={{ fontSize: 10.5, opacity: 0.85, marginTop: 2 }}>{contactLine}</div>}
          </div>
          <div style={{ textAlign: "right", fontSize: 11.5, opacity: 0.95 }}>
            <div>Report No: {bs?.reportNumber ?? reportNo}</div>
            <div>Period: {table.reportingPeriod}</div>
            <div>Generated {fmtDate(table.generatedAt)} {fmtTime(table.generatedAt)}</div>
          </div>
        </div>

        <div className="report-preview-meta">
          <div className="report-preview-meta-item"><span>Prepared By</span><b>{bs ? bs.submittedBy : userName}</b></div>
          <div className="report-preview-meta-item"><span>Generated</span><b>{fmtDate(table.generatedAt)} {fmtTime(table.generatedAt)}</b></div>
          <div className="report-preview-meta-item"><span>Selected Date Range</span><b>{table.reportingPeriod}</b></div>
          <div className="report-preview-meta-item">
            <span>Selected Filters</span>
            <div className="report-filter-chips">{(filterLabel ? filterLabel.split(" · ") : ["All time · Both currencies"]).map((f) => <span key={f} className="report-filter-chip">{f}</span>)}</div>
          </div>
        </div>

        {bs ? (
          <>
            {/* 2. Executive Summary */}
            <div className="report-section-title"><Icon name="file" size={15} />Executive Summary</div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 10 }}>
              <StatCard label="Opening Cash" cdf={bs.openingCdf} usd={bs.openingUsd} tone="neutral" />
              <StatCard label="Cash Collected" cdf={bs.cashCollectedCdf} usd={bs.cashCollectedUsd} tone="good" />
              <StatCard label="Expenses" cdf={bs.expensesCdf} usd={bs.expensesUsd} tone="crit" />
              <StatCard label="Supplier Payments" cdf={bs.paymentsCdf} usd={bs.paymentsUsd} tone="warn" />
              <StatCard label="Currency Conversions" cdf={bs.conversionsCdf} usd={bs.conversionsUsd} tone={bs.conversionsCdf >= 0 && bs.conversionsUsd >= 0 ? "good" : "crit"} />
              <StatCard label="Closing Cash" cdf={bs.closingCdf} usd={bs.closingUsd} tone="brand" />
            </div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 22 }}>
              <MiniStat label="Products Received" value={bs.productsReceivedQty} />
              <MiniStat label="Total Products" value={bs.distinctProductsReceived} />
              <MiniStat label="Total Transactions" value={bs.transactionCount} />
            </div>

            {/* 3. Cash Summary */}
            <SectionBlock section={bs.cashSummary} />
            {/* 4. Products Received */}
            <SectionBlock section={bs.goodsReceived} />
            {/* 5. Supplier Report (merged in) */}
            <SectionBlock section={bs.supplierReport} />
            {/* 6. Expenses */}
            <SectionBlock section={bs.expenses} />
            {/* 7. Currency Conversion Summary */}
            <SectionBlock section={bs.conversions} />

            {/* 8. Final Totals */}
            <div className="report-section-title" style={{ marginTop: 22 }}><Icon name="bars" size={15} />Final Totals</div>
            <div className="kpi-grid-v2" style={{ marginBottom: 22 }}>
              <StatCard label="Total Cash Collected" cdf={bs.cashCollectedCdf} usd={bs.cashCollectedUsd} tone="good" />
              <StatCard label="Total Expenses" cdf={bs.expensesCdf} usd={bs.expensesUsd} tone="crit" />
              <StatCard label="Total Supplier Payments" cdf={bs.paymentsCdf} usd={bs.paymentsUsd} tone="warn" />
              <StatCard label="Closing Cash Balance" cdf={bs.closingCdf} usd={bs.closingUsd} tone="brand" />
            </div>

            {/* 9. Footer — Audit Information + signatures; company name/timestamp are in the
                shared footer below. */}
            <AuditInfoBlock rows={[
              ["Prepared By", bs.submittedBy],
              ["Approved By", bs.approvedBy ?? "Pending"],
              ["Printed By", viewerName],
              ["Printed Date", `${fmtDate(now)} ${fmtTime(now)}`],
            ]} />
            <div style={{ display: "flex", gap: 40, marginTop: 16, flexWrap: "wrap" }}>
              <SignatureBlock label="Manager Signature" />
              <SignatureBlock label="Approval Signature" />
            </div>
          </>
        ) : (
          <>
            {isBranchComparison && (
              <>
                <div className="report-section-title"><Icon name="bars" size={15} />Branch Comparison</div>
                <div className="report-kpi-grid" style={{ marginBottom: 16 }}>
                  <KpiCard icon="coins" label="Cash Collected" value={money(Math.round(flagshipCashCdf), "CDF")} sub={flagshipCashUsd ? money(flagshipCashUsd, "USD") : undefined} accent="var(--chart-6)" />
                  <KpiCard icon="trendDown" label="Expenses" value={money(Math.round(flagshipExpCdf), "CDF")} accent="var(--chart-8)" />
                  <KpiCard icon="trendUp" label="Profit" value={money(Math.round(flagshipProfitCdf), "CDF")} accent="var(--chart-7)" />
                  <KpiCard icon="trophy" label="Profit Margin" value={`${flagshipMargin.toFixed(1)}%`} sub="of cash collected" accent="var(--chart-3)" />
                </div>
                <BranchRankedTable table={table} />
                {chartSpecs.length > 0 && <div style={{ marginTop: 18 }}><ReportCharts specs={chartSpecs} /></div>}
              </>
            )}

            {isSupplierReport && (
              <>
                <div className="report-section-title"><Icon name="users" size={15} />Supplier Report</div>
                <div className="report-kpi-grid" style={{ marginBottom: 16 }}>
                  <KpiCard icon="file" label="Total Purchases" value={money(Math.round(supplierPurchasesCdf), "CDF")} accent="var(--chart-6)" />
                  <KpiCard icon="transfer" label="Total Paid" value={money(Math.round(supplierPaidCdf), "CDF")} accent="var(--chart-1)" />
                  <KpiCard icon="alert" label="Total Outstanding" value={money(Math.round(supplierOutstandingCdf), "CDF")} accent="var(--chart-8)" />
                </div>
                <SupplierBalanceTable table={table} />
                {chartSpecs.length > 0 && <div style={{ marginTop: 18 }}><ReportCharts specs={chartSpecs} /></div>}
              </>
            )}

            <div className="report-section-title" style={{ marginTop: isBranchComparison || isSupplierReport ? 26 : 0 }}><Icon name="report" size={15} />Detailed Table</div>
            <DataTable columns={table.columns} rows={table.rows} totals={table.totals} numericCols={table.numericCols} />
            {table.supplierSection && <SectionBlock section={table.supplierSection} />}
            {table.branchPerformance && <SectionBlock section={table.branchPerformance} />}
            {table.missingReportsPanel && <SectionBlock section={table.missingReportsPanel} />}

            {!isBranchComparison && !isSupplierReport && chartSpecs.length > 0 && <div style={{ marginTop: 18 }}><ReportCharts specs={chartSpecs} /></div>}

            <div className="report-section-title" style={{ marginTop: 22 }}><Icon name="file" size={15} />Executive Summary</div>
            <div className="report-exec-summary">{buildExecutiveSummary(table)}</div>

            {!isBranchComparison && !isSupplierReport && (
              <>
                <div className="report-section-title"><Icon name="bars" size={15} />Key Statistics</div>
                <div className="kpi-grid-v2" style={{ marginBottom: s.missingReportsCount !== undefined ? 12 : 22 }}>
                  <StatCard label="Total Revenue" cdf={s.totalRevenueCdf} usd={s.totalRevenueUsd} tone="good" />
                  <StatCard label="Total Expenses" cdf={s.totalExpensesCdf} usd={s.totalExpensesUsd} tone="crit" />
                  <StatCard label="Net Cash Position" cdf={s.netCashPositionCdf} usd={s.netCashPositionUsd} tone={s.netCashPositionCdf >= 0 && s.netCashPositionUsd >= 0 ? "good" : "crit"} />
                  <StatCard label="Available Cash" cdf={s.totalAvailableCashCdf} usd={s.totalAvailableCashUsd} tone="brand" />
                </div>
              </>
            )}

            {s.missingReportsCount !== undefined && (
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 22 }}>
                <MiniStat label="Approved Reports" value={s.approvedReportsCount ?? 0} />
                <MiniStat label="Pending Reports" value={s.pendingReportsCount ?? 0} />
                <MiniStat label="Missing Reports" value={s.missingReportsCount ?? 0} />
              </div>
            )}

            <AuditInfoBlock rows={[
              ["Prepared By", userName],
              ["Printed By", viewerName],
              ["Printed Date", `${fmtDate(now)} ${fmtTime(now)}`],
            ]} />

            <div style={{ fontSize: 11.5, color: "var(--muted)", margin: "16px 0 4px" }}><b style={{ color: "var(--text-2)" }}>Notes:</b> ______________________________________________________</div>
          </>
        )}

        <div style={{ marginTop: 24, paddingTop: 10, borderTop: "1px solid var(--border)", fontSize: 11, color: "var(--muted)", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
          <span>Generated by Faraj OS · {settings.companyName} · Confidential — for internal business use only</span>
          <span>{fmtDate(now)} {fmtTime(now)}</span>
        </div>
      </div>
    </div>
  );
}
