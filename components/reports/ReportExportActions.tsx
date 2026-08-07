"use client";
import { useState } from "react";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { downloadReport, printReportUrl, shareReport } from "@/lib/reportClient";

// The one Download/Print/Share/Email action row, reused by both the Report Toolbar (right
// after generating) and the All Reports "open report" view (see
// app/(app)/reports/history/[id]/page.tsx) — always operates against a persisted
// GeneratedReport snapshot (historyId), never live filters, so both call sites reproduce the
// exact same file.
export default function ReportExportActions({ slug, id, title, canExport }: { slug: string; id: string; title: string; canExport: boolean }) {
  const [busy, setBusy] = useState<"excel" | "pdf" | "csv" | null>(null);

  async function handle(kind: "excel" | "pdf" | "csv") {
    setBusy(kind);
    try {
      await downloadReport({ slug, kind, historyId: id, title });
    } catch {
      toast("Could not download report", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(null);
    }
  }

  if (!canExport) {
    return (
      <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, color: "var(--muted)" }}>
        <Icon name="lock" size={12} />Export restricted to Administrators
      </span>
    );
  }

  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      <button className="btn btn-export" style={{ "--export-accent": "var(--chart-8)" } as React.CSSProperties} disabled={busy === "pdf"} onClick={() => handle("pdf")}><Icon name="download" size={13} className="ico" />{busy === "pdf" ? "…" : "PDF"}</button>
      <button className="btn btn-export" style={{ "--export-accent": "var(--chart-6)" } as React.CSSProperties} disabled={busy === "excel"} onClick={() => handle("excel")}><Icon name="download" size={13} className="ico" />{busy === "excel" ? "…" : "Excel"}</button>
      <button className="btn btn-export" style={{ "--export-accent": "var(--chart-1)" } as React.CSSProperties} disabled={busy === "csv"} onClick={() => handle("csv")}><Icon name="download" size={13} className="ico" />{busy === "csv" ? "…" : "CSV"}</button>
      <a className="btn" href={printReportUrl(slug, { historyId: id })} target="_blank" rel="noreferrer"><Icon name="printer" size={13} className="ico" />Print</a>
      <button className="btn" onClick={() => shareReport(id, title)}><Icon name="share" size={13} className="ico" />Share</button>
      <button className="btn" disabled title="Coming soon"><Icon name="mail" size={13} className="ico" />Email Report</button>
    </div>
  );
}
