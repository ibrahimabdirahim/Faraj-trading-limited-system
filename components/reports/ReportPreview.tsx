"use client";
import { useRef, useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, fmtTime, money } from "@/lib/format";
import { buildExecutiveSummary } from "@/lib/reportSummaryText";
import { buildChartSeries } from "@/lib/reportCharts";
import type { ReportTable, StatementSection } from "@/lib/reports";
import type { AppSettings } from "@/lib/settings";
import ReportCharts from "./ReportCharts";

export type ReportPreviewData = { table: ReportTable; settings: AppSettings; meta: { title: string; color: string }; userName: string };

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
    <div className="table-wrap">
      <table>
        <thead><tr>{columns.map((c, i) => <th key={c} style={{ textAlign: numericCols.includes(i) ? "right" : "left" }}>{c}</th>)}</tr></thead>
        <tbody>
          {rows.length === 0 ? (
            <tr><td colSpan={columns.length} className="t-sub" style={{ textAlign: "center", padding: "20px 0" }}>No data for this selection.</td></tr>
          ) : rows.map((row, ri) => (
            <tr key={ri}>{row.map((val, ci) => <td key={ci} className={numericCols.includes(ci) ? "num" : ""} style={{ textAlign: numericCols.includes(ci) ? "right" : "left" }}>{numericCols.includes(ci) && typeof val === "number" ? fmt(val) : String(val)}</td>)}</tr>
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

function SignatureBlock({ label }: { label: string }) {
  return (
    <div style={{ flex: 1, minWidth: 180 }}>
      <div style={{ borderBottom: "1px solid var(--border-strong)", height: 40 }} />
      <div style={{ fontSize: 12, fontWeight: 650, marginTop: 6 }}>{label}</div>
      <div style={{ fontSize: 10.5, color: "var(--muted)", marginTop: 8 }}>Date: ______________________</div>
    </div>
  );
}

export default function ReportPreview({ data, filterLabel, reportNo }: { data: ReportPreviewData; filterLabel: string; reportNo: string }) {
  const { table, settings, meta, userName } = data;
  const bs = table.branchStatement;
  const [fullscreen, setFullscreen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  function toggleFullscreen() {
    if (!fullscreen && rootRef.current?.requestFullscreen) rootRef.current.requestFullscreen().catch(() => {});
    else if (fullscreen && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    setFullscreen((f) => !f);
  }

  const s = table.summary;
  const chartSeries = buildChartSeries(table);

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

            {/* 9. Footer — Prepared By/Approved By + signatures; company name/timestamp are in
                the shared footer below. */}
            <div style={{ display: "flex", gap: 40, flexWrap: "wrap", fontSize: 13 }}>
              <div><span style={{ color: "var(--muted)" }}>Prepared By: </span><b>{bs.submittedBy}</b></div>
              <div><span style={{ color: "var(--muted)" }}>Approved By: </span><b>{bs.approvedBy ?? "Pending"}</b></div>
            </div>
            <div style={{ display: "flex", gap: 40, marginTop: 16, flexWrap: "wrap" }}>
              <SignatureBlock label="Manager Signature" />
              <SignatureBlock label="Approval Signature" />
            </div>
          </>
        ) : (
          <>
            <div className="report-section-title"><Icon name="report" size={15} />Detailed Table</div>
            <DataTable columns={table.columns} rows={table.rows} totals={table.totals} numericCols={table.numericCols} />
            {table.supplierSection && <SectionBlock section={table.supplierSection} />}

            {chartSeries && <ReportCharts series={chartSeries} />}

            <div className="report-section-title" style={{ marginTop: 22 }}><Icon name="file" size={15} />Executive Summary</div>
            <div className="report-exec-summary">{buildExecutiveSummary(table)}</div>

            <div className="report-section-title"><Icon name="bars" size={15} />Key Statistics</div>
            <div className="kpi-grid-v2" style={{ marginBottom: 22 }}>
              <StatCard label="Total Revenue" cdf={s.totalRevenueCdf} usd={s.totalRevenueUsd} tone="good" />
              <StatCard label="Total Expenses" cdf={s.totalExpensesCdf} usd={s.totalExpensesUsd} tone="crit" />
              <StatCard label="Net Cash Position" cdf={s.netCashPositionCdf} usd={s.netCashPositionUsd} tone={s.netCashPositionCdf >= 0 && s.netCashPositionUsd >= 0 ? "good" : "crit"} />
              <StatCard label="Available Cash" cdf={s.totalAvailableCashCdf} usd={s.totalAvailableCashUsd} tone="brand" />
            </div>

            <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 4 }}><b style={{ color: "var(--text-2)" }}>Notes:</b> ______________________________________________________</div>
          </>
        )}

        <div style={{ marginTop: 24, paddingTop: 10, borderTop: "1px solid var(--border)", fontSize: 11, color: "var(--muted)", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
          <span>Generated by Faraj OS · {settings.companyName} · Confidential — for internal business use only</span>
          <span>{fmtDate(new Date())} {fmtTime(new Date())}</span>
        </div>
      </div>
    </div>
  );
}
