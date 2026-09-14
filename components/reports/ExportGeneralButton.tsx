"use client";
import Icon from "@/components/shared/Icon";
import { downloadReport } from "@/lib/reportClient";

// Page-level "Export" action on the Management Reports dashboard (§2) — downloads the PDF of the
// same "general" report (lib/reports.ts's generalTable) the on-screen Faraj General Report card
// already renders, through the ordinary export route — never a separate calculation or a
// screenshot-style export.
export default function ExportGeneralButton() {
  return (
    <button className="btn btn-primary" onClick={() => downloadReport({ slug: "general", kind: "pdf", filters: { from: "", to: "", branchId: "", myBranches: "", supplierId: "", declarerId: "", customerId: "", status: "", currency: "", includeInactive: "" }, title: "Faraj General Report" })}>
      <Icon name="download" className="ico" size={15} />Export
    </button>
  );
}
