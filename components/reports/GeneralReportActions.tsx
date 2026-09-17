"use client";
import Icon from "@/components/shared/Icon";
import { downloadReport, printReportUrl } from "@/lib/reportClient";

// Print/PDF/Excel/CSV actions for the Faraj General Report worksheet — a small client boundary so
// the rest of ManagementDashboard.tsx can stay a plain server component. Goes through the ordinary
// "general" report export routes (lib/reports.ts's generalTable) — never a separate calculation
// or a screenshot-style export; the exported document is built from the exact same rows the
// on-screen table renders. `from`/`to` (2026-09-17 "General Report period selection") mirror
// whatever period is currently selected on screen (empty = live/all-time) — these used to always
// hardcode an empty period regardless of what was on screen, silently exporting a different report
// than the one being viewed.
export default function GeneralReportActions({ from, to }: { from: string; to: string }) {
  const filters = { from, to, branchId: "", myBranches: "", supplierId: "", declarerId: "", customerId: "", status: "", currency: "", includeInactive: "" };
  return (
    <div className="mgmt-sheet-actions">
      <button className="btn" onClick={() => window.open(printReportUrl("general", { filters }), "_blank")}><Icon name="printer" className="ico" size={12} />Print</button>
      <button className="btn" onClick={() => downloadReport({ slug: "general", kind: "pdf", filters, title: "Faraj General Report" })}><Icon name="download" className="ico" size={12} />PDF</button>
      <button className="btn" onClick={() => downloadReport({ slug: "general", kind: "excel", filters, title: "Faraj General Report" })}><Icon name="download" className="ico" size={12} />Excel</button>
      <button className="btn" onClick={() => downloadReport({ slug: "general", kind: "csv", filters, title: "Faraj General Report" })}><Icon name="download" className="ico" size={12} />CSV</button>
    </div>
  );
}
