"use client";
import { useState } from "react";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { generateReport } from "@/app/actions";
import ReportToolbar, { EMPTY_FILTERS, type ReportMetaLite } from "./ReportToolbar";
import ReportPreview, { type ReportPreviewData } from "./ReportPreview";
import ReportsCenter, { type RecentReportRow } from "./ReportsCenter";
import type { ReportFilterState } from "@/lib/reportClient";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

export default function ReportWorkspaceClient({
  reports, branches, suppliers, declarers = [], customers = [], canExport, defaultSlug, recentReports, allBranches = true, canDeletePurchase = false,
}: {
  reports: ReportMetaLite[];
  branches: { id: string; name: string }[];
  suppliers: { id: string; name: string }[];
  declarers?: { id: string; name: string }[];
  customers?: { id: string; name: string }[];
  canExport: boolean;
  defaultSlug?: string;
  recentReports: RecentReportRow[];
  // False for a branch-restricted viewer — see ReportToolbar's own doc comment.
  allBranches?: boolean;
  // See ReportsCenter's own doc comment — only ever true from the Suppliers Reports workspace.
  canDeletePurchase?: boolean;
}) {
  const [slug, setSlug] = useState(defaultSlug ?? reports[0]?.slug ?? "daily");
  const [filters, setFilters] = useState<ReportFilterState>(EMPTY_FILTERS);
  const [generating, setGenerating] = useState(false);
  const [current, setCurrent] = useState<{ id: string; slug: string; title: string } | null>(null);
  const [previewData, setPreviewData] = useState<ReportPreviewData | null>(null);
  const [filterLabel, setFilterLabel] = useState("");

  function onSlugChange(next: string) {
    setSlug(next);
    setCurrent(null);
    setPreviewData(null);
  }

  async function handleGenerate(label: string) {
    setGenerating(true);
    try {
      const res = await generateReport(slug, filters, label);
      if (!res.ok) {
        toast("Could not generate report", "error" in res ? String(res.error) : "Please try again.", "err");
        return;
      }
      const jr = await fetch(`/api/reports/${slug}/json?historyId=${res.id}`);
      if (jr.status === 401) { window.location.href = "/login"; return; }
      const body = await jr.json().catch(() => null) as (ReportPreviewData & { error?: string }) | null;
      if (!jr.ok || !body) {
        toast("Could not load report", body?.error ?? "Please try again.", "err");
        return;
      }
      const meta = reports.find((r) => r.slug === slug);
      setCurrent({ id: res.id, slug, title: meta?.title ?? body.table.title });
      setPreviewData(body);
      setFilterLabel(label);
      toast("Report generated", `${meta?.title ?? "Report"} saved to Report History`);
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not generate report", "A network error occurred. Please try again.", "err");
    } finally {
      setGenerating(false);
    }
  }

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Reports</div><div className="page-sub">Configure, generate, and export any business report — a single reporting workspace</div></div>
        <div className="head-actions">
          <Link href="/reports/history" className="btn"><Icon name="history" className="ico" size={15} />All Reports</Link>
        </div>
      </div>

      <ReportsCenter reports={reports} selectedSlug={slug} onSelect={onSlugChange} recentReports={recentReports} canDeletePurchase={canDeletePurchase} />

      <ReportToolbar
        reports={reports}
        branches={branches}
        suppliers={suppliers}
        declarers={declarers}
        customers={customers}
        canExport={canExport}
        generating={generating}
        current={current}
        filters={filters}
        onFiltersChange={setFilters}
        slug={slug}
        onGenerate={handleGenerate}
        allBranches={allBranches}
      />

      {previewData ? (
        <ReportPreview data={previewData} filterLabel={filterLabel} />
      ) : (
        <div className="card report-empty">
          <Icon name="report" size={44} stroke={1.4} />
          <b>No report generated yet</b>
          <div>Choose a report type and filters above, then click <b>Generate Report</b> to see the full preview here.</div>
        </div>
      )}
    </>
  );
}
