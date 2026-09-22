"use client";
import { useState, type ReactNode } from "react";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

// Replaces the per-page `<ToastButton notImplemented>` export stubs (Products Import/Export,
// Finance "Export financials") with a real, consistent toolbar — posts whatever the table is
// currently showing to the generic app/api/export route and downloads the result. Same
// {columns, rows} shape a table already has for rendering, so no separate export-specific query
// is needed. Print uses the browser's own print dialog against the app/globals.css `@media
// print` rules (hides sidebar/toolbar/buttons, leaves the table), not a new print view.
// pdfLayout is entirely optional and PDF-only — a table that doesn't pass it (the vast
// majority) gets exactly the same PDF output as before; see app/api/export/route.ts's
// ExportPayload comment for what each field controls.
type PdfLayout = {
  subtitle?: string;
  orientation?: "portrait" | "landscape";
  columnWidthsPct?: number[];
  columnAlign?: ("left" | "center" | "right")[];
  negativeRedColumns?: number[];
  boldLastRow?: boolean;
};

type ExportFormat = "csv" | "excel" | "pdf" | "print";

export default function ExportToolbar({
  filename, title, columns, rows, fetchRows, pdfLayout, formats, singleLabel,
}: {
  filename: string;
  title?: string;
  columns: string[];
  // The on-screen row set — used directly for CSV/Excel/PDF only when `fetchRows` is omitted.
  rows: (string | number)[][];
  // When provided, called fresh on each CSV/Excel/PDF click to fetch the COMPLETE filtered
  // dataset from the server, instead of exporting `rows`. Needed by any table whose on-screen
  // `rows` only reflect what's been paginated/"Load more"-d into the browser so far (Audit Log,
  // Purchases, Payments, Goods Received) — without this, an export silently omitted every record
  // beyond the currently-loaded page. Every other existing caller omits this and is unaffected.
  fetchRows?: () => Promise<(string | number)[][]>;
  pdfLayout?: PdfLayout;
  // Which buttons to show, in order — omitted shows all 4 (every existing caller). A caller
  // that wants a specific subset (e.g. Print/PDF/Excel with no CSV) passes its own list; the
  // underlying download()/print mechanism is unchanged either way.
  formats?: ExportFormat[];
  // Overrides the single shown format's own label (e.g. "CSV" -> "Export Summary") — only applied
  // when `formats` resolves to exactly one entry, so a caller exporting a small one-off figure
  // (the Transport Balance Summary) can present it as ONE clearly-named button rather than a
  // generic "CSV" one. Every existing caller omits this and is unaffected.
  singleLabel?: string;
}) {
  const shown = formats ?? ["csv", "excel", "pdf", "print"];
  const [busy, setBusy] = useState<"csv" | "excel" | "pdf" | null>(null);

  async function download(format: "csv" | "excel" | "pdf") {
    if (!fetchRows && rows.length === 0) { toast("Nothing to export", "This table has no rows.", "err"); return; }
    setBusy(format);
    try {
      const exportRows = fetchRows ? await fetchRows() : rows;
      if (exportRows.length === 0) { toast("Nothing to export", "This table has no rows.", "err"); return; }
      const res = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          format, filename, title, columns, rows: exportRows,
          // subtitle/boldLastRow are shared by PDF and Excel (both get a proper document header
          // and a highlighted totals row); the rest (orientation, column widths/alignment,
          // negative-red columns) are PDF-only layout knobs.
          ...(format === "pdf" || format === "excel" ? { subtitle: pdfLayout?.subtitle, boldLastRow: pdfLayout?.boldLastRow } : {}),
          ...(format === "pdf" ? pdfLayout : {}),
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast("Export failed", body.error ?? "Something went wrong. Please try again.", "err");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${filename}.${format === "excel" ? "xlsx" : format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Export failed", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(null);
    }
  }

  const label = (fallback: string) => (shown.length === 1 && singleLabel ? singleLabel : fallback);
  const BUTTONS: Record<ExportFormat, ReactNode> = {
    csv: <button key="csv" className="btn" disabled={busy !== null} onClick={() => download("csv")}>{busy === "csv" ? "Exporting…" : label("CSV")}</button>,
    excel: <button key="excel" className="btn" disabled={busy !== null} onClick={() => download("excel")}>{busy === "excel" ? "Exporting…" : label("Excel")}</button>,
    pdf: <button key="pdf" className="btn" disabled={busy !== null} onClick={() => download("pdf")}>{busy === "pdf" ? "Exporting…" : label("PDF")}</button>,
    print: <button key="print" className="btn" onClick={() => window.print()}><Icon name="file" size={14} className="ico" />{label("Print")}</button>,
  };

  return (
    <div className="export-toolbar" style={{ display: "flex", gap: 8 }}>
      {shown.map((f) => BUTTONS[f])}
    </div>
  );
}
