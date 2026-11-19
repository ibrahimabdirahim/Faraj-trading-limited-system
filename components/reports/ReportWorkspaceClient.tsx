"use client";
import { useEffect, useRef, useState } from "react";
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
  reports, branches, suppliers, declarers = [], customers = [], canExport, defaultSlug, allBranches = true, autoGenerate = false, initialFrom, initialTo, tz,
}: {
  reports: ReportMetaLite[];
  branches: { id: string; name: string }[];
  suppliers: { id: string; name: string }[];
  declarers?: { id: string; name: string }[];
  customers?: { id: string; name: string }[];
  canExport: boolean;
  defaultSlug?: string;
  tz: string;
  // recentReports/canDeletePurchase intentionally NOT destructured — Report History moved to its
  // own dedicated page (/reports/history, linked below); ReportsCenter no longer renders a
  // history list at all (see that file's own header comment). Still accepted here (and every
  // existing caller still fetches/passes them) purely for backward compatibility with the 6
  // page.tsx callers, per the "keep the database/functionality, just stop rendering it" brief —
  // untyped here on purpose so a caller passing them is never a type error.
  recentReports?: RecentReportRow[];
  canDeletePurchase?: boolean;
  // False for a branch-restricted viewer — see ReportToolbar's own doc comment.
  allBranches?: boolean;
  // True only when arriving via a Faraj General Report "View" drill-down link (?auto=1 — see
  // ManagementDashboard.tsx's own row hrefs) — immediately runs the exact same Generate Report
  // flow a manual click already triggers (never a second generation path), so the user lands
  // straight on the full calculated report instead of an empty "click Generate" placeholder. Every
  // other entry point into this workspace (the report cards, direct navigation, Report History)
  // is completely unaffected — this only fires once, and only when explicitly asked to.
  autoGenerate?: boolean;
  // The period a General Report View link carries (YYYY-MM-DD, already validated server-side) — the starting date range of the filters, so the drill-down opens on the same reporting period.
  initialFrom?: string; initialTo?: string;
}) {
  const [slug, setSlug] = useState(defaultSlug ?? reports[0]?.slug ?? "daily");
  const [filters, setFilters] = useState<ReportFilterState>({ ...EMPTY_FILTERS, from: initialFrom ?? "", to: initialTo ?? "" });
  const [generating, setGenerating] = useState(false);
  const [current, setCurrent] = useState<{ id: string; slug: string; title: string } | null>(null);
  const [previewData, setPreviewData] = useState<ReportPreviewData | null>(null);
  const [filterLabel, setFilterLabel] = useState("");
  // 2026-09-14 "remove the Report Center from individual report pages" cleanup — the report
  // picker (ReportsCenter) is now COLLAPSED (a plain "← Reports  {Title}" breadcrumb) the instant
  // a report is active, rather than always shown above the Filters/Export/Preview. Starts already
  // collapsed when arriving via a General Report drill-down (autoGenerate) so the picker never
  // flashes on screen even for the brief moment before that first fetch resolves.
  const [pickerExpanded, setPickerExpanded] = useState(!autoGenerate);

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
      if (jr.status === 401) { window.location.href = "/os"; return; }
      const body = await jr.json().catch(() => null) as (ReportPreviewData & { error?: string }) | null;
      if (!jr.ok || !body) {
        toast("Could not load report", body?.error ?? "Please try again.", "err");
        return;
      }
      const meta = reports.find((r) => r.slug === slug);
      setCurrent({ id: res.id, slug, title: meta?.title ?? body.table.title });
      setPreviewData(body);
      setFilterLabel(label);
      setPickerExpanded(false);
      toast("Report generated", `${meta?.title ?? "Report"} saved to Report History`);
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not generate report", "A network error occurred. Please try again.", "err");
    } finally {
      setGenerating(false);
    }
  }

  // Fires exactly once, only when arriving via a General Report drill-down (see the autoGenerate
  // prop's own comment) — a ref (not state) guard, so this can never re-fire on a later slug/
  // filter change from the user's own interaction within this same page visit.
  const autoFired = useRef(false);
  useEffect(() => {
    if (!autoGenerate || autoFired.current) return;
    autoFired.current = true;
    handleGenerate("From Faraj General Report");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Reports</div></div>
        <div className="head-actions">
          {autoGenerate && <Link href="/reports" className="btn"><Icon name="chevronDown" className="ico" size={13} style={{ transform: "rotate(90deg)" }} />Back to General Report</Link>}
          <Link href="/reports/history" className="btn"><Icon name="history" className="ico" size={15} />All Reports</Link>
        </div>
      </div>

      <ReportsCenter reports={reports} selectedSlug={slug} onSelect={onSlugChange} expanded={pickerExpanded} onExpandedChange={setPickerExpanded} />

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
        tz={tz}
      />

      {previewData ? (
        <ReportPreview data={previewData} filterLabel={filterLabel} />
      ) : (
        <div className="card report-empty">
          <Icon name="report" size={44} stroke={1.4} />
          <b>No report generated yet</b>
          <div>Configure filters above, then click <b>Generate Report</b> to see the full preview here.</div>
        </div>
      )}
    </>
  );
}
