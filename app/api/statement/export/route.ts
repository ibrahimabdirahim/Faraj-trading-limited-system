import ExcelJS from "exceljs";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { hasPermission } from "@/lib/permissions";
import { getBranchAccess, canAccessBranch } from "@/lib/branchAccess";
import { getSettings, type AppSettings } from "@/lib/settings";
import {
  getSupplierStatement, getAllSuppliersStatement, getBranchStatement, getAllBranchesStatement,
  resolveDateRange, type DateRangePreset, type CurrencyStatement, type AllSuppliersStatement, type AllBranchesStatement,
} from "@/lib/statementReport";
import { buildLedgerRows, buildSummaryRow, type LedgerRow } from "@/lib/statementExportRows";
import { THIN_BORDER, safeSheetName, drawPdfPageHeader, drawPdfFooters, looksNegative } from "@/lib/exportDoc";
import { DOC_THEME, docColor, hexToRgb } from "@/lib/docTheme";
import { fmtDate } from "@/lib/format";
import { audit } from "@/lib/audit";
import { getSavedStatement } from "@/lib/statementHistory";

// One continuous professional ledger — every supplier/branch (or just the one selected) in ONE
// table per currency, grouped by a bold separator row per entity, each entity's own Total Debit/
// Total Credit/Closing Balance immediately after its own rows (never a single combined total
// across entities — see lib/statementExportRows.ts's buildEntityLedgerRows). Reuses the exact
// same row-building the on-screen StatementLedger.tsx renders from, so the exported document can
// never show different numbers than what's on screen.
//
// A `savedStatementId` exports a locked SavedStatement snapshot instead of the live filters below
// — the two are mutually exclusive; when present, entityId/preset/customFrom/customTo/currency
// are ignored (StatementExportButtons never sends both).
type Entity = { id: string; name: string; statements: CurrencyStatement[] };
type Body = {
  kind: "supplier" | "branch"; format: "pdf" | "excel"; entityId?: string;
  preset: DateRangePreset; customFrom?: string; customTo?: string; currency?: "CDF" | "USD";
  savedStatementId?: string;
};

const LEDGER_HEAD = () => ["Date", "Reference", "Description / Goods", "Qty", "Unit Value", "Debit", "Credit", "Rate", "Equivalent", "Balance"];

// Real Excel number formats (not pre-formatted text) so Debit/Credit/Balance/Total/Closing/Qty
// columns stay summable and pivot-table-friendly in the downloaded file. Line-item Debit/Credit
// cells show an em dash for a genuine zero (matching the "—" the on-screen table and PDF already
// show for "no debit/credit this row"); Balance/Total/Closing cells show a plain "0" instead,
// matching what fmt() already renders there. Negative uses a literal minus sign (never Excel's
// own accounting-style parenthesized negative section) so a negative Outstanding/Closing Balance
// reads exactly the same here as on the Branch List/Accounts/Reports pages and the PDF/on-screen
// table — still red, via Excel's own [Red] negative-section color, just not parenthesized. Qty
// uses its own format since quantities can be fractional (e.g. weights), unlike whole-currency amounts.
const XL_LINE_NUM_FMT = '#,##0;[Red]-#,##0;"—"';
const XL_NUM_FMT = '#,##0;[Red]-#,##0';
const XL_QTY_FMT = '#,##0.##;[Red]-#,##0.##;"—"';

type AutoTableCell = string | { content: string; colSpan?: number; styles?: Record<string, unknown> };

function ledgerBodyRows(rows: LedgerRow[], entityLabel: string): AutoTableCell[][] {
  return rows.map((r): AutoTableCell[] => {
    if (r.kind === "separator") {
      return [{
        content: `${entityLabel.toUpperCase()}: ${r.entityName.toUpperCase()}   ·   ${r.openingLabel}`,
        colSpan: 10, styles: { fontStyle: "bold" as const, fillColor: DOC_THEME.bandFill, textColor: DOC_THEME.brandDark, halign: "left" as const },
      }];
    }
    if (r.kind === "totals") {
      return [
        { content: "TOTAL", colSpan: 3, styles: { fontStyle: "bold", fillColor: DOC_THEME.bandFill, halign: "left" } },
        { content: r.totalQty, styles: { fontStyle: "bold", fillColor: DOC_THEME.bandFill } },
        { content: "", styles: { fillColor: DOC_THEME.bandFill } },
        { content: r.totalDebit, styles: { fontStyle: "bold", fillColor: DOC_THEME.bandFill } },
        { content: r.totalCredit, styles: { fontStyle: "bold", fillColor: DOC_THEME.bandFill } },
        { content: "", styles: { fillColor: DOC_THEME.bandFill } },
        { content: "", styles: { fillColor: DOC_THEME.bandFill } },
        { content: "", styles: { fillColor: DOC_THEME.bandFill } },
      ];
    }
    if (r.kind === "closing") {
      return [{ content: "CLOSING BALANCE", colSpan: 9, styles: { fontStyle: "bold", fillColor: DOC_THEME.bandFill, halign: "left" } },
        { content: r.closing, styles: { fontStyle: "bold", fillColor: DOC_THEME.bandFill, textColor: r.closingNegative ? docColor("var(--crit)") : DOC_THEME.brandDark } }];
    }
    if (r.kind === "goodsSummaryHeader") {
      return [{ content: "GOODS SUMMARY", colSpan: 10, styles: { fontStyle: "bold" as const, fillColor: DOC_THEME.border, halign: "left" as const, fontSize: 7 } }];
    }
    if (r.kind === "goodsSummaryRow") {
      return [
        { content: r.productName, colSpan: 3, styles: { halign: "left" } },
        { content: r.qty, styles: {} },
        { content: "", colSpan: 6, styles: {} },
      ];
    }
    return [r.date, r.reference, r.description, r.qty, r.unitValue, r.debit, r.credit, r.rate, r.equivalent, r.balance];
  });
}

async function buildLedgerPdf(opts: {
  settings: AppSettings; reportType: string; entityLine: string; periodLabel: string; currencyLabel?: string; entityLabel: string;
  sections: { currency: "CDF" | "USD"; entries: { name: string; statement: CurrencyStatement }[] }[];
}): Promise<ArrayBuffer> {
  const { settings, reportType, entityLine, periodLabel, currencyLabel, entityLabel, sections } = opts;
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
  const margin = { left: 28, right: 28, top: 74, bottom: 40 };
  const critColor = docColor("var(--crit)");
  const title = "Statement of Account";
  const baseSubtitle = [reportType, entityLine, periodLabel, currencyLabel ? `Currency: ${currencyLabel}` : null].filter(Boolean).join(" · ");
  let cursorY = margin.top;

  // Every autoTable() call below gets its own didDrawPage hook, and jsPDF-autotable fires that
  // hook for every page the *individual table* touches — including a page another table already
  // started (e.g. the USD table beginning partway down the same page the CDF table's continuation
  // ends on). Without a per-physical-page guard, two hooks fire on that shared page and draw the
  // header on top of each other. Track the last page we actually drew a header on and skip repeats.
  let headerDrawnOnPage = 0;
  const drawHeaderOncePerPage = (subtitle: string) => {
    const pageNumber = doc.getNumberOfPages();
    if (pageNumber === headerDrawnOnPage) return;
    headerDrawnOnPage = pageNumber;
    drawPdfPageHeader(doc, { settings, title, subtitle, margin });
  };

  const withCurrencyHeadings = sections.length > 1;
  for (const section of sections) {
    const rows = buildLedgerRows(section.entries);
    const body = ledgerBodyRows(rows, entityLabel);
    const subtitle = withCurrencyHeadings ? `${baseSubtitle} · ${section.currency} Statement` : baseSubtitle;

    autoTable(doc, {
      head: [LEDGER_HEAD()],
      body,
      startY: cursorY,
      margin,
      styles: { fontSize: 8, cellPadding: { top: 4, right: 5, bottom: 4, left: 5 }, lineColor: DOC_THEME.border, lineWidth: 0.5, valign: "middle", font: "helvetica" },
      headStyles: { fillColor: DOC_THEME.brand, textColor: "#FFFFFF", fontSize: 7.5, fontStyle: "bold", cellPadding: { top: 5, right: 5, bottom: 5, left: 5 }, halign: "center", valign: "middle" },
      columnStyles: { 0: { halign: "left" }, 1: { halign: "left" }, 2: { halign: "left" }, 3: { halign: "right" }, 4: { halign: "right" }, 5: { halign: "right" }, 6: { halign: "right" }, 7: { halign: "right" }, 8: { halign: "right" }, 9: { halign: "right" } },
      showHead: "everyPage",
      didDrawPage: () => drawHeaderOncePerPage(subtitle),
      didParseCell: (data) => {
        if (data.section !== "body") return;
        if (data.column.index === 9 && looksNegative(String(data.cell.raw))) data.cell.styles.textColor = critColor;
      },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    cursorY = (doc as any).lastAutoTable.finalY + 22;
  }

  // Summary table — same page, directly below the last ledger table (new page only if it
  // genuinely doesn't fit, which autoTable + startY already handles automatically). Skipped
  // when there's only one entity/currency-row total — redundant with the inline totals above.
  const summaryRows = sections.flatMap((s) => s.entries.map((e) => buildSummaryRow(e.name, e.statement)));
  if (summaryRows.length > 1) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(...hexToRgb(DOC_THEME.text));
    doc.text(`${entityLabel} Summary`, margin.left, cursorY);
    cursorY += 8;
    autoTable(doc, {
      head: [[entityLabel, "Currency", "Opening Balance", "Total Debit", "Total Credit", "Closing Balance"]],
      body: summaryRows.map((s) => [s.entityName, s.currency, s.opening, s.debit, s.credit, s.closing]),
      startY: cursorY,
      margin,
      styles: { fontSize: 8, cellPadding: { top: 4, right: 5, bottom: 4, left: 5 }, lineColor: DOC_THEME.border, lineWidth: 0.5, valign: "middle", font: "helvetica" },
      headStyles: { fillColor: DOC_THEME.brand, textColor: "#FFFFFF", fontSize: 7.5, fontStyle: "bold", cellPadding: { top: 5, right: 5, bottom: 5, left: 5 }, halign: "center", valign: "middle" },
      columnStyles: { 0: { halign: "left" }, 1: { halign: "left" }, 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right" }, 5: { halign: "right" } },
      showHead: "everyPage",
      didDrawPage: () => drawHeaderOncePerPage(baseSubtitle),
      didParseCell: (data) => {
        if (data.section !== "body") return;
        if ((data.column.index === 2 || data.column.index === 5) && looksNegative(String(data.cell.raw))) data.cell.styles.textColor = critColor;
      },
    });
  } else if (summaryRows.length === 0) {
    drawHeaderOncePerPage(baseSubtitle);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.text(`No ${entityLabel === "Branch" ? "branches" : "suppliers"} to show.`, margin.left, margin.top);
  }

  drawPdfFooters(doc, { settings, margin });
  return doc.output("arraybuffer");
}

async function buildLedgerExcel(opts: {
  settings: AppSettings; reportType: string; entityLine: string; periodLabel: string; currencyLabel?: string; entityLabel: string;
  sections: { currency: "CDF" | "USD"; entries: { name: string; statement: CurrencyStatement }[] }[];
}): Promise<ArrayBuffer> {
  const { settings, reportType, entityLine, periodLabel, currencyLabel, entityLabel, sections } = opts;
  const wb = new ExcelJS.Workbook();
  wb.creator = "Faraj OS";
  wb.created = new Date();
  const ws = wb.addWorksheet(safeSheetName(reportType), { views: [{ showGridLines: false }] });

  const columns = ["Date", "Reference", "Description / Goods", "Qty", "Unit Value", "Debit", "Credit", "Rate", "Equivalent", "Balance"];
  let r = 1;
  ws.getCell(r, 1).value = settings.companyName;
  ws.getCell(r, 1).font = { bold: true, size: 14, color: { argb: "FF131C1A" } };
  r++;
  ws.getCell(r, 1).value = "Statement of Account";
  ws.getCell(r, 1).font = { bold: true, size: 11, color: { argb: "FF0E7C6B" } };
  r++;
  ws.getCell(r, 1).value = reportType;
  ws.getCell(r, 1).font = { size: 9.5, color: { argb: "FF69766F" } };
  r++;
  ws.getCell(r, 1).value = entityLine;
  ws.getCell(r, 1).font = { size: 9.5, color: { argb: "FF69766F" } };
  r++;
  ws.getCell(r, 1).value = [periodLabel, currencyLabel ? `Currency: ${currencyLabel}` : null].filter(Boolean).join("  ·  ");
  ws.getCell(r, 1).font = { size: 9.5, color: { argb: "FF69766F" } };
  r++;
  r++; // spacer

  let headerRowIndex = 0;
  const withCurrencyHeadings = sections.length > 1;
  for (const section of sections) {
    if (withCurrencyHeadings) {
      ws.getCell(r, 1).value = `${section.currency} Statement`;
      ws.getCell(r, 1).font = { bold: true, size: 10.5, color: { argb: "FF131C1A" } };
      r += 2;
    }
    headerRowIndex = headerRowIndex || r;
    const headerRow = ws.getRow(r);
    headerRow.values = columns;
    headerRow.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 10 };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0E7C6B" } };
      cell.alignment = { vertical: "middle", horizontal: "center" };
      cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
    });
    r++;

    const rows = buildLedgerRows(section.entries);
    for (const row of rows) {
      if (row.kind === "separator") {
        ws.mergeCells(r, 1, r, 10);
        const cell = ws.getCell(r, 1);
        cell.value = `${entityLabel.toUpperCase()}: ${row.entityName.toUpperCase()}   ·   ${row.openingLabel}`;
        cell.font = { bold: true, color: { argb: "FF0A5D50" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F8F6" } };
        cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
        r++;
        continue;
      }
      if (row.kind === "totals") {
        ws.mergeCells(r, 1, r, 3);
        const labelCell = ws.getCell(r, 1);
        labelCell.value = "TOTAL"; labelCell.font = { bold: true };
        const qtyCell = ws.getCell(r, 4);
        qtyCell.value = row.totalQtyValue; qtyCell.numFmt = XL_QTY_FMT; qtyCell.font = { bold: true }; qtyCell.alignment = { horizontal: "right" };
        [row.totalDebitValue, row.totalCreditValue].forEach((v, i) => {
          const cell = ws.getCell(r, 6 + i);
          cell.value = v; cell.numFmt = XL_NUM_FMT; cell.font = { bold: true }; cell.alignment = { horizontal: "right" };
        });
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].forEach((ci) => {
          const cell = ws.getCell(r, ci);
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F8F6" } };
          cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
        });
        r++;
        continue;
      }
      if (row.kind === "closing") {
        ws.mergeCells(r, 1, r, 9);
        const labelCell = ws.getCell(r, 1);
        labelCell.value = "CLOSING BALANCE"; labelCell.font = { bold: true, color: { argb: "FF0A5D50" } };
        const valueCell = ws.getCell(r, 10);
        valueCell.value = row.closingValue; valueCell.numFmt = XL_NUM_FMT;
        valueCell.font = { bold: true, color: { argb: row.closingNegative ? "FFDC2626" : "FF0A5D50" } };
        valueCell.alignment = { horizontal: "right" };
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].forEach((ci) => {
          const cell = ws.getCell(r, ci);
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F8F6" } };
          cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
        });
        r += 2;
        continue;
      }
      if (row.kind === "goodsSummaryHeader") {
        ws.mergeCells(r, 1, r, 10);
        const cell = ws.getCell(r, 1);
        cell.value = "GOODS SUMMARY";
        cell.font = { bold: true, size: 9, color: { argb: "FF69766F" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF5F6F5" } };
        cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
        r++;
        continue;
      }
      if (row.kind === "goodsSummaryRow") {
        ws.mergeCells(r, 1, r, 3);
        const nameCell = ws.getCell(r, 1);
        nameCell.value = row.productName;
        nameCell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
        const qtyCell = ws.getCell(r, 4);
        qtyCell.value = row.qtyValue; qtyCell.numFmt = XL_QTY_FMT; qtyCell.alignment = { horizontal: "right" };
        [4, 5, 6, 7, 8, 9, 10].forEach((ci) => {
          ws.getCell(r, ci).border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
        });
        r++;
        continue;
      }
      const values: (string | number)[] = [
        row.date, row.reference, row.description, row.qtyValue ?? 0, row.unitValueValue ?? 0, row.debitValue, row.creditValue,
        row.rateValue ?? 0, row.equivalentValue ?? 0, row.balanceValue,
      ];
      values.forEach((v, ci) => {
        const cell = ws.getCell(r, ci + 1);
        cell.value = v;
        cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
        if (ci === 3) cell.numFmt = XL_QTY_FMT;
        // Rate/Equivalent (ci 7,8) reuse the same "—" for zero/missing formatting as Unit
        // Value/Debit/Credit — a row with no exchangeRate recorded shows "—", never a misleading 0.
        if (ci === 4 || ci === 5 || ci === 6 || ci === 7 || ci === 8) cell.numFmt = XL_LINE_NUM_FMT;
        if (ci === 9) cell.numFmt = XL_NUM_FMT;
        if (ci >= 3) cell.alignment = { horizontal: "right" };
        if (ci === 9 && row.balanceNegative) cell.font = { color: { argb: "FFDC2626" } };
      });
      r++;
    }
  }

  // Summary table — same sheet, directly below. Skipped when there's only one entity/currency-
  // row total — redundant with the inline totals already written above.
  const summaryRows = sections.flatMap((s) => s.entries.map((e) => buildSummaryRow(e.name, e.statement)));
  if (summaryRows.length > 1) {
    ws.getCell(r, 1).value = `${entityLabel} Summary`;
    ws.getCell(r, 1).font = { bold: true, size: 10.5 };
    r += 1;
    const summaryHeader = ws.getRow(r);
    summaryHeader.values = [entityLabel, "Currency", "Opening Balance", "Total Debit", "Total Credit", "Closing Balance"];
    summaryHeader.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 10 };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0E7C6B" } };
      cell.alignment = { vertical: "middle", horizontal: "center" };
      cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
    });
    r++;
    for (const s of summaryRows) {
      const row: (string | number)[] = [s.entityName, s.currency, s.openingValue, s.debitValue, s.creditValue, s.closingValue];
      row.forEach((v, ci) => {
        const cell = ws.getCell(r, ci + 1);
        cell.value = v;
        cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
        if (ci >= 2) { cell.alignment = { horizontal: "right" }; cell.numFmt = XL_NUM_FMT; }
        if ((ci === 2 && s.openingNegative) || (ci === 5 && s.closingNegative)) cell.font = { color: { argb: "FFDC2626" } };
      });
      r++;
    }
  }

  // Column widths sized to content, capped.
  const widths = [12, 12, 30, 10, 14, 14, 14, 12, 16, 16];
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });

  if (headerRowIndex) {
    ws.views = [{ state: "frozen", ySplit: headerRowIndex, showGridLines: false }];
    ws.autoFilter = { from: { row: headerRowIndex, column: 1 }, to: { row: headerRowIndex, column: 10 } };
  }

  return wb.xlsx.writeBuffer() as Promise<ArrayBuffer>;
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const body = (await req.json()) as Body;
  if (body.kind !== "supplier" && body.kind !== "branch") {
    return NextResponse.json({ error: "Malformed request." }, { status: 400 });
  }
  const requiredModule = body.kind === "supplier" ? "suppliers" : "branches";
  if (!(await hasPermission(user.id, requiredModule, "view"))) {
    return NextResponse.json({ error: "You do not have permission to export this." }, { status: 403 });
  }

  const settings = await getSettings();
  const entityLabel = body.kind === "supplier" ? "Supplier" : "Branch";
  const entityLabelPlural = body.kind === "supplier" ? "Suppliers" : "Branches";
  const reportType = `${entityLabel} Statement`;

  let entities: Entity[];
  let periodLabel: string;
  let currency: "CDF" | "USD" | undefined;
  let isSingle: boolean;
  let entityName: string;

  if (body.savedStatementId) {
    const access = body.kind === "branch" ? await getBranchAccess(user.id, user.roleRef?.key) : undefined;
    const saved = await getSavedStatement(body.savedStatementId, access);
    if (!saved || saved.kind !== body.kind) return NextResponse.json({ error: "This saved statement is no longer available." }, { status: 404 });
    entities = saved.kind === "supplier"
      ? (saved.snapshot as AllSuppliersStatement).suppliers.map((s) => ({ id: s.supplier.id, name: s.supplier.name, statements: s.statements }))
      : (saved.snapshot as AllBranchesStatement).branches.map((b) => ({ id: b.branch.id, name: b.branch.name, statements: b.statements }));
    periodLabel = saved.periodLabel;
    currency = saved.filters.currency;
    isSingle = !!saved.filters.entityId;
    entityName = saved.entityName;
  } else {
    const { from, to } = resolveDateRange(body.preset, body.customFrom, body.customTo);
    periodLabel = `${fmtDate(from)} – ${fmtDate(new Date(to.getTime() - 86400000))}`;
    currency = body.currency;
    isSingle = !!body.entityId;

    if (body.kind === "supplier") {
      if (body.entityId) {
        const s = await getSupplierStatement({ supplierId: body.entityId, from, to, currency: body.currency });
        if (!s) return NextResponse.json({ error: "Supplier not found." }, { status: 404 });
        entities = [{ id: s.supplier.id, name: s.supplier.name, statements: s.statements }];
        entityName = s.supplier.name;
      } else {
        const data = await getAllSuppliersStatement({ from, to, currency: body.currency });
        entities = data.suppliers.map((s) => ({ id: s.supplier.id, name: s.supplier.name, statements: s.statements }));
        entityName = "All Suppliers";
      }
    } else {
      const access = await getBranchAccess(user.id, user.roleRef?.key);
      if (body.entityId) {
        if (!canAccessBranch(access, body.entityId)) return NextResponse.json({ error: "You do not have access to this branch." }, { status: 403 });
        const b = await getBranchStatement({ branchId: body.entityId, from, to, currency: body.currency });
        if (!b) return NextResponse.json({ error: "Branch not found." }, { status: 404 });
        entities = [{ id: b.branch.id, name: b.branch.name, statements: b.statements }];
        entityName = b.branch.name;
      } else {
        const data = await getAllBranchesStatement({ from, to, currency: body.currency, restrictToIds: access.allBranches ? undefined : access.branchIds });
        entities = data.branches.map((b) => ({ id: b.branch.id, name: b.branch.name, statements: b.statements }));
        entityName = "All Branches";
      }
    }
  }

  const entityLine = isSingle ? `${entityLabel}: ${entityName}` : `${entityLabel} Statements — All ${entityLabelPlural}`;

  const currencies: ("CDF" | "USD")[] = currency ? [currency] : ["CDF", "USD"];
  const sections = currencies
    .map((c) => ({
      currency: c,
      entries: entities
        .map((e) => ({ name: e.name, statement: e.statements.find((s) => s.currency === c) }))
        .filter((e): e is { name: string; statement: CurrencyStatement } => !!e.statement),
    }))
    .filter((s) => s.entries.length > 0);

  await audit(user.id, "export", "Table", `Exported "${reportType}" as ${body.format.toUpperCase()} (${entities.length} ${entities.length === 1 ? entityLabel.toLowerCase() : entityLabelPlural.toLowerCase()})${body.savedStatementId ? " · from saved statement" : ""}`);

  const filename = safeSheetName(reportType).toLowerCase().replace(/\s+/g, "-");
  const opts = { settings, reportType, entityLine, periodLabel, currencyLabel: currency, entityLabel, sections };
  if (body.format === "excel") {
    const buffer = await buildLedgerExcel(opts);
    return new NextResponse(buffer, {
      headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${filename}.xlsx"` },
    });
  }
  const buffer = await buildLedgerPdf(opts);
  return new NextResponse(buffer, {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename}.pdf"` },
  });
}
