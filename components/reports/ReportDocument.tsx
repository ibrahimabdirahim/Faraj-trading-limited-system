import { DOC_THEME, docColor } from "@/lib/docTheme";
import type { AppSettings } from "@/lib/settings";
import type { ReportMeta, ReportTable, StatementSection } from "@/lib/reports";
import { fmt, fmtDate, fmtTime } from "@/lib/format";
import { buildExecutiveSummary } from "@/lib/reportSummaryText";

// The single source of truth for what a report looks like — used by both the print route
// (server-rendered, generatedAt as a real Date) and the in-app preview modal (client-rendered
// from the JSON API route, where generatedAt has round-tripped through JSON as a string).
// Rendering both from this one component guarantees the preview looks exactly like what
// printing/exporting produces.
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

function cellText(val: string | number, isNumeric: boolean): string {
  if (isNumeric && typeof val === "number") return fmt(val);
  return String(val);
}

function summaryPair(cdf: number, usd: number): string {
  return `${fmt(Math.round(cdf))} CDF${usd ? ` · $${fmt(usd, 2)}` : ""}`;
}


// One CDF/USD highlight card — Opening Balance, Cash Collected, Closing Balance, etc.
function StatCard({ label, cdf, usd, tone }: { label: string; cdf: number; usd: number; tone: keyof typeof TONE }) {
  const t = TONE[tone];
  return (
    <div style={{ flex: 1, minWidth: 150, background: t.bg, borderRadius: 10, padding: "12px 16px" }}>
      <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em", color: t.fg, opacity: 0.85 }}>{label}</div>
      <div style={{ fontSize: 17, fontWeight: 800, color: t.fg, marginTop: 5 }}>{fmt(Math.round(cdf))} <span style={{ fontSize: 11, fontWeight: 600 }}>CDF</span></div>
      <div style={{ fontSize: 12.5, fontWeight: 600, color: t.fg, opacity: 0.85 }}>${fmt(usd, 2)} <span style={{ fontSize: 10, fontWeight: 500 }}>USD</span></div>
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
                    {cellText(val, section.numericCols.includes(ci))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              {section.totals.map((val, ci) => (
                <td key={ci} style={{ padding: "9px 10px", textAlign: section.numericCols.includes(ci) ? "right" : "left", background: "#E2F1ED", color: DOC_THEME.brandDark, fontWeight: 700, borderTop: `2px solid ${brand}` }}>
                  {cellText(val, section.numericCols.includes(ci))}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      )}
    </div>
  );
}

// Executive Summary (narrative) + Key Statistics (the same figures every report already
// carries) — placed at the very end of the document, after the detailed table/statement and
// any supplier section/signatures, so every export (PDF/Excel/print) closes on the same
// professional summary regardless of report type.
function ExecSummaryBlock({ table, summaryRows }: { table: ReportDocumentTable; summaryRows: [string, string][] }) {
  return (
    <>
      <div style={{ marginTop: 22 }}>
        <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6, color: DOC_THEME.brandDark }}>Executive Summary</div>
        <div style={{ border: `1px solid ${DOC_THEME.border}`, borderRadius: 6, padding: "12px 14px", fontSize: 12, lineHeight: 1.6, color: DOC_THEME.text }}>
          {buildExecutiveSummary(table)}
        </div>
      </div>
      <div style={{ marginTop: 20 }}>
        <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6, color: DOC_THEME.brandDark }}>Key Statistics</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px 24px", border: `1px solid ${DOC_THEME.border}`, borderRadius: 6, padding: "12px 14px" }}>
          {summaryRows.map(([label, value]) => (
            <div key={label} style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
              <span style={{ color: DOC_THEME.muted }}>{label}</span>
              <span style={{ fontWeight: 700 }}>{value}</span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

function NotesBlock() {
  return (
    <div style={{ marginTop: 20 }}>
      <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>Notes</div>
      <div style={{ border: `1px solid ${DOC_THEME.border}`, borderRadius: 6, padding: "10px 14px", minHeight: 60 }}>
        {[0, 1].map((i) => <div key={i} style={{ borderBottom: `1px solid ${DOC_THEME.border}`, height: 20 }} />)}
      </div>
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

export default function ReportDocument({ table, settings, meta, userName }: { table: ReportDocumentTable; settings: AppSettings; meta: ReportMeta; userName: string }) {
  const brand = docColor(meta.color);
  const colCount = table.columns.length;
  const s = table.summary;
  const bs = table.branchStatement;

  const summaryRows: [string, string][] = [
    ["Total Revenue", summaryPair(s.totalRevenueCdf, s.totalRevenueUsd)],
    ["Total Available Cash", summaryPair(s.totalAvailableCashCdf, s.totalAvailableCashUsd)],
    ["Total Expenses", summaryPair(s.totalExpensesCdf, s.totalExpensesUsd)],
    ["Total Supplier Payments", summaryPair(s.totalSupplierPaymentsCdf, s.totalSupplierPaymentsUsd)],
    ["Converted CDF → USD", s.totalConvertedToUsd ? `$${fmt(s.totalConvertedToUsd, 2)}` : "—"],
    ["Converted USD → CDF", s.totalConvertedToCdf ? `${fmt(Math.round(s.totalConvertedToCdf))} CDF` : "—"],
    ["Net Cash Position", summaryPair(s.netCashPositionCdf, s.netCashPositionUsd)],
    ["Transactions", String(s.transactionCount)],
    ["Branches Included", String(s.branchCount)],
  ];

  return (
    <div style={{ fontFamily: "var(--sans, system-ui, sans-serif)", color: DOC_THEME.text }}>
      {/* Company header band — logo, name, contact line, document title/no/period/generated-by.
          thead/tfoot repeat on every printed page — the standard, reliable cross-browser trick
          for print pagination (a lone position:fixed header does not repeat consistently). */}
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
        <thead>
          <tr>
            <th colSpan={colCount} style={{ padding: 0, border: "none" }}>
              <div style={{ background: `linear-gradient(135deg, ${brand}, ${DOC_THEME.brandDark})`, borderRadius: 10, padding: "18px 22px", display: "flex", alignItems: "center", gap: 16, color: "#fff", marginBottom: bs ? 14 : 16, fontWeight: 400, textAlign: "left" }}>
                {settings.companyLogo ? (
                  <img src={settings.companyLogo} alt={settings.companyName} style={{ width: 48, height: 48, objectFit: "contain", background: "#fff", borderRadius: 8, padding: 4 }} />
                ) : null}
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 18, fontWeight: 700 }}>{settings.companyName}</div>
                  <div style={{ fontSize: 11, opacity: 0.9, marginTop: 2 }}>
                    {[settings.companyAddress, settings.companyPhone, settings.companyEmail].filter(Boolean).join("  ·  ")}
                  </div>
                </div>
                <div style={{ textAlign: "right", fontSize: 11, opacity: 0.95 }}>
                  <div style={{ fontSize: 14, fontWeight: 700 }}>{bs ? "Daily Branch Report" : table.title}</div>
                  <div style={{ marginTop: 3 }}>No: {bs?.reportNumber ?? table.documentNo}</div>
                  <div>Period: {table.reportingPeriod}</div>
                  <div>Generated {fmtDate(table.generatedAt)} {fmtTime(table.generatedAt)} by {userName}</div>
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
                  <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em", color: DOC_THEME.muted }}>Submitted By</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{bs.submittedBy}</div></div>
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
                        {cellText(val, table.numericCols.includes(ci))}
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
                      {cellText(val, table.numericCols.includes(ci))}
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
          <div style={{ fontSize: 13, fontWeight: 700, margin: "18px 0 8px", color: DOC_THEME.brandDark }}>Opening Balance</div>
          <div style={{ display: "flex", gap: 12 }}><StatCard label="Opening Balance" cdf={bs.openingCdf} usd={bs.openingUsd} tone="neutral" /></div>

          <div style={{ fontSize: 13, fontWeight: 700, margin: "18px 0 8px", color: DOC_THEME.brandDark }}>Cash Collected</div>
          <div style={{ display: "flex", gap: 12 }}><StatCard label="Cash Collected" cdf={bs.cashCollectedCdf} usd={bs.cashCollectedUsd} tone="good" /></div>

          <SectionTable section={bs.expenses} brand={brand} />
          <SectionTable section={bs.payments} brand={brand} />
          <SectionTable section={bs.goodsReceived} brand={brand} />

          <div style={{ fontSize: 13, fontWeight: 700, margin: "22px 0 8px", color: DOC_THEME.brandDark }}>Closing Balance</div>
          <div style={{ display: "flex", gap: 12 }}><StatCard label="Closing Balance" cdf={bs.closingCdf} usd={bs.closingUsd} tone="brand" /></div>

          <div style={{ fontSize: 13, fontWeight: 700, margin: "22px 0 8px", color: DOC_THEME.brandDark }}>Summary Totals</div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <StatCard label="Opening" cdf={bs.openingCdf} usd={bs.openingUsd} tone="neutral" />
            <StatCard label="Collected" cdf={bs.cashCollectedCdf} usd={bs.cashCollectedUsd} tone="good" />
            <StatCard label="Expenses" cdf={bs.expensesCdf} usd={bs.expensesUsd} tone="crit" />
            <StatCard label="Supplier Payments" cdf={bs.paymentsCdf} usd={bs.paymentsUsd} tone="warn" />
            <StatCard label="Net Movement" cdf={bs.netMovementCdf} usd={bs.netMovementUsd} tone={bs.netMovementCdf >= 0 && bs.netMovementUsd >= 0 ? "good" : "crit"} />
            <StatCard label="Closing" cdf={bs.closingCdf} usd={bs.closingUsd} tone="brand" />
          </div>

          <div style={{ display: "flex", gap: 40, marginTop: 40 }}>
            <SignatureBlock label="Manager Signature" />
            <SignatureBlock label="Approval Signature" />
          </div>

          <ExecSummaryBlock table={table} summaryRows={summaryRows} />
          <NotesBlock />
        </>
      ) : (
        <>
          {table.supplierSection && <SectionTable section={table.supplierSection} brand={brand} />}

          <ExecSummaryBlock table={table} summaryRows={summaryRows} />
          <NotesBlock />
        </>
      )}

      <div style={{ marginTop: 20, paddingTop: 8, borderTop: `1px solid ${DOC_THEME.border}`, fontSize: 10.5, color: DOC_THEME.muted, display: "flex", justifyContent: "space-between" }}>
        <span>Generated by Faraj OS · {settings.companyName} · Confidential — for internal business use only</span>
        <span>{fmtDate(new Date())} {fmtTime(new Date())}</span>
      </div>
    </div>
  );
}
