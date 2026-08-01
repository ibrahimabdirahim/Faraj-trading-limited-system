import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { getSettings, type AppSettings } from "@/lib/settings";
import { getReportTable, reportMeta, parseReportFilters, reportRequiredModule, type ReportTable, type StatementSection } from "@/lib/reports";
import { getGeneratedReport } from "@/lib/reportHistory";
import { hasPermission } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";
import { docColor, DOC_THEME } from "@/lib/docTheme";
import { fmt, fmtDate, fmtTime } from "@/lib/format";
import { buildExecutiveSummary } from "@/lib/reportSummaryText";

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Fixed light-theme tone palette for the statement's highlight cards — mirrors
// components/reports/ReportDocument.tsx exactly, so PDF/Excel/print/preview all agree.
const TONE: Record<string, { bg: [number, number, number]; fg: [number, number, number] }> = {
  neutral: { bg: [241, 245, 249], fg: [71, 85, 105] },
  good: { bg: [230, 245, 236], fg: [22, 163, 74] },
  warn: { bg: [251, 240, 222], fg: [199, 115, 0] },
  crit: { bg: [251, 231, 231], fg: [220, 38, 38] },
  brand: { bg: [226, 241, 237], fg: [10, 93, 80] },
};

const HEADER_H = 34;
const META_H = 26;
const FOOTER_RESERVE = 22;

function headerHeight(table: ReportTable): number {
  return table.branchStatement ? HEADER_H + META_H : HEADER_H;
}

// Redrawn on every page (both the pages autoTable creates and any we add manually afterwards)
// so the logo, company block, and — for a single-branch statement — the Branch/Date/Status/
// Submitted-By/Approved-By metadata strip appear consistently throughout the document.
function drawHeader(doc: jsPDF, opts: { brand: [number, number, number]; settings: AppSettings; table: ReportTable; userName: string }) {
  const { brand, settings, table, userName } = opts;
  const pageWidth = doc.internal.pageSize.getWidth();
  const bs = table.branchStatement;

  doc.setFillColor(...brand);
  doc.rect(0, 0, pageWidth, HEADER_H, "F");

  let textX = 12;
  if (settings.companyLogo) {
    try {
      const props = doc.getImageProperties(settings.companyLogo);
      const boxH = 18, boxW = (props.width / props.height) * boxH;
      doc.addImage(settings.companyLogo, props.fileType, 10, 6, Math.min(boxW, 26), boxH);
      textX = 10 + Math.min(boxW, 26) + 5;
    } catch {
      // ignore unreadable logo, fall back to text-only header
    }
  }

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(14);
  doc.setFont("helvetica", "bold");
  doc.text(settings.companyName, textX, 12);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  const contactLine = [settings.companyAddress, settings.companyPhone, settings.companyEmail].filter(Boolean).join("  ·  ");
  if (contactLine) doc.text(contactLine, textX, 18);

  const rightX = pageWidth - 12;
  doc.setFontSize(11);
  doc.setFont("helvetica", "bold");
  doc.text(bs ? "Daily Branch Report" : table.title, rightX, 11, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.text(`No: ${bs?.reportNumber ?? table.documentNo}`, rightX, 17, { align: "right" });
  doc.text(`Period: ${table.reportingPeriod}`, rightX, 22, { align: "right" });
  doc.text(`Generated ${fmtDate(table.generatedAt)} ${fmtTime(table.generatedAt)} by ${userName}`, rightX, 27, { align: "right" });

  if (bs) {
    const stripY = HEADER_H;
    doc.setFillColor(...hexToRgb(DOC_THEME.bandFill));
    doc.rect(0, stripY, pageWidth, META_H, "F");
    const cells: [string, string][] = [
      ["Branch", bs.branchName],
      ["Report Date", fmtDate(bs.reportDate)],
      ["Status", bs.status === "missing" ? "Not submitted" : bs.status[0].toUpperCase() + bs.status.slice(1)],
      ["Submitted By", bs.submittedBy],
      ["Approved By", bs.approvedBy ?? "—"],
      ["Generated", `${fmtDate(table.generatedAt)} ${fmtTime(table.generatedAt)}`],
    ];
    const colW = (pageWidth - 20) / 3;
    cells.forEach(([label, value], i) => {
      const col = i % 3, row = Math.floor(i / 3);
      const x = 10 + col * colW;
      const y = stripY + 9 + row * 12;
      doc.setFontSize(6.3);
      doc.setFont("helvetica", "bold");
      doc.setTextColor(...hexToRgb(DOC_THEME.muted));
      doc.text(label.toUpperCase(), x, y);
      doc.setFontSize(9);
      doc.setFont("helvetica", "normal");
      doc.setTextColor(...hexToRgb(DOC_THEME.text));
      doc.text(value, x, y + 4.5);
    });
  }
}

function drawNotes(doc: jsPDF, y: number): number {
  const pageWidth = doc.internal.pageSize.getWidth();
  const boxH = 24;
  doc.setDrawColor(...hexToRgb(DOC_THEME.border));
  doc.setTextColor(...hexToRgb(DOC_THEME.text));
  doc.setFontSize(9);
  doc.setFont("helvetica", "bold");
  doc.text("Notes", 10, y);
  doc.setFont("helvetica", "normal");
  doc.rect(10, y + 3, pageWidth - 20, boxH);
  for (let i = 1; i <= 2; i++) {
    const lineY = y + 3 + (boxH / 3) * i;
    doc.setDrawColor(...hexToRgb(DOC_THEME.border));
    doc.line(12, lineY, pageWidth - 12, lineY);
  }
  return y + 3 + boxH + 10;
}

function summaryPair(cdf: number, usd: number): string {
  return `${fmt(Math.round(cdf))} CDF${usd ? ` · $${fmt(usd, 2)}` : ""}`;
}

// Word-wraps the auto-generated Executive Summary paragraph to the page width — measured
// ahead of drawing (measureExecutiveSummary) so callers can page-break *before* it overflows,
// same pattern as every other section in this file.
function measureExecutiveSummary(doc: jsPDF, table: ReportTable): { lines: string[]; height: number } {
  const pageWidth = doc.internal.pageSize.getWidth();
  doc.setFontSize(8.5);
  doc.setFont("helvetica", "normal");
  const lines = doc.splitTextToSize(buildExecutiveSummary(table), pageWidth - 24) as string[];
  return { lines, height: 8 + lines.length * 4.2 + 8 };
}

function drawExecutiveSummary(doc: jsPDF, y: number, brandDark: [number, number, number], table: ReportTable): number {
  const { lines, height } = measureExecutiveSummary(doc, table);
  doc.setFontSize(9);
  doc.setTextColor(...brandDark);
  doc.setFont("helvetica", "bold");
  doc.text("Executive Summary", 10, y);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(...hexToRgb(DOC_THEME.text));
  doc.text(lines, 12, y + 8);
  return y + height;
}

// Placed at the very end of the document (after the detailed table/statement and any supplier
// section/signatures) — see drawExecutiveSummary above and drawNotes below.
function drawSummary(doc: jsPDF, y: number, brandDark: [number, number, number], table: ReportTable): number {
  const pageWidth = doc.internal.pageSize.getWidth();
  const s = table.summary;
  doc.setFontSize(9);
  doc.setTextColor(...brandDark);
  doc.setFont("helvetica", "bold");
  doc.text("Key Statistics", 10, y);
  doc.setFont("helvetica", "normal");

  const rows: [string, string][] = [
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

  const colW = (pageWidth - 20) / 2;
  doc.setFontSize(8.5);
  doc.setTextColor(...hexToRgb(DOC_THEME.text));
  rows.forEach(([label, value], i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = 10 + col * colW;
    const rowY = y + 7 + row * 6;
    doc.setTextColor(...hexToRgb(DOC_THEME.muted));
    doc.text(label, x, rowY);
    doc.setTextColor(...hexToRgb(DOC_THEME.text));
    doc.setFont("helvetica", "bold");
    doc.text(value, x + colW - 4, rowY, { align: "right" });
    doc.setFont("helvetica", "normal");
  });
  return y + 7 + Math.ceil(rows.length / 2) * 6 + 6;
}

// One CDF/USD highlight card — Opening Balance, Cash Collected, Closing Balance, etc.
function drawStatCard(doc: jsPDF, x: number, y: number, w: number, label: string, cdf: number, usd: number, tone: keyof typeof TONE): number {
  const h = 22;
  const t = TONE[tone];
  doc.setFillColor(...t.bg);
  doc.roundedRect(x, y, w, h, 2, 2, "F");
  doc.setFontSize(6.5);
  doc.setFont("helvetica", "bold");
  doc.setTextColor(...t.fg);
  doc.text(label.toUpperCase(), x + 4, y + 6);
  doc.setFontSize(11);
  doc.text(`${fmt(Math.round(cdf))} CDF`, x + 4, y + 13);
  doc.setFontSize(8);
  doc.setFont("helvetica", "normal");
  doc.text(`$${fmt(usd, 2)} USD`, x + 4, y + 19);
  return h;
}

function drawSectionTable(doc: jsPDF, opts: { section: StatementSection; y: number; brand: [number, number, number]; brandDark: [number, number, number]; band: [number, number, number]; table: ReportTable; settings: AppSettings; userName: string }): number {
  const { section, y, brand, brandDark, band, table, settings, userName } = opts;
  doc.setFontSize(11);
  doc.setFont("helvetica", "bold");
  doc.setTextColor(...brandDark);
  doc.text(section.title, 10, y);

  if (section.rows.length === 0) {
    doc.setFontSize(8.5);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(...hexToRgb(DOC_THEME.muted));
    doc.text("None recorded.", 10, y + 7);
    return y + 14;
  }

  autoTable(doc, {
    startY: y + 4,
    head: [section.columns],
    body: section.rows.map((r) => r.map(String)),
    foot: [section.totals.map(String)],
    headStyles: { fillColor: brand, textColor: [255, 255, 255], fontStyle: "bold", fontSize: 7.5 },
    footStyles: { fillColor: [226, 241, 237], textColor: brandDark, fontStyle: "bold", fontSize: 7.5 },
    alternateRowStyles: { fillColor: band },
    styles: { fontSize: 7.5, cellPadding: 2 },
    columnStyles: Object.fromEntries(section.numericCols.map((i) => [i, { halign: "right" }])),
    margin: { left: 10, right: 10, top: headerHeight(table) + 6, bottom: FOOTER_RESERVE },
    didDrawPage: () => drawHeader(doc, { brand, settings, table, userName }),
  });
  return (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;
}

export async function GET(req: Request, { params }: { params: Promise<{ type: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const { type } = await params;
  if (!(await hasPermission(user.id, reportRequiredModule(type), "view"))) {
    return NextResponse.json({ error: "You do not have permission to view this report." }, { status: 403 });
  }
  // Hard rule, independent of the permission matrix: only Super Administrator and General
  // Administrator may download/export reports. See lib/permissionTypes.ts.
  if (!canExportReports(user.roleRef?.key)) {
    return NextResponse.json({ error: "Only Super Administrator and General Administrator can export reports." }, { status: 403 });
  }
  const searchParams = new URL(req.url).searchParams;
  const historyId = searchParams.get("historyId");
  // A historyId re-renders the exact locked snapshot from Report History instead of
  // recomputing against (possibly since-changed) live data — see lib/reportHistory.ts.
  const historical = historyId ? await getGeneratedReport(historyId) : null;
  if (historyId && !historical) return NextResponse.json({ error: "This report is no longer available." }, { status: 404 });

  const filters = parseReportFilters(searchParams);
  const [table, settings, meta] = await Promise.all([
    historical ? Promise.resolve(historical.table) : getReportTable(type, filters),
    getSettings(),
    Promise.resolve(reportMeta(type)),
  ]);
  const userName = historical ? historical.generatedByName : user.name;
  const brand = hexToRgb(docColor(meta.color));
  const brandDark = hexToRgb(DOC_THEME.brandDark);
  const band = hexToRgb(DOC_THEME.bandFill);
  const muted = hexToRgb(DOC_THEME.muted);
  const bs = table.branchStatement;

  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const topMargin = headerHeight(table) + 6;
  drawHeader(doc, { brand, settings, table, userName });

  if (bs) {
    let y = topMargin + 4;
    const cardW = (pageWidth - 20 - 12) / 2;

    doc.setFontSize(11); doc.setFont("helvetica", "bold"); doc.setTextColor(...brandDark);
    doc.text("Opening Balance", 10, y);
    drawStatCard(doc, 10, y + 3, cardW, "Opening Balance", bs.openingCdf, bs.openingUsd, "neutral");
    y += 3 + 22 + 12;

    doc.setTextColor(...brandDark);
    doc.text("Cash Collected", 10, y);
    drawStatCard(doc, 10, y + 3, cardW, "Cash Collected", bs.cashCollectedCdf, bs.cashCollectedUsd, "good");
    y += 3 + 22 + 12;

    y = drawSectionTable(doc, { section: bs.expenses, y, brand, brandDark, band, table, settings, userName });
    y = drawSectionTable(doc, { section: bs.payments, y, brand, brandDark, band, table, settings, userName });
    y = drawSectionTable(doc, { section: bs.goodsReceived, y, brand, brandDark, band, table, settings, userName });

    if (y + 34 > pageHeight - FOOTER_RESERVE) {
      doc.addPage();
      drawHeader(doc, { brand, settings, table, userName });
      y = topMargin + 4;
    }
    doc.setFontSize(11); doc.setFont("helvetica", "bold"); doc.setTextColor(...brandDark);
    doc.text("Closing Balance", 10, y);
    drawStatCard(doc, 10, y + 3, cardW, "Closing Balance", bs.closingCdf, bs.closingUsd, "brand");
    y += 3 + 22 + 12;

    if (y + 30 > pageHeight - FOOTER_RESERVE) {
      doc.addPage();
      drawHeader(doc, { brand, settings, table, userName });
      y = topMargin + 4;
    }
    doc.setTextColor(...brandDark);
    doc.text("Summary Totals", 10, y);
    y += 3;
    const cards: [string, number, number, keyof typeof TONE][] = [
      ["Opening", bs.openingCdf, bs.openingUsd, "neutral"],
      ["Collected", bs.cashCollectedCdf, bs.cashCollectedUsd, "good"],
      ["Expenses", bs.expensesCdf, bs.expensesUsd, "crit"],
      ["Supplier Payments", bs.paymentsCdf, bs.paymentsUsd, "warn"],
      ["Net Movement", bs.netMovementCdf, bs.netMovementUsd, bs.netMovementCdf >= 0 && bs.netMovementUsd >= 0 ? "good" : "crit"],
      ["Closing", bs.closingCdf, bs.closingUsd, "brand"],
    ];
    const miniW = (pageWidth - 20 - 2 * 6) / 3;
    cards.forEach(([label, cdf, usd, tone], i) => {
      const col = i % 3, row = Math.floor(i / 3);
      drawStatCard(doc, 10 + col * (miniW + 6), y + row * (22 + 6), miniW, label, cdf, usd, tone);
    });
    y += 2 * (22 + 6) + 14;

    if (y + 40 > pageHeight - FOOTER_RESERVE) {
      doc.addPage();
      drawHeader(doc, { brand, settings, table, userName });
      y = topMargin + 4;
    }
    const sigW = (pageWidth - 20 - 20) / 2;
    [["Manager Signature", 10], ["Approval Signature", 10 + sigW + 20]].forEach(([label, x]) => {
      const xn = Number(x);
      doc.setDrawColor(...hexToRgb(DOC_THEME.text));
      doc.line(xn, y + 12, xn + sigW, y + 12);
      doc.setFontSize(8.5); doc.setFont("helvetica", "bold"); doc.setTextColor(...hexToRgb(DOC_THEME.text));
      doc.text(String(label), xn, y + 17);
      doc.setFontSize(7.5); doc.setFont("helvetica", "normal"); doc.setTextColor(...muted);
      doc.text("Date: ______________________", xn, y + 23);
    });
    y += 34;

    const { height: execH } = measureExecutiveSummary(doc, table);
    const closingBlockHeight = execH + 10 + 7 + Math.ceil(9 / 2) * 6 + 6 + 24 + 13;
    if (y + closingBlockHeight > pageHeight - FOOTER_RESERVE) {
      doc.addPage();
      drawHeader(doc, { brand, settings, table, userName });
      y = topMargin + 4;
    }
    y = drawExecutiveSummary(doc, y, brandDark, table);
    y = drawSummary(doc, y, brandDark, table);
    drawNotes(doc, y);
  } else {
    autoTable(doc, {
      startY: topMargin,
      head: [table.columns],
      body: table.rows.map((r) => r.map(String)),
      foot: table.totals ? [table.totals.map(String)] : undefined,
      headStyles: { fillColor: brand, textColor: [255, 255, 255], fontStyle: "bold" },
      footStyles: { fillColor: [226, 241, 237], textColor: brandDark, fontStyle: "bold" },
      alternateRowStyles: { fillColor: band },
      styles: { fontSize: 9, cellPadding: 2.5 },
      columnStyles: Object.fromEntries(table.numericCols.map((i) => [i, { halign: "right" }])),
      margin: { left: 10, right: 10, top: topMargin, bottom: FOOTER_RESERVE },
      didDrawPage: () => drawHeader(doc, { brand, settings, table, userName }),
    });

    let y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;

    if (table.supplierSection) {
      const sec = table.supplierSection;
      const sectionHeadHeight = 20;
      if (y + sectionHeadHeight > pageHeight - FOOTER_RESERVE) {
        doc.addPage();
        drawHeader(doc, { brand, settings, table, userName });
        y = topMargin;
      }
      y = drawSectionTable(doc, { section: sec, y, brand, brandDark, band, table, settings, userName });
    }

    // Executive Summary + Key Statistics + Notes always close the document, after the detailed
    // table and any supplier section.
    const { height: execH } = measureExecutiveSummary(doc, table);
    const blockHeight = execH + 10 + 7 + Math.ceil(9 / 2) * 6 + 6 + 24 + 13; // exec summary + summary block (9 rows) + notes box
    if (y + blockHeight > pageHeight - FOOTER_RESERVE) {
      doc.addPage();
      drawHeader(doc, { brand, settings, table, userName });
      y = topMargin;
    }
    y = drawExecutiveSummary(doc, y, brandDark, table);
    y = drawSummary(doc, y, brandDark, table);
    drawNotes(doc, y);
  }

  const pageCount = doc.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    const h = doc.internal.pageSize.getHeight();
    doc.setDrawColor(...hexToRgb(DOC_THEME.border));
    doc.line(10, h - 16, pageWidth - 10, h - 16);
    doc.setFontSize(7);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(...muted);
    doc.text(`Generated by Faraj OS · ${settings.companyName} · Confidential — for internal business use only`, 10, h - 11);
    doc.text(`Generated ${fmtDate(new Date())} ${fmtTime(new Date())}`, 10, h - 6.5);
    doc.text(`Page ${i} of ${pageCount}`, pageWidth - 10, h - 8.5, { align: "right" });
  }

  const buffer = Buffer.from(doc.output("arraybuffer"));
  const filename = `${meta.slug}-report-${new Date().toISOString().slice(0, 10)}.pdf`;
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
