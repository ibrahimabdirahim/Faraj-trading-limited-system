"use client";
import Icon from "@/components/shared/Icon";
import { downloadReport, printReportUrl } from "@/lib/reportClient";

const EMPTY_FILTERS = { from: "", to: "", branchId: "", myBranches: "", supplierId: "", declarerId: "", customerId: "", status: "", currency: "", includeInactive: "" };

// Print/PDF/Excel/CSV actions for the Faraj General Report worksheet — a small client boundary so
// the rest of ManagementDashboard.tsx can stay a plain server component. Goes through the ordinary
// "general" report export routes (lib/reports.ts's generalTable) — never a separate calculation
// or a screenshot-style export; the exported document is built from the exact same rows the
// on-screen table renders.
export default function GeneralReportActions() {
  return (
    <div className="mgmt-sheet-actions">
      <button className="btn" onClick={() => window.open(printReportUrl("general", { filters: EMPTY_FILTERS }), "_blank")}><Icon name="printer" className="ico" size={12} />Print</button>
      <button className="btn" onClick={() => downloadReport({ slug: "general", kind: "pdf", filters: EMPTY_FILTERS, title: "Faraj General Report" })}><Icon name="download" className="ico" size={12} />PDF</button>
      <button className="btn" onClick={() => downloadReport({ slug: "general", kind: "excel", filters: EMPTY_FILTERS, title: "Faraj General Report" })}><Icon name="download" className="ico" size={12} />Excel</button>
      <button className="btn" onClick={() => downloadReport({ slug: "general", kind: "csv", filters: EMPTY_FILTERS, title: "Faraj General Report" })}><Icon name="download" className="ico" size={12} />CSV</button>
    </div>
  );
}
