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
import { buildLedgerRows, buildUnifiedLedgerRows, statementCurrencyLine, type LedgerRow } from "@/lib/statementExportRows";
import { THIN_BORDER, safeSheetName, drawPdfPageHeader, drawPdfFooters, looksNegative } from "@/lib/exportDoc";
import { DOC_THEME, docColor } from "@/lib/docTheme";
import { fmtDate } from "@/lib/format";
import { audit } from "@/lib/audit";
import { getSavedStatement } from "@/lib/statementHistory";

// One continuous professional ledger — every supplier/branch (or just the one selected) in ONE
// table, grouped by a bold separator row per entity, each entity's own Total Debit/Total Credit/
// Closing Balance immediately after its own rows (never a single combined total across entities
// — see lib/statementExportRows.ts's buildEntityLedgerRows/buildUnifiedEntityLedgerRows). Reuses
// the exact same row-building the on-screen StatementLedger.tsx renders from, so the exported
// document can never show different numbers than what's on screen. Currency = "Both" produces
// exactly ONE table per entity (every CDF/USD transaction merged into one chronological ledger);
// Currency = "CDF"/"USD" keeps the existing per-currency-section behavior (a currency's own
// section only appears when it has real history, or when it's the one specifically requested).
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

// One physical table to render — an optional currency heading (only used in sectioned mode, when
// more than one currency-specific section is shown) plus its already-built rows. Both PDF and
// Excel builders below iterate this list, never touching "currency"/"sections" directly, so the
// unified-vs-sectioned decision lives in ONE place (the POST handler).
type LedgerTable = { heading?: string; rows: LedgerRow[] };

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
const XL_QTY_FMT = '#,##0.##;[Red]-#,##0.##;"—"';

// Currency-marked variants of the two formats above — same real, summable/sortable number
// (never pre-formatted text), just with the currency mark baked into the cell's own display
// format instead of relying solely on the section heading/row label for context, matching this
// screen/print's own money()-based convention (lib/format.ts) for the same figures.
function xlCurrencyFmt(currency: "CDF" | "USD", withZeroDash: boolean): string {
  const zero = withZeroDash ? ';"—"' : "";
  return currency === "USD" ? `"$"#,##0;[Red]-"$"#,##0${zero}` : `#,##0" FC";[Red]-#,##0" FC"${zero}`;
}

type AutoTableCell = string | { content: string; colSpan?: number; styles?: Record<string, unknown> };

// CDF always first, USD always second (already guaranteed by lib/statementExportRows.ts's own
// byCdfFirst sort — this just formats it) — the currency tag is only prefixed when there's more
// than one line to disambiguate, matching the on-screen table's own rule exactly.
function byCurrencyLines(byCurrency: { currency: "CDF" | "USD" }[], values: string[]): string {
  return values.map((v, i) => (byCurrency.length > 1 ? `${byCurrency[i].currency}  ${v}` : v)).join("\n");
}

function ledgerBodyRows(rows: LedgerRow[], entityLabel: string): AutoTableCell[][] {
  return rows.map((r): AutoTableCell[] => {
    if (r.kind === "separator") {
      return [{
        content: `${entityLabel.toUpperCase()}: ${r.entityName.toUpperCase()}   ·   ${r.openingLabel}`,
        colSpan: 10, styles: { fontStyle: "bold" as const, fillColor: DOC_THEME.bandFill, textColor: DOC_THEME.brandDark, halign: "left" as const },
      }];
    }
    if (r.kind === "totals") {
      // byCurrency has one entry per currency actually present — joined with "\n" into the SAME
      // cell (jspdf-autotable splits a cell's text on embedded newlines into multiple lines) so a
      // mixed-currency total shows both currencies' figures without adding them together.
      return [
        { content: "TOTAL", colSpan: 3, styles: { fontStyle: "bold", fillColor: DOC_THEME.bandFill, halign: "left" } },
        { content: r.totalQty, styles: { fontStyle: "bold", fillColor: DOC_THEME.bandFill } },
        { content: "", styles: { fillColor: DOC_THEME.bandFill } },
        { content: byCurrencyLines(r.byCurrency, r.byCurrency.map((c) => c.totalDebit)), styles: { fontStyle: "bold", fillColor: DOC_THEME.bandFill } },
        { content: byCurrencyLines(r.byCurrency, r.byCurrency.map((c) => c.totalCredit)), styles: { fontStyle: "bold", fillColor: DOC_THEME.bandFill } },
        { content: "", styles: { fillColor: DOC_THEME.bandFill } },
        { content: "", styles: { fillColor: DOC_THEME.bandFill } },
        { content: "", styles: { fillColor: DOC_THEME.bandFill } },
      ];
    }
    if (r.kind === "closing") {
      // Red only when EVERY currency present is negative — a mixed CDF-positive/USD-negative
      // closing can't honestly be summarized as one color, so it stays the neutral brand color
      // (the per-currency sign is still visible in the text itself, e.g. "-$53,275.93").
      const allNegative = r.byCurrency.every((c) => c.closingNegative);
      return [{ content: "CLOSING BALANCE", colSpan: 9, styles: { fontStyle: "bold", fillColor: DOC_THEME.bandFill, halign: "left" } },
        { content: byCurrencyLines(r.byCurrency, r.byCurrency.map((c) => c.closing)), styles: { fontStyle: "bold", fillColor: DOC_THEME.bandFill, textColor: allNegative ? docColor("var(--crit)") : DOC_THEME.brandDark } }];
    }
    return [r.date, r.reference, r.description, r.qty, r.unitValue, r.debit, r.credit, r.rate, r.equivalent, r.balance];
  });
}

async function buildLedgerPdf(opts: {
  settings: AppSettings; reportType: string; entityLine: string; periodLabel: string; currencyLine?: string; entityLabel: string;
  tables: LedgerTable[];
}): Promise<ArrayBuffer> {
  const { settings, reportType, entityLine, periodLabel, currencyLine, entityLabel, tables } = opts;
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
  const margin = { left: 28, right: 28, top: 74, bottom: 40 };
  const critColor = docColor("var(--crit)");
  const title = "Statement of Account";
  const baseSubtitle = [reportType, entityLine, periodLabel, currencyLine].filter(Boolean).join(" · ");
  let cursorY = margin.top;

  // Every autoTable() call below gets its own didDrawPage hook, and jsPDF-autotable fires that
  // hook for every page the *individual table* touches — including a page another table already
  // started (e.g. a second table beginning partway down the same page the first one's
  // continuation ends on). Without a per-physical-page guard, two hooks fire on that shared page
  // and draw the header on top of each other. Track the last page we actually drew a header on
  // and skip repeats.
  let headerDrawnOnPage = 0;
  const drawHeaderOncePerPage = (subtitle: string) => {
    const pageNumber = doc.getNumberOfPages();
    if (pageNumber === headerDrawnOnPage) return;
    headerDrawnOnPage = pageNumber;
    drawPdfPageHeader(doc, { settings, title, subtitle, margin });
  };

  for (const table of tables) {
    const body = ledgerBodyRows(table.rows, entityLabel);
    const subtitle = table.heading ? `${baseSubtitle} · ${table.heading}` : baseSubtitle;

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

  if (tables.length === 0) {
    drawHeaderOncePerPage(baseSubtitle);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.text(`No ${entityLabel === "Branch" ? "branches" : "suppliers"} to show.`, margin.left, margin.top);
  }

  drawPdfFooters(doc, { settings, margin });
  return doc.output("arraybuffer");
}

async function buildLedgerExcel(opts: {
  settings: AppSettings; reportType: string; entityLine: string; periodLabel: string; currencyLine?: string; entityLabel: string;
  tables: LedgerTable[];
}): Promise<ArrayBuffer> {
  const { settings, reportType, entityLine, periodLabel, currencyLine, entityLabel, tables } = opts;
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
  ws.getCell(r, 1).value = [periodLabel, currencyLine].filter(Boolean).join("  ·  ");
  ws.getCell(r, 1).font = { size: 9.5, color: { argb: "FF69766F" } };
  r++;
  r++; // spacer

  let headerRowIndex = 0;
  for (const table of tables) {
    if (table.heading) {
      ws.getCell(r, 1).value = table.heading;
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

    for (const row of table.rows) {
      if (row.kind === "separator") {
        ws.mergeCells(r, 1, r, 10);
        const cell = ws.getCell(r, 1);
        cell.value = `${entityLabel.toUpperCase()}: ${row.entityName.toUpperCase()}   ·   ${row.openingLabel}`;
        cell.font = { bold: true, color: { argb: "FF0A5D50" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F8F6" } };
        cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
        cell.alignment = { wrapText: row.openingLabel.includes("\n"), vertical: "top" };
        if (row.openingLabel.includes("\n")) ws.getRow(r).height = 14 * row.openingLabel.split("\n").length;
        r++;
        continue;
      }
      if (row.kind === "totals") {
        ws.mergeCells(r, 1, r, 3);
        const labelCell = ws.getCell(r, 1);
        labelCell.value = "TOTAL"; labelCell.font = { bold: true };
        const qtyCell = ws.getCell(r, 4);
        qtyCell.value = row.totalQtyValue; qtyCell.numFmt = XL_QTY_FMT; qtyCell.font = { bold: true }; qtyCell.alignment = { horizontal: "right" };
        const debitCell = ws.getCell(r, 6);
        const creditCell = ws.getCell(r, 7);
        // One currency present: a real, summable numeric cell, exactly as before. More than one
        // (only possible in unified/"Both" mode): there is no single valid number to write —
        // two different currencies' totals never get added together — so this becomes a plain
        // wrapped text cell showing each currency's own total on its own line.
        if (row.byCurrency.length === 1) {
          debitCell.value = row.byCurrency[0].totalDebitValue; debitCell.numFmt = xlCurrencyFmt(row.byCurrency[0].currency, false);
          creditCell.value = row.byCurrency[0].totalCreditValue; creditCell.numFmt = xlCurrencyFmt(row.byCurrency[0].currency, false);
        } else {
          debitCell.value = byCurrencyLines(row.byCurrency, row.byCurrency.map((c) => c.totalDebit));
          creditCell.value = byCurrencyLines(row.byCurrency, row.byCurrency.map((c) => c.totalCredit));
          debitCell.alignment = { wrapText: true }; creditCell.alignment = { wrapText: true };
          ws.getRow(r).height = 14 * row.byCurrency.length;
        }
        debitCell.font = { bold: true }; creditCell.font = { bold: true };
        debitCell.alignment = { ...debitCell.alignment, horizontal: "right" };
        creditCell.alignment = { ...creditCell.alignment, horizontal: "right" };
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
        if (row.byCurrency.length === 1) {
          valueCell.value = row.byCurrency[0].closingValue;
          valueCell.numFmt = xlCurrencyFmt(row.byCurrency[0].currency, false);
          valueCell.font = { bold: true, color: { argb: row.byCurrency[0].closingNegative ? "FFDC2626" : "FF0A5D50" } };
        } else {
          valueCell.value = byCurrencyLines(row.byCurrency, row.byCurrency.map((c) => c.closing));
          valueCell.alignment = { wrapText: true };
          const allNegative = row.byCurrency.every((c) => c.closingNegative);
          valueCell.font = { bold: true, color: { argb: allNegative ? "FFDC2626" : "FF0A5D50" } };
          ws.getRow(r).height = 14 * row.byCurrency.length;
        }
        valueCell.alignment = { ...valueCell.alignment, horizontal: "right" };
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].forEach((ci) => {
          const cell = ws.getCell(r, ci);
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F8F6" } };
          cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
        });
        r += 2;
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
        // Unit Value/Debit/Credit (ci 4,5,6) carry this row's own currency mark — always
        // statement.currency, never the equivalent currency. Rate (ci 7) is a bare ratio, not a
        // currency amount. Equivalent (ci 8) reuses the same "—" for zero/missing formatting as
        // Unit Value/Debit/Credit — a row with no exchangeRate recorded shows "—", never a
        // misleading 0 — and stays currency-neutral here since its OWN string form (r.equivalent,
        // rendered on screen/PDF) already names the other currency explicitly.
        if (ci === 4 || ci === 5 || ci === 6) cell.numFmt = xlCurrencyFmt(row.currency, true);
        if (ci === 7 || ci === 8) cell.numFmt = XL_LINE_NUM_FMT;
        if (ci === 9) cell.numFmt = xlCurrencyFmt(row.currency, false);
        if (ci >= 3) cell.alignment = { horizontal: "right" };
        if (ci === 9 && row.balanceNegative) cell.font = { color: { argb: "FFDC2626" } };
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
  let isSingle: boolean;
  let entityName: string;
  // "Both" (no specific currency requested) means ONE unified, chronologically-merged table —
  // never a CDF table + a USD table. A specific currency filter keeps the existing sectioned
  // behavior below completely unchanged (see the previous fix: a currency filter must guarantee
  // the requested currency appears, but never suppress the other one's real history).
  let isUnified: boolean;

  if (body.savedStatementId) {
    const access = body.kind === "branch" ? await getBranchAccess(user.id, user.roleRef?.key) : undefined;
    const saved = await getSavedStatement(body.savedStatementId, access);
    if (!saved || saved.kind !== body.kind) return NextResponse.json({ error: "This saved statement is no longer available." }, { status: 404 });
    entities = saved.kind === "supplier"
      ? (saved.snapshot as AllSuppliersStatement).suppliers.map((s) => ({ id: s.supplier.id, name: s.supplier.name, statements: s.statements }))
      : (saved.snapshot as AllBranchesStatement).branches.map((b) => ({ id: b.branch.id, name: b.branch.name, statements: b.statements }));
    periodLabel = saved.periodLabel;
    isSingle = !!saved.filters.entityId;
    entityName = saved.entityName;
    isUnified = saved.filters.currency === undefined;
  } else {
    const { from, to } = resolveDateRange(body.preset, body.customFrom, body.customTo);
    periodLabel = `${fmtDate(from)} – ${fmtDate(new Date(to.getTime() - 86400000))}`;
    isSingle = !!body.entityId;
    isUnified = body.currency === undefined;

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

  // Always consider both currencies as candidate sections — a currency filter guarantees the
  // requested currency's statement exists on every entity (see selectStatements in
  // lib/statementReport.ts), it must never be used to drop the OTHER currency's real history. A
  // section is only omitted when literally no entity has a statement for it. Used for the header
  // currency line in BOTH modes, and for building the sectioned tables in specific-currency mode.
  const sections = (["CDF", "USD"] as const)
    .map((c) => ({
      currency: c,
      entries: entities
        .map((e) => ({ name: e.name, statement: e.statements.find((s) => s.currency === c) }))
        .filter((e): e is { name: string; statement: CurrencyStatement } => !!e.statement),
    }))
    .filter((s) => s.entries.length > 0);

  const tables: LedgerTable[] = entities.length === 0 ? [] : isUnified
    ? [{ rows: buildUnifiedLedgerRows(entities.map((e) => ({ name: e.name, statements: e.statements }))) }]
    : sections.map((s) => ({ heading: sections.length > 1 ? `${s.currency} Statement` : undefined, rows: buildLedgerRows(s.entries) }));

  await audit(user.id, "export", "Table", `Exported "${reportType}" as ${body.format.toUpperCase()} (${entities.length} ${entities.length === 1 ? entityLabel.toLowerCase() : entityLabelPlural.toLowerCase()})${body.savedStatementId ? " · from saved statement" : ""}`);

  const filename = safeSheetName(reportType).toLowerCase().replace(/\s+/g, "-");
  const opts = { settings, reportType, entityLine, periodLabel, currencyLine: statementCurrencyLine(sections), entityLabel, tables };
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
