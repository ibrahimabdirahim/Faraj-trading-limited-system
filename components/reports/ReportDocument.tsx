import { DOC_THEME, docColor } from "@/lib/docTheme";
import type { AppSettings } from "@/lib/settings";
import type { ReportMeta, ReportTable, StatementSection } from "@/lib/reports";
import { fmtDate, fmtReportCell, negColor, splitCurrencyParts, uppercaseTotalsCell } from "@/lib/format";
import { formatLocalDate, formatLocalTime } from "@/lib/timezone";

// Renders the print view (app/print/[type]/page.tsx) — the printed-on-paper document, using a
// fixed light-theme palette (lib/docTheme.ts) since exports never follow dark mode. The in-app
// on-screen preview is a separate, dark-mode-aware component (components/reports/ReportPreview.tsx)
// that intentionally does NOT reuse this one — see that file for why. generatedAt is typed as
// string | Date since this table has round-tripped through JSON when reused for a stored
// Report History snapshot (see lib/reportHistory.ts).
export type ReportDocumentTable = Omit<ReportTable, "generatedAt"> & { generatedAt: string | Date };

const STATUS_COLOR: Record<string, string> = { approved: DOC_THEME.brand, pending: "#C77300", missing: "#DC2626" };

// Renders one cell's value: a negative number gets red text; a composite "CDF x · USD y"
// totals-label string (only ever built by lib/reports.ts's totals rows — see
// splitCurrencyParts's own comment) is split so each currency is colored by its own sign
// instead of the whole string taking one color. `allowComposite` is only passed true for totals
// cells, matching where these composite strings actually occur.
function CellValue({ val, isNumeric, allowComposite }: { val: string | number; isNumeric: boolean; allowComposite?: boolean }) {
  if (isNumeric && typeof val === "number") {
    return <span style={{ color: negColor(val) }}>{fmtReportCell(val)}</span>;
  }
  if (allowComposite && typeof val === "string") {
    const parts = splitCurrencyParts(val);
    if (parts) {
      return <>{parts.map((p, i) => <span key={i} style={{ color: p.negative ? "#DC2626" : undefined }}>{i > 0 ? " · " : ""}{p.text}</span>)}</>;
    }
  }
  return <>{String(val)}</>;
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

export default function ReportDocument({ table, settings, meta, userName, filterLabel, tz }: { table: ReportDocumentTable; settings: AppSettings; meta: ReportMeta; userName: string; filterLabel: string; tz: string }) {
  const brand = docColor(meta.color);
  const colCount = table.columns.length;
  const bs = table.branchStatement;
  const now = new Date();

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
                  <div>As of: <b>{formatLocalDate(table.generatedAt, tz)}</b></div>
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
                  <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em", color: DOC_THEME.muted }}>Generated</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{formatLocalDate(table.generatedAt, tz)} {formatLocalTime(table.generatedAt, tz, { withZone: true })}</div></div>
                </div>
              )}
            </th>
          </tr>
          {!bs && table.tableCaption && (
            <tr><th colSpan={colCount} style={{ textAlign: "left", padding: "2px 0 8px", fontSize: 12.5, fontWeight: 750, color: DOC_THEME.text }}>{table.tableCaption}</th></tr>
          )}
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
      {/* Report notes (e.g. the General Report's management view of the party rows) — the same lines the screen, Excel, PDF and CSV carry. */}
      {!bs && (table.notes?.length ?? 0) > 0 && (
        <div data-testid="report-notes" style={{ marginTop: 10, fontSize: 10.5, lineHeight: 1.5, color: DOC_THEME.muted }}>
          {table.notes!.map((n, i) => <div key={i} style={{ marginBottom: 3 }}>{n}</div>)}
        </div>
      )}

      {bs ? (
        <>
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
          {table.branchGoodsSection && <SectionTable section={table.branchGoodsSection} brand={brand} />}
          {table.expenseBalanceSection && <SectionTable section={table.expenseBalanceSection} brand={brand} />}
        </>
      )}

      <div style={{ marginTop: 20, paddingTop: 8, borderTop: `1px solid ${DOC_THEME.border}`, fontSize: 10.5, color: DOC_THEME.muted, display: "flex", justifyContent: "space-between" }}>
        <span>Generated by Faraj OS · {settings.companyName} · Prepared by {bs ? bs.submittedBy : userName} · Confidential — for internal business use only</span>
        <span>Report No: {bs?.reportNumber ?? table.documentNo} · {formatLocalDate(now, tz)} {formatLocalTime(now, tz, { withZone: true })}</span>
      </div>
    </div>
  );
}
