// Browser-side helpers for downloading a prepared table through the app's ONE export route (app/api/export/route.ts — CSV / Excel / PDF are produced
// there) and for printing it. Used by the Inventory download menu; the table itself (columns, rows, totals, header facts) is built on the server by
// lib/inventoryExport.ts, so what is downloaded or printed is always the complete, permission-checked data — never what happens to be on screen.
import type { InventoryExportSheet } from "./inventoryExport";

export type ExportFormat = "csv" | "excel" | "pdf";
export type DownloadResult = { ok: true } | { ok: false; error: string };

// PDF alignment by what the column holds (2026-11-19): amounts and quantities right-aligned, text left — the same for the 7-column Central table and the 11-column Declarer table.
export const pdfColumnAlign = (columns: string[]): ("left" | "right")[] => columns.map((c) => (/^(Quantity|Balance|Stock In|Stock Out|Available)\b|Price|Cost|Value/.test(c) ? "right" : "left"));
export async function downloadSheet(format: ExportFormat, sheet: InventoryExportSheet): Promise<DownloadResult> {
  const res = await fetch("/api/export", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      format, filename: sheet.filename, title: sheet.title, columns: sheet.columns, rows: sheet.rows,
      ...(format === "csv" ? { csvHeaderLines: sheet.csvHeaderLines } : { subtitle: sheet.subtitle, boldLastRow: true }),
      ...(format === "pdf" ? { orientation: "landscape", columnAlign: pdfColumnAlign(sheet.columns) } : {}),
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    return { ok: false, error: body.error ?? "Something went wrong. Please try again." };
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${sheet.filename}.${format === "excel" ? "xlsx" : format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return { ok: true };
}

const esc = (v: string | number) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// The printable document for a sheet (pure, so it can be inspected): title, the header facts, the full table, the totals row emphasised.
export function sheetPrintHtml(sheet: InventoryExportSheet): string {
  const numeric = new Set(pdfColumnAlign(sheet.columns).flatMap((a, i) => (a === "right" ? [i] : [])));
  const head = sheet.columns.map((c, i) => `<th${numeric.has(i) ? ' class="n"' : ""}>${esc(c)}</th>`).join("");
  const last = sheet.rows.length - 1;
  const body = sheet.rows.map((r, ri) => `<tr${ri === last ? ' class="total"' : ""}>${r.map((c, i) => `<td${numeric.has(i) ? ' class="n"' : ""}>${esc(c)}</td>`).join("")}</tr>`).join("");
  const facts = sheet.csvHeaderLines.slice(1).map((l) => `<span>${esc(l)}</span>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(sheet.title)}</title><style>
body{font-family:Helvetica,Arial,sans-serif;color:#131c1a;margin:24px}h1{font-size:18px;margin:0 0 6px}
.facts{display:flex;flex-wrap:wrap;gap:4px 16px;font-size:11px;color:#4d5a54;margin-bottom:14px}
table{border-collapse:collapse;width:100%;font-size:11px}th{background:#0e7c6b;color:#fff;text-align:left;padding:6px 8px;border:1px solid #cfd8d4}
td{padding:5px 8px;border:1px solid #dfe6e2}tr:nth-child(even) td{background:#f6f9f8}.n{text-align:right}tr.total td{font-weight:700;background:#e8f1ee}
@page{margin:14mm}</style></head><body><h1>${esc(sheet.title)}</h1><div class="facts">${facts}</div><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></body></html>`;
}

// Prints in a hidden frame so the whole report prints — not the screen behind it (the Inventory table is paged/scrolled and sits under a modal).
export function printSheet(sheet: InventoryExportSheet): void {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  frame.srcdoc = sheetPrintHtml(sheet);
  frame.onload = () => {
    const w = frame.contentWindow;
    if (!w) { frame.remove(); return; }
    w.focus();
    w.print();
    setTimeout(() => frame.remove(), 60_000);
  };
  document.body.appendChild(frame);
}
