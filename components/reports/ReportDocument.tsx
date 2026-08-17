import { DOC_THEME, docColor } from "@/lib/docTheme";
import type { AppSettings } from "@/lib/settings";
import type { ReportMeta, ReportTable, StatementSection } from "@/lib/reports";
import { fmt, fmtDate, fmtTime, negColor, splitCurrencyParts, uppercaseTotalsCell } from "@/lib/format";
import { buildChartSpecs } from "@/lib/reportCharts";
import ReportCharts from "./ReportCharts";

// Renders the print view (app/print/[type]/page.tsx) — the printed-on-paper document, using a
// fixed light-theme palette (lib/docTheme.ts) since exports never follow dark mode. The in-app
// on-screen preview is a separate, dark-mode-aware component (components/reports/ReportPreview.tsx)
// that intentionally does NOT reuse this one — see that file for why. generatedAt is typed as
// string | Date since this table has round-tripped through JSON when reused for a stored
// Report History snapshot (see lib/reportHistory.ts).
export type ReportDocumentTable = Omit<ReportTable, "generatedAt"> & { generatedAt: string | Date };

const STATUS_COLOR: Record<string, string> = { approved: DOC_THEME.brand, pending: "#C77300", missing: "#DC2626" };

// Fixed light-theme tone palette for the statement's highlight cards — matches the app's own
// --good-soft/--warn-soft/--crit-soft/--brand-soft hex values (see app/globals.css) so a
// printed document and the live UI read as the same color language.
const TONE: Record<string, { bg: string; fg: string }> = {
  neutral: { bg: "#F1F5F9", fg: "#475569" },
  good: { bg: "#E6F5EC", fg: "#16A34A" },
  warn: { bg: "#FBF0DE", fg: "#C77300" },
  crit: { bg: "#FBE7E7", fg: "#DC2626" },
  brand: { bg: "#E2F1ED", fg: "#0A5D50" },
};

// Renders one cell's value: a negative number gets red text; a composite "CDF x · USD y"
// totals-label string (only ever built by lib/reports.ts's totals rows — see
// splitCurrencyParts's own comment) is split so each currency is colored by its own sign
// instead of the whole string taking one color. `allowComposite` is only passed true for totals
// cells, matching where these composite strings actually occur.
function CellValue({ val, isNumeric, allowComposite }: { val: string | number; isNumeric: boolean; allowComposite?: boolean }) {
  if (isNumeric && typeof val === "number") {
    return <span style={{ color: negColor(val) }}>{fmt(val)}</span>;
  }
  if (allowComposite && typeof val === "string") {
    const parts = splitCurrencyParts(val);
    if (parts) {
      return <>{parts.map((p, i) => <span key={i} style={{ color: p.negative ? "#DC2626" : undefined }}>{i > 0 ? " · " : ""}{p.text}</span>)}</>;
    }
  }
  return <>{String(val)}</>;
}

// CDF and USD rendered as one line, each colored by its own sign — used by the Final Totals
// recap where the underlying figures (not a pre-built string) are available directly.
function DualAmount({ cdf, usd }: { cdf: number; usd: number }) {
  return (
    <>
      <span style={{ color: negColor(cdf) }}>{fmt(Math.round(cdf))} CDF</span>
      {usd !== 0 && <> · <span style={{ color: negColor(usd) }}>${fmt(usd, 2)} USD</span></>}
    </>
  );
}


// One CDF/USD highlight card — Opening Balance, Cash Collected, Closing Balance, etc. CDF and
// USD each color by their OWN sign (falling back to the card's tone color when non-negative),
// matching ReportPreview.tsx's StatCard — a negative figure in one currency never tints the
// other, and never flips the whole card's tone/background.
function StatCard({ label, cdf, usd, tone }: { label: string; cdf: number; usd: number; tone: keyof typeof TONE }) {
  const t = TONE[tone];
  return (
    <div style={{ flex: 1, minWidth: 150, background: t.bg, borderRadius: 10, padding: "12px 16px" }}>
      <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em", color: t.fg, opacity: 0.85 }}>{label}</div>
      <div style={{ fontSize: 17, fontWeight: 800, color: negColor(cdf) ?? t.fg, marginTop: 5 }}>{fmt(Math.round(cdf))} <span style={{ fontSize: 11, fontWeight: 600 }}>CDF</span></div>
      <div style={{ fontSize: 12.5, fontWeight: 600, color: negColor(usd) ?? t.fg, opacity: negColor(usd) ? 1 : 0.85 }}>${fmt(usd, 2)} <span style={{ fontSize: 10, fontWeight: 500 }}>USD</span></div>
    </div>
  );
}

// A single plain-number stat (Products Received, Total Products, Total Transactions) — same
// card shell as StatCard but one figure, no CDF/USD split.
function MiniStat({ label, value }: { label: string; value: number }) {
  return (
    <div style={{ flex: 1, minWidth: 150, background: "#F1F5F9", borderRadius: 10, padding: "12px 16px" }}>
      <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em", color: "#475569", opacity: 0.85 }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 800, color: "#475569", marginTop: 5 }}>{fmt(value)}</div>
    </div>
  );
}

// A titled, bordered table with an optional totals row — the same visual language for every
// itemized section (Expenses, Supplier Payments, Goods Received, the generic Supplier Report).
function SectionTable({ section, brand }: { section: StatementSection; brand: string }) {
  return (
    <div style={{ marginTop: 22 }}>
      <div style={{ fontSize: 13, fontWeight: 700, margin: "0 0 8px", color: DOC_THEME.brandDark }}>{section.title}</div>
      {section.rows.length === 0 ? (
        <div style={{ fontSize: 12, color: DOC_THEME.muted, border: `1px dashed ${DOC_THEME.border}`, borderRadius: 8, padding: "12px 14px" }}>None recorded.</div>
      ) : (
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5 }}>
          <thead>
            <tr>
              {section.columns.map((c, i) => (
                <th key={c} style={{ background: brand, color: "#fff", textAlign: section.numericCols.includes(i) ? "right" : "left", padding: "8px 10px", fontWeight: 600, fontSize: 10.5 }}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {section.rows.map((row, ri) => (
              <tr key={ri} style={{ background: ri % 2 === 1 ? DOC_THEME.bandFill : "transparent" }}>
                {row.map((val, ci) => (
                  <td key={ci} style={{ padding: "7px 10px", textAlign: section.numericCols.includes(ci) ? "right" : "left", borderBottom: `1px solid ${DOC_THEME.border}`, color: DOC_THEME.text }}>
                    <CellValue val={val} isNumeric={section.numericCols.includes(ci)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              {section.totals.map((val, ci) => (
                <td key={ci} style={{ padding: "9px 10px", textAlign: section.numericCols.includes(ci) ? "right" : "left", background: "#E2F1ED", color: DOC_THEME.brandDark, fontWeight: 700, borderTop: `2px solid ${brand}` }}>
                  <CellValue val={uppercaseTotalsCell(val, ci)} isNumeric={section.numericCols.includes(ci)} allowComposite />
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      )}
    </div>
  );
}

function SignatureBlock({ label }: { label: string }) {
  return (
    <div style={{ flex: 1 }}>
      <div style={{ borderBottom: `1px solid ${DOC_THEME.text}`, height: 40 }} />
      <div style={{ fontSize: 11.5, fontWeight: 650, marginTop: 6, color: DOC_THEME.text }}>{label}</div>
      <div style={{ fontSize: 10, color: DOC_THEME.muted, marginTop: 10 }}>Date: ______________________</div>
    </div>
  );
}

export default function ReportDocument({ table, settings, meta, userName, filterLabel }: { table: ReportDocumentTable; settings: AppSettings; meta: ReportMeta; userName: string; filterLabel: string }) {
  const brand = docColor(meta.color);
  const colCount = table.columns.length;
  const bs = table.branchStatement;
  const now = new Date();
  const chartSpecs = bs ? [] : buildChartSpecs(table as unknown as ReportTable);

  return (
    <div style={{ fontFamily: "var(--sans, system-ui, sans-serif)", color: DOC_THEME.text }}>
      {/* Company header — logo, name, contact line, document title/As of/Period/Filters. A
          clean white header (no colored band) reads as a professional financial document, not
          a dashboard card. thead/tfoot repeat on every printed page — the standard, reliable
          cross-browser trick for print pagination (a lone position:fixed header does not
          repeat consistently). */}
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
        <thead>
          <tr>
            <th colSpan={colCount} style={{ padding: 0, border: "none" }}>
              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, borderBottom: `2px solid ${brand}`, paddingBottom: 14, marginBottom: bs ? 14 : 16, fontWeight: 400, textAlign: "left" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  {settings.companyLogo ? (
                    <img src={settings.companyLogo} alt={settings.companyName} style={{ width: 46, height: 46, objectFit: "contain", background: DOC_THEME.bandFill, borderRadius: 8, padding: 4 }} />
                  ) : null}
                  <div>
                    <div style={{ fontSize: 17, fontWeight: 750, color: DOC_THEME.text }}>{settings.companyName}</div>
                    {bs && <div style={{ fontSize: 10.5, color: DOC_THEME.muted, marginTop: 1 }}>Faraj OS – Business Operating System</div>}
                    <div style={{ fontSize: 10.5, color: DOC_THEME.muted, marginTop: 2 }}>
                      {[settings.companyAddress, settings.companyPhone, settings.companyEmail, settings.companyRegistrationNumber && `Reg. No: ${settings.companyRegistrationNumber}`, settings.companyTaxNumber && `Tax No: ${settings.companyTaxNumber}`].filter(Boolean).join("  ·  ")}
                    </div>
                  </div>
                </div>
                <div style={{ textAlign: "right", fontSize: 11.5, color: DOC_THEME.text }}>
                  <div style={{ fontSize: 14.5, fontWeight: 700, marginBottom: 4 }}>{bs ? `Daily Operations Report — ${bs.branchName}` : table.title}</div>
                  <div>As of: <b>{fmtDate(table.generatedAt)}</b></div>
                  <div>Period: <b>{table.reportingPeriod}</b></div>
                  <div>Filters: <b>{filterLabel || "Both currencies"}</b></div>
                </div>
              </div>

              {/* Report metadata strip — Branch Name, Report Date, Submitted By, Approved By,
                  Status, all in one glance, so it's never ambiguous which branch/day/state this
                  statement covers. Only shown for a single-branch, single-day Daily Report. */}
              {bs && (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: "10px 18px", background: DOC_THEME.bandFill, border: `1px solid ${DOC_THEME.border}`, borderRadius: 10, padding: "14px 18px", marginBottom: 16, textAlign: "left" }}>
                  <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em", color: DOC_THEME.muted }}>📍 Branch</div><div style={{ fontSize: 14, fontWeight: 750, marginTop: 2 }}>{bs.branchName}</div></div>
                  <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em", color: DOC_THEME.muted }}>Report Date</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{fmtDate(bs.reportDate)}</div></div>
                  <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em", color: DOC_THEME.muted }}>Report Status</div><div style={{ fontSize: 13, fontWeight: 700, marginTop: 2, color: STATUS_COLOR[bs.status], textTransform: "capitalize" }}>{bs.status === "missing" ? "Not submitted" : bs.status}</div></div>
                  <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em", color: DOC_THEME.muted }}>Prepared By</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{bs.submittedBy}</div></div>
                  <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em", color: DOC_THEME.muted }}>Approved By</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{bs.approvedBy ?? "—"}</div></div>
                  <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em", color: DOC_THEME.muted }}>Generated</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{fmtDate(table.generatedAt)} {fmtTime(table.generatedAt)}</div></div>
                </div>
              )}
            </th>
          </tr>
          {!bs && (
            <tr>
              {table.columns.map((c, i) => (
                <th key={c} style={{ background: brand, color: "#fff", textAlign: table.numericCols.includes(i) ? "right" : "left", padding: "9px 12px", fontWeight: 600, fontSize: 12 }}>{c}</th>
              ))}
            </tr>
          )}
        </thead>
        {!bs && (
          <>
            <tbody>
              {table.rows.map((row, ri) => (
                <tr key={ri} style={{ background: ri % 2 === 1 ? DOC_THEME.bandFill : "transparent" }}>
                  {row.map((val, ci) => {
                    const isStatus = table.columns[ci] === "Status" && typeof val === "string" && STATUS_COLOR[val];
                    return (
                      <td key={ci} style={{ padding: "8px 12px", textAlign: table.numericCols.includes(ci) ? "right" : "left", borderBottom: `1px solid ${DOC_THEME.border}`, color: isStatus ? STATUS_COLOR[val as string] : DOC_THEME.text, fontWeight: isStatus ? 600 : 400, textTransform: isStatus ? "capitalize" : "none" }}>
                        <CellValue val={val} isNumeric={table.numericCols.includes(ci)} />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
            <tfoot>
              {table.totals && (
                <tr>
                  {table.totals.map((val, ci) => (
                    <td key={ci} style={{ padding: "10px 12px", textAlign: table.numericCols.includes(ci) ? "right" : "left", background: "#E2F1ED", color: DOC_THEME.brandDark, fontWeight: 700, borderTop: `2px solid ${brand}` }}>
                      <CellValue val={uppercaseTotalsCell(val, ci)} isNumeric={table.numericCols.includes(ci)} allowComposite />
                    </td>
                  ))}
                </tr>
              )}
            </tfoot>
          </>
        )}
      </table>

      {bs ? (
        <>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
            <StatCard label="Opening Cash" cdf={bs.openingCdf} usd={bs.openingUsd} tone="neutral" />
            <StatCard label="Cash Collected" cdf={bs.cashCollectedCdf} usd={bs.cashCollectedUsd} tone="good" />
            <StatCard label="Expenses" cdf={bs.expensesCdf} usd={bs.expensesUsd} tone="crit" />
            <StatCard label="Supplier Payments" cdf={bs.paymentsCdf} usd={bs.paymentsUsd} tone="warn" />
            <StatCard label="Currency Conversions" cdf={bs.conversionsCdf} usd={bs.conversionsUsd} tone="neutral" />
            <StatCard label="Closing Cash" cdf={bs.closingCdf} usd={bs.closingUsd} tone="brand" />
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <MiniStat label="Products Received" value={bs.productsReceivedQty} />
            <MiniStat label="Total Products" value={bs.distinctProductsReceived} />
            <MiniStat label="Total Transactions" value={bs.transactionCount} />
          </div>

          {/* 3. Cash Summary */}
          <SectionTable section={bs.cashSummary} brand={brand} />

          {/* 4. Products Received */}
          <SectionTable section={bs.goodsReceived} brand={brand} />

          {/* 5. Supplier Report (merged in — see BranchStatement) */}
          <SectionTable section={bs.supplierReport} brand={brand} />

          {/* 6. Expenses */}
          <SectionTable section={bs.expenses} brand={brand} />

          {/* 7. Currency Conversion Summary */}
          <SectionTable section={bs.conversions} brand={brand} />

          {/* 8. Final Totals */}
          <div style={{ fontSize: 13, fontWeight: 700, margin: "22px 0 8px", color: DOC_THEME.brandDark }}>Final Totals</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px 24px", border: `1px solid ${DOC_THEME.border}`, borderRadius: 6, padding: "12px 14px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}><span style={{ color: DOC_THEME.muted }}>Total Cash Collected</span><span style={{ fontWeight: 700 }}><DualAmount cdf={bs.cashCollectedCdf} usd={bs.cashCollectedUsd} /></span></div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}><span style={{ color: DOC_THEME.muted }}>Total Expenses</span><span style={{ fontWeight: 700 }}><DualAmount cdf={bs.expensesCdf} usd={bs.expensesUsd} /></span></div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}><span style={{ color: DOC_THEME.muted }}>Total Supplier Payments</span><span style={{ fontWeight: 700 }}><DualAmount cdf={bs.paymentsCdf} usd={bs.paymentsUsd} /></span></div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}><span style={{ color: DOC_THEME.muted }}>Closing Cash Balance (CDF)</span><span style={{ fontWeight: 700, color: negColor(bs.closingCdf) }}>{fmt(Math.round(bs.closingCdf))} CDF</span></div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}><span style={{ color: DOC_THEME.muted }}>Closing Cash Balance (USD)</span><span style={{ fontWeight: 700, color: negColor(bs.closingUsd) }}>${fmt(bs.closingUsd, 2)}</span></div>
          </div>

          <div style={{ display: "flex", gap: 40, marginTop: 16, flexWrap: "wrap" }}>
            <SignatureBlock label="Manager Signature" />
            <SignatureBlock label="Approval Signature" />
          </div>
        </>
      ) : (
        <>
          {table.supplierSection && <SectionTable section={table.supplierSection} brand={brand} />}
          {table.branchPerformance && <SectionTable section={table.branchPerformance} brand={brand} />}
          {table.missingReportsPanel && <SectionTable section={table.missingReportsPanel} brand={brand} />}
          {chartSpecs.length > 0 && <div style={{ marginTop: 22 }}><ReportCharts specs={chartSpecs} /></div>}
        </>
      )}

      <div style={{ marginTop: 20, paddingTop: 8, borderTop: `1px solid ${DOC_THEME.border}`, fontSize: 10.5, color: DOC_THEME.muted, display: "flex", justifyContent: "space-between" }}>
        <span>Generated by Faraj OS · {settings.companyName} · Prepared by {bs ? bs.submittedBy : userName} · Confidential — for internal business use only</span>
        <span>Report No: {bs?.reportNumber ?? table.documentNo} · {fmtDate(now)} {fmtTime(now)}</span>
      </div>
    </div>
  );
}
