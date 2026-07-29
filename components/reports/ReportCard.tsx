"use client";
import { useState } from "react";
import Icon from "@/components/shared/Icon";
import { toQueryString, downloadReport } from "@/lib/reportClient";
import type { ReportFilterState } from "./ReportsPageClient";
import ReportPreviewModal from "./ReportPreviewModal";

export default function ReportCard({ slug, title, sub, color, filters, canExport }: { slug: string; title: string; sub: string; color: string; filters?: ReportFilterState; canExport: boolean }) {
  const [busy, setBusy] = useState<"excel" | "pdf" | null>(null);
  const [preview, setPreview] = useState(false);

  async function download(kind: "excel" | "pdf") {
    setBusy(kind);
    await downloadReport({ slug, kind, filters, title });
    setBusy(null);
  }

  function print() {
    window.open(`/print/${slug}${toQueryString(filters)}`, "_blank");
  }

  return (
    <>
      <div
        className="card"
        style={{ padding: 18, display: "flex", flexDirection: "column", gap: 12, alignItems: "flex-start", cursor: canExport ? "pointer" : "default" }}
        onClick={() => canExport && setPreview(true)}
      >
        <div className="kpi-ico" style={{ width: 38, height: 38, background: `color-mix(in srgb,${color} 14%,transparent)`, color }}><Icon name="file" size={18} /></div>
        <div><div style={{ fontWeight: 640, fontSize: 14 }}>{title}</div><div style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 2 }}>{sub}</div></div>
        {canExport ? (
          <div style={{ display: "flex", gap: 6, marginTop: 2, flexWrap: "wrap" }} onClick={(e) => e.stopPropagation()}>
            <button className="prod-cat" style={{ fontSize: 10.5, cursor: "pointer" }} onClick={() => setPreview(true)}><Icon name="eye" size={11} style={{ marginRight: 4 }} />Preview</button>
            <button className="prod-cat" style={{ fontSize: 10.5, cursor: "pointer" }} disabled={busy === "excel"} onClick={() => download("excel")}><Icon name="download" size={11} style={{ marginRight: 4 }} />{busy === "excel" ? "Downloading…" : "Excel"}</button>
            <button className="prod-cat" style={{ fontSize: 10.5, cursor: "pointer" }} disabled={busy === "pdf"} onClick={() => download("pdf")}><Icon name="download" size={11} style={{ marginRight: 4 }} />{busy === "pdf" ? "Downloading…" : "PDF"}</button>
            <button className="prod-cat" style={{ fontSize: 10.5, cursor: "pointer" }} onClick={print}><Icon name="printer" size={11} style={{ marginRight: 4 }} />Print</button>
          </div>
        ) : (
          <div style={{ display: "flex", alignItems: "center", gap: 5, marginTop: 2, fontSize: 10.5, color: "var(--muted)" }}>
            <Icon name="lock" size={11} />Export restricted to Administrators
          </div>
        )}
      </div>
      {preview && <ReportPreviewModal slug={slug} title={title} filters={filters} onClose={() => setPreview(false)} />}
    </>
  );
}
