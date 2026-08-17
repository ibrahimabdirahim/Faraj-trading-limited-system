"use client";
import { useState } from "react";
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

export default function ExportToolbar({
  filename, title, columns, rows, pdfLayout,
}: {
  filename: string;
  title?: string;
  columns: string[];
  rows: (string | number)[][];
  pdfLayout?: PdfLayout;
}) {
  const [busy, setBusy] = useState<"csv" | "excel" | "pdf" | null>(null);

  async function download(format: "csv" | "excel" | "pdf") {
    if (rows.length === 0) { toast("Nothing to export", "This table has no rows.", "err"); return; }
    setBusy(format);
    try {
      const res = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ format, filename, title, columns, rows, ...(format === "pdf" ? pdfLayout : {}) }),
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

  return (
    <div className="export-toolbar" style={{ display: "flex", gap: 8 }}>
      <button className="btn" disabled={busy !== null} onClick={() => download("csv")}>{busy === "csv" ? "Exporting…" : "CSV"}</button>
      <button className="btn" disabled={busy !== null} onClick={() => download("excel")}>{busy === "excel" ? "Exporting…" : "Excel"}</button>
      <button className="btn" disabled={busy !== null} onClick={() => download("pdf")}>{busy === "pdf" ? "Exporting…" : "PDF"}</button>
      <button className="btn" onClick={() => window.print()}><Icon name="file" size={14} className="ico" />Print</button>
    </div>
  );
}
