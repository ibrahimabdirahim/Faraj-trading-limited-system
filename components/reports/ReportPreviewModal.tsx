"use client";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { toQueryString, downloadReport } from "@/lib/reportClient";
import type { ReportFilterState } from "./ReportsPageClient";
import ReportDocument, { type ReportDocumentTable } from "./ReportDocument";
import type { AppSettings } from "@/lib/settings";
import type { ReportMeta } from "@/lib/reports";

type PreviewData = { table: ReportDocumentTable; settings: AppSettings; meta: ReportMeta; userName: string };

export default function ReportPreviewModal({ slug, title, filters, onClose }: { slug: string; title: string; filters?: ReportFilterState; onClose: () => void }) {
  const [data, setData] = useState<PreviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"excel" | "pdf" | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/reports/${slug}/json${toQueryString(filters)}`);
        if (res.status === 401) {
          window.location.href = "/login";
          return;
        }
        const body = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok) { setError(body?.error ?? "Could not load this report."); return; }
        setData(body);
      } catch {
        if (!cancelled) setError("A network error occurred while loading this report.");
      }
    })();
    return () => { cancelled = true; };
    // Filters are fixed for the lifetime of this modal instance — it's remounted (new key)
    // whenever the report card that opened it changes, so re-running on slug alone is enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  async function handleDownload(kind: "excel" | "pdf") {
    setBusy(kind);
    await downloadReport({ slug, kind, filters, title });
    setBusy(null);
  }

  function print() {
    window.open(`/print/${slug}${toQueryString(filters)}`, "_blank");
  }

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 980, width: "100%", display: "flex", flexDirection: "column", maxHeight: "calc(100vh - 80px)" }}>
        <div className="modal-head">
          <Icon name="file" size={18} stroke={2} />
          <h3>{title}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button>
        </div>

        <div className="modal-body" style={{ flex: 1, overflow: "auto", background: "#F3F5F4" }}>
          {error ? (
            <div style={{ padding: 20, color: "var(--crit)", fontSize: 13.5 }}>{error}</div>
          ) : !data ? (
            <div style={{ padding: 60, textAlign: "center", color: "var(--muted)", fontSize: 13.5 }}>Loading report…</div>
          ) : (
            <div style={{ maxWidth: 900, margin: "0 auto", background: "#fff", padding: "24px 22px", borderRadius: 8, boxShadow: "0 1px 3px rgba(0,0,0,.08)" }}>
              <ReportDocument table={data.table} settings={data.settings} meta={data.meta} userName={data.userName} />
            </div>
          )}
        </div>

        <div className="modal-foot">
          <button className="btn" disabled={!data || busy === "excel"} onClick={() => handleDownload("excel")}><Icon name="download" size={14} className="ico" />{busy === "excel" ? "Downloading…" : "Download Excel"}</button>
          <button className="btn" disabled={!data || busy === "pdf"} onClick={() => handleDownload("pdf")}><Icon name="download" size={14} className="ico" />{busy === "pdf" ? "Downloading…" : "Download PDF"}</button>
          <button className="btn" disabled={!data} onClick={print}><Icon name="printer" size={14} className="ico" />Print</button>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
