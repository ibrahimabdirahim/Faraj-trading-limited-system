"use client";
import type { CSSProperties } from "react";
import { fmt } from "@/lib/format";
import { formatLocalDate, formatLocalTime } from "@/lib/timezone";
import type { BranchMonthlyPerformanceRow } from "@/lib/metrics";
import type { AppSettings } from "@/lib/settings";
import { MONTH_NAMES, buildBranchPerformanceReportModel, branchPerformanceTotals, hasAdjustedFigure } from "@/lib/branchPerformanceReport";
import { scoreColor } from "./StackedMoney";
import ExportToolbar from "@/components/shared/ExportToolbar";
import Icon from "@/components/shared/Icon";

// Bare number with commas, no repeated "CDF"/"USD" suffix (the column header already says
// which) — negative always red; a non-negative USD figure gets a light accent so the two
// currencies stay visually distinct even without the repeated label. `null` means "not
// applicable" (e.g. a branch's Monthly Profit/Loss submitted in the OTHER currency — see
// lib/branchPerformanceReport.ts's monthlyCell), rendered as "—", never a fabricated 0.
function moneyText(n: number | null): string {
  return n === null ? "—" : fmt(n);
}
function moneyColor(n: number | null, currency: "CDF" | "USD"): string | undefined {
  if (n === null) return "var(--muted)";
  if (n < 0) return "var(--crit)";
  return currency === "USD" ? "var(--info)" : undefined;
}

const TH: CSSProperties = { color: "#fff", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".03em", padding: "6px 8px", whiteSpace: "nowrap", fontSize: 10 };
const SUB_TH: CSSProperties = { ...TH, fontSize: 9.5, fontWeight: 650, padding: "4px 8px" };

function SummaryCard({ icon, accent, label, cdf, usd }: { icon: string; accent: string; label: string; cdf: number; usd: number }) {
  return (
    <div className="report-kpi-card">
      <span className="report-kpi-ico" style={{ background: `color-mix(in srgb, ${accent} 16%, transparent)`, color: accent }}><Icon name={icon} size={16} /></span>
      <div className="report-kpi-body">
        <div className="report-kpi-label">{label}</div>
        <div className="report-kpi-value" style={{ color: moneyColor(cdf, "CDF") }}>{moneyText(cdf)} <span style={{ fontSize: 10.5, fontWeight: 600 }}>CDF</span></div>
        <div className="report-kpi-sub" style={{ color: moneyColor(usd, "USD") }}>{moneyText(usd)} <span style={{ fontWeight: 600 }}>USD</span></div>
      </div>
    </div>
  );
}

// The in-system "Generate Report" preview — a compact, professional, print/export-ready view of
// exactly the same rows the Branch Performance Comparison table already shows, built from the
// same shared model (lib/branchPerformanceReport.ts) its own PDF/Excel export uses, and using
// the same header hierarchy/number formatting/negative-value/total-row conventions as that PDF
// (see PDF_LAYOUT_NOTE there) so the two "look like the same report." Deliberately NOT wired
// into the Reports module/lib/reports.ts's report-type registry and not persisted to Report
// History — see this file's original commit message for why.
export default function BranchPerformanceReportModal({
  rows, month, year, generatedAt, settings, canExport, onClose, onRegenerate, tz,
}: {
  rows: BranchMonthlyPerformanceRow[];
  month: number;
  year: number;
  generatedAt: Date;
  settings: AppSettings;
  tz: string;
  canExport?: boolean;
  onClose: () => void;
  onRegenerate: () => void;
}) {
  // A generated report is a fixed presentational artifact, always ranked by Performance Score —
  // independent of whatever ad-hoc sort the live interactive table happens to have selected.
  const ranked = [...rows].sort((a, b) => b.performanceScore - a.performanceScore);
  const totals = branchPerformanceTotals(ranked);
  const model = buildBranchPerformanceReportModel(ranked, month, year);

  return (
    <div className="overlay report-preview-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: "min(1220px, 97vw)", padding: 0 }}>
        <div style={{ padding: "16px 20px", maxHeight: "88vh", overflowY: "auto" }}>
          {/* Header — brand block left, title block right, compact action buttons far right */}
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 14, flexWrap: "wrap", borderBottom: "2px solid var(--brand)", paddingBottom: 10, marginBottom: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              {settings.companyLogo ? (
                <img src={settings.companyLogo} alt={settings.companyName} style={{ width: 38, height: 38, objectFit: "contain", background: "var(--surface-2)", borderRadius: 8, padding: 3 }} />
              ) : (
                <span className="report-kpi-ico" style={{ width: 38, height: 38, background: "var(--brand-soft)", color: "var(--brand-2)" }}><Icon name="building" size={18} /></span>
              )}
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 800, color: "var(--brand-2)", letterSpacing: ".02em" }}>{settings.companyName.toUpperCase()}</div>
                <div style={{ fontSize: 10, color: "var(--muted)", marginTop: 1 }}>Business Operating System</div>
              </div>
            </div>
            <div style={{ textAlign: "right", flex: "1 1 200px" }}>
              <div style={{ fontSize: 17, fontWeight: 800, color: "var(--text)", letterSpacing: ".01em" }}>BRANCH PERFORMANCE</div>
              <div style={{ fontSize: 12.5, fontWeight: 650, color: "var(--brand)", marginTop: 1 }}>{MONTH_NAMES[month - 1]} {year}</div>
              <div style={{ fontSize: 10, color: "var(--muted)", marginTop: 1 }}>Generated: {formatLocalDate(generatedAt, tz)} · {formatLocalTime(generatedAt, tz, { withZone: true })}</div>
            </div>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              {canExport && ranked.length > 0 && (
                <ExportToolbar filename="branch-performance" title={model.title} columns={model.exportColumns} rows={model.exportRows} pdfLayout={model.pdfLayout} formats={["print", "pdf", "excel"]} />
              )}
              <button type="button" className="btn" onClick={onRegenerate} title="Generate New Report"><Icon name="history" size={13} className="ico" /></button>
              <button type="button" className="btn" onClick={onClose}><Icon name="x" size={13} className="ico" />Close</button>
            </div>
          </div>

          {ranked.length === 0 ? (
            <div className="empty" style={{ padding: "24px 0" }}>No active branches for this period.</div>
          ) : (
            <>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--text)", textTransform: "uppercase", letterSpacing: ".03em", margin: "0 0 8px" }}>Branch Performance Summary</div>
              <div className="report-kpi-grid" style={{ marginBottom: 14, gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))" }}>
                <SummaryCard icon="trendUp" accent="var(--chart-7)" label="Recorded Profit/Loss" cdf={totals.monthlyCdf} usd={totals.monthlyUsd} />
                <SummaryCard icon="transfer" accent="var(--chart-8)" label="Adjustments" cdf={totals.adjustmentCdf} usd={totals.adjustmentUsd} />
                <SummaryCard icon="trendUp" accent="var(--good)" label="Adjusted Profit/Loss" cdf={totals.adjustedCdf} usd={totals.adjustedUsd} />
                <SummaryCard icon="finance" accent="var(--brand)" label="Balance After" cdf={totals.adjustedBalanceCdf} usd={totals.adjustedBalanceUsd} />
                <SummaryCard icon="coins" accent="var(--chart-6)" label="Cash Collected" cdf={totals.cashCdf} usd={totals.cashUsd} />
                <SummaryCard icon="trendDown" accent="var(--chart-8)" label="Expenses" cdf={totals.expenseCdf} usd={totals.expenseUsd} />
              </div>

              <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--text)", textTransform: "uppercase", letterSpacing: ".03em", margin: "0 0 8px" }}>Branch Performance by Branch</div>
              <div className="table-wrap" style={{ marginBottom: 12 }}>
                <table style={{ fontSize: 11.5 }}>
                  <thead>
                    <tr style={{ background: "var(--brand)" }}>
                      <th rowSpan={2} style={{ ...TH, textAlign: "center" }}>#</th>
                      <th rowSpan={2} style={{ ...TH, textAlign: "left" }}>Branch</th>
                      <th colSpan={2} style={{ ...TH, textAlign: "center", borderLeft: "1px solid rgba(255,255,255,.25)" }}>Opening Balance</th>
                      <th colSpan={2} style={{ ...TH, textAlign: "center", borderLeft: "1px solid rgba(255,255,255,.25)" }}>Recorded Profit/Loss</th>
                      <th colSpan={2} style={{ ...TH, textAlign: "center", borderLeft: "1px solid rgba(255,255,255,.25)" }}>Adjustment</th>
                      <th colSpan={2} style={{ ...TH, textAlign: "center", borderLeft: "1px solid rgba(255,255,255,.25)" }}>Adjusted Profit/Loss</th>
                      <th colSpan={2} style={{ ...TH, textAlign: "center", borderLeft: "1px solid rgba(255,255,255,.25)" }}>Balance After</th>
                      <th colSpan={2} style={{ ...TH, textAlign: "center", borderLeft: "1px solid rgba(255,255,255,.25)" }}>Cash Collected</th>
                      <th colSpan={2} style={{ ...TH, textAlign: "center", borderLeft: "1px solid rgba(255,255,255,.25)" }}>Expenses</th>
                      <th rowSpan={2} style={{ ...TH, textAlign: "right", borderLeft: "1px solid rgba(255,255,255,.25)" }}>Received</th>
                      <th rowSpan={2} style={{ ...TH, textAlign: "center" }}>Performance</th>
                      <th rowSpan={2} style={{ ...TH, textAlign: "center" }}>Trend</th>
                    </tr>
                    <tr style={{ background: "var(--brand-2)" }}>
                      <th style={{ ...SUB_TH, textAlign: "right", borderLeft: "1px solid rgba(255,255,255,.25)" }}>CDF</th>
                      <th style={{ ...SUB_TH, textAlign: "right" }}>USD</th>
                      <th style={{ ...SUB_TH, textAlign: "right", borderLeft: "1px solid rgba(255,255,255,.25)" }}>CDF</th>
                      <th style={{ ...SUB_TH, textAlign: "right" }}>USD</th>
                      <th style={{ ...SUB_TH, textAlign: "right", borderLeft: "1px solid rgba(255,255,255,.25)" }}>CDF</th>
                      <th style={{ ...SUB_TH, textAlign: "right" }}>USD</th>
                      <th style={{ ...SUB_TH, textAlign: "right", borderLeft: "1px solid rgba(255,255,255,.25)" }}>CDF</th>
                      <th style={{ ...SUB_TH, textAlign: "right" }}>USD</th>
                      <th style={{ ...SUB_TH, textAlign: "right", borderLeft: "1px solid rgba(255,255,255,.25)" }}>CDF</th>
                      <th style={{ ...SUB_TH, textAlign: "right" }}>USD</th>
                      <th style={{ ...SUB_TH, textAlign: "right", borderLeft: "1px solid rgba(255,255,255,.25)" }}>CDF</th>
                      <th style={{ ...SUB_TH, textAlign: "right" }}>USD</th>
                      <th style={{ ...SUB_TH, textAlign: "right", borderLeft: "1px solid rgba(255,255,255,.25)" }}>CDF</th>
                      <th style={{ ...SUB_TH, textAlign: "right" }}>USD</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ranked.map((r, i) => {
                      const monthlyCdf = r.monthlyProfit?.currency === "CDF" ? r.monthlyProfit.amount : null;
                      const monthlyUsd = r.monthlyProfit?.currency === "USD" ? r.monthlyProfit.amount : null;
                      // Same "—" rules as lib/branchPerformanceReport.ts's export cells.
                      const adjCdf = r.adjustmentCount ? r.adjustmentCdf : null;
                      const adjUsd = r.adjustmentCount ? r.adjustmentUsd : null;
                      const adjustedCdf = hasAdjustedFigure(r, "CDF") ? r.adjustedProfitCdf : null;
                      const adjustedUsd = hasAdjustedFigure(r, "USD") ? r.adjustedProfitUsd : null;
                      const trendUp = r.trendPct >= 0;
                      return (
                        <tr key={r.branchId} style={{ background: i % 2 === 1 ? "var(--surface-2)" : undefined }}>
                          <td className="num" style={{ padding: "5px 8px" }}>{i + 1}</td>
                          <td style={{ padding: "5px 8px", fontWeight: 600 }}>
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                              <span style={{ width: 7, height: 7, borderRadius: 2, background: r.branchColor, display: "inline-block", flexShrink: 0 }} />
                              {r.branchName}
                            </span>
                          </td>
                          <td className="num" style={{ padding: "5px 8px", color: moneyColor(r.adjustedOpeningCdf, "CDF") }}>{moneyText(r.adjustedOpeningCdf)}</td>
                          <td className="num" style={{ padding: "5px 8px", color: moneyColor(r.adjustedOpeningUsd, "USD") }}>{moneyText(r.adjustedOpeningUsd)}</td>
                          <td className="num" style={{ padding: "5px 8px", color: moneyColor(monthlyCdf, "CDF") }}>{moneyText(monthlyCdf)}</td>
                          <td className="num" style={{ padding: "5px 8px", color: moneyColor(monthlyUsd, "USD") }}>{moneyText(monthlyUsd)}</td>
                          <td className="num" style={{ padding: "5px 8px", color: moneyColor(adjCdf, "CDF") }}>{moneyText(adjCdf)}</td>
                          <td className="num" style={{ padding: "5px 8px", color: moneyColor(adjUsd, "USD") }}>{moneyText(adjUsd)}</td>
                          <td className="num" style={{ padding: "5px 8px", color: moneyColor(adjustedCdf, "CDF") }}>{moneyText(adjustedCdf)}</td>
                          <td className="num" style={{ padding: "5px 8px", color: moneyColor(adjustedUsd, "USD") }}>{moneyText(adjustedUsd)}</td>
                          <td className="num" style={{ padding: "5px 8px", color: moneyColor(r.adjustedBalanceCdf, "CDF") }}>{moneyText(r.adjustedBalanceCdf)}</td>
                          <td className="num" style={{ padding: "5px 8px", color: moneyColor(r.adjustedBalanceUsd, "USD") }}>{moneyText(r.adjustedBalanceUsd)}</td>
                          <td className="num" style={{ padding: "5px 8px", color: moneyColor(r.cashCdf, "CDF") }}>{moneyText(r.cashCdf)}</td>
                          <td className="num" style={{ padding: "5px 8px", color: moneyColor(r.cashUsd, "USD") }}>{moneyText(r.cashUsd)}</td>
                          <td className="num" style={{ padding: "5px 8px", color: moneyColor(r.expenseCdf, "CDF") }}>{moneyText(r.expenseCdf)}</td>
                          <td className="num" style={{ padding: "5px 8px", color: moneyColor(r.expenseUsd, "USD") }}>{moneyText(r.expenseUsd)}</td>
                          <td className="num" style={{ padding: "5px 8px" }}>{r.productsReceivedQty ? fmt(r.productsReceivedQty) : "—"}</td>
                          <td className="num" style={{ padding: "5px 8px", textAlign: "center" }}><b style={{ color: scoreColor(r.performanceScore) }}>{r.performanceScore}</b></td>
                          <td className="num" style={{ padding: "5px 8px", textAlign: "center", color: trendUp ? "var(--good)" : "var(--crit)" }}>
                            {trendUp ? "▲" : "▼"} {Math.abs(r.trendPct).toFixed(0)}%
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot className="report-totals-row">
                    <tr>
                      <td style={{ padding: "6px 8px" }}></td>
                      <td style={{ padding: "6px 8px" }}>ALL BRANCHES TOTAL</td>
                      <td style={{ padding: "6px 8px" }}></td>
                      <td style={{ padding: "6px 8px" }}></td>
                      <td className="num" style={{ padding: "6px 8px", color: moneyColor(totals.monthlyCdf, "CDF") }}>{moneyText(totals.monthlyCdf)}</td>
                      <td className="num" style={{ padding: "6px 8px", color: moneyColor(totals.monthlyUsd, "USD") }}>{moneyText(totals.monthlyUsd)}</td>
                      <td className="num" style={{ padding: "6px 8px", color: moneyColor(totals.adjustmentCdf, "CDF") }}>{moneyText(totals.adjustmentCdf)}</td>
                      <td className="num" style={{ padding: "6px 8px", color: moneyColor(totals.adjustmentUsd, "USD") }}>{moneyText(totals.adjustmentUsd)}</td>
                      <td className="num" style={{ padding: "6px 8px", color: moneyColor(totals.adjustedCdf, "CDF") }}>{moneyText(totals.adjustedCdf)}</td>
                      <td className="num" style={{ padding: "6px 8px", color: moneyColor(totals.adjustedUsd, "USD") }}>{moneyText(totals.adjustedUsd)}</td>
                      <td className="num" style={{ padding: "6px 8px", color: moneyColor(totals.adjustedBalanceCdf, "CDF") }}>{moneyText(totals.adjustedBalanceCdf)}</td>
                      <td className="num" style={{ padding: "6px 8px", color: moneyColor(totals.adjustedBalanceUsd, "USD") }}>{moneyText(totals.adjustedBalanceUsd)}</td>
                      <td className="num" style={{ padding: "6px 8px", color: moneyColor(totals.cashCdf, "CDF") }}>{moneyText(totals.cashCdf)}</td>
                      <td className="num" style={{ padding: "6px 8px", color: moneyColor(totals.cashUsd, "USD") }}>{moneyText(totals.cashUsd)}</td>
                      <td className="num" style={{ padding: "6px 8px", color: moneyColor(totals.expenseCdf, "CDF") }}>{moneyText(totals.expenseCdf)}</td>
                      <td className="num" style={{ padding: "6px 8px", color: moneyColor(totals.expenseUsd, "USD") }}>{moneyText(totals.expenseUsd)}</td>
                      <td className="num" style={{ padding: "6px 8px" }}>{fmt(totals.received)}</td>
                      <td className="num" style={{ padding: "6px 8px", textAlign: "center" }}>{totals.avgScore}</td>
                      <td style={{ padding: "6px 8px" }}></td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              <div style={{ background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 12px", fontSize: 10.5, color: "var(--muted)", display: "flex", flexDirection: "column", gap: 2 }}>
                <div><Icon name="info" size={11} style={{ verticalAlign: -1.5, marginRight: 5 }} />All values are shown in CDF and USD — the two currencies are never combined.</div>
                <div style={{ paddingLeft: 16 }}>Negative values are shown in red; Adjusted Profit/Loss = Recorded Profit/Loss + Adjustment (management Profit Adjustments only — never a cash or ledger transaction). Opening Balance → Adjusted Profit/Loss → Balance After is a running chain, carried forward month to month.</div>
                <div style={{ paddingLeft: 16 }}>Performance Score reflects report timeliness and relative cash collected. Trend (%) compares this month against the previous one.</div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
