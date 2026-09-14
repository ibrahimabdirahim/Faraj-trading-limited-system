"use client";
import { useMemo } from "react";
import Icon from "@/components/shared/Icon";
import { REPORT_CATEGORIES, REPORT_ACCENTS, reportCategoryEntry, categorizedSlugs, type ReportCategoryKey } from "@/lib/reportCategories";
import type { ReportMetaLite } from "./ReportToolbar";

// Kept for backward compatibility with existing callers (app/(app)/**/reports/page.tsx still
// fetch and pass this) — Report History itself now lives entirely on its own dedicated page
// (/reports/history, ReportHistoryPageClient), so this type is no longer rendered here. See this
// file's own header comment below for why.
export type RecentReportRow = { id: string; slug: string; title: string; generatedAt: Date };

// The categorized report picker (2026-09-14 "remove the Report Center from individual report
// pages" cleanup) — a fully CONTROLLED component now (expanded/onExpandedChange owned by
// ReportWorkspaceClient), so the parent can force this collapsed the instant a report is active
// (picked, auto-generated from a General Report drill-down, or successfully generated) instead of
// this ever showing its own full picker UI above an already-selected report. Collapsed state is
// now a minimal "← Reports  {Title}" breadcrumb — no "Reports Center" heading, no Recent Reports
// list (that functionality still fully exists, just on its own dedicated /reports/history page,
// linked from ReportWorkspaceClient's own header — never duplicated here).
//
// Built entirely from the `reports` prop, which is ALREADY permission-filtered server-side
// (app/(app)/reports/page.tsx — supplier-domain and monthly-profit slugs only appear here if the
// viewer actually has access). A report card only renders if its slug is BOTH category-mapped
// (lib/reportCategories.ts) AND present in that filtered list — never falls back to the raw,
// unfiltered report registry.
function ReportCard({ report, selected, onClick }: { report: ReportMetaLite; selected: boolean; onClick: () => void }) {
  const entry = reportCategoryEntry(report.slug);
  const accent = entry ? REPORT_ACCENTS[entry.accent] : "var(--muted)";
  return (
    <button type="button" className={`report-card ${selected ? "sel" : ""}`} style={{ "--report-accent": accent } as React.CSSProperties} onClick={onClick}>
      <span className="report-card-ico" style={{ background: `color-mix(in srgb, ${accent} 16%, transparent)`, color: accent }}>
        <Icon name={entry?.icon ?? "report"} size={17} />
      </span>
      <span className="report-card-body">
        <b>{report.title}</b>
        <span>{report.subtitle}</span>
      </span>
    </button>
  );
}

export default function ReportsCenter({
  reports, selectedSlug, onSelect, expanded, onExpandedChange,
}: {
  reports: ReportMetaLite[];
  selectedSlug: string;
  onSelect: (slug: string) => void;
  // Controlled by ReportWorkspaceClient — see this file's own header comment.
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  // recentReports/canDeletePurchase intentionally no longer accepted here — Report History moved
  // entirely to /reports/history (see this file's own header comment); a caller that still passes
  // them (unchanged, per the "keep the database/functionality" instruction) simply has them
  // ignored by this component now, nothing else reads them.
  recentReports?: RecentReportRow[];
  canDeletePurchase?: boolean;
}) {
  const reportBySlug = useMemo(() => new Map(reports.map((r) => [r.slug, r])), [reports]);
  const selected = reportBySlug.get(selectedSlug);

  const byCategory = useMemo(() => {
    const map = new Map<ReportCategoryKey, ReportMetaLite[]>();
    for (const cat of REPORT_CATEGORIES) map.set(cat.key, []);
    for (const report of reports) {
      const entry = reportCategoryEntry(report.slug);
      if (!entry) continue;
      for (const cat of entry.categories) map.get(cat)!.push(report);
    }
    return map;
  }, [reports]);

  // Everything in `reports` that isn't category-featured — still fully reachable, just not
  // given a colored card (weekly/monthly/annual/custom/finance/profit/profit-branch/
  // profit-annual/company-expense today).
  const categorized = categorizedSlugs();
  const otherReports = reports.filter((r) => !categorized.has(r.slug));

  function pick(slug: string) {
    onSelect(slug);
    onExpandedChange(false);
  }

  if (!expanded) {
    return (
      <div className="reports-breadcrumb">
        <button type="button" className="reports-breadcrumb-back" onClick={() => onExpandedChange(true)}>
          <Icon name="chevronDown" size={13} style={{ transform: "rotate(90deg)" }} />Reports
        </button>
        {selected && <><span className="reports-breadcrumb-sep">/</span><span className="reports-breadcrumb-title">{selected.title}</span></>}
      </div>
    );
  }

  return (
    <div className="card reports-center">
      {REPORT_CATEGORIES.map((cat) => {
        const catReports = byCategory.get(cat.key) ?? [];
        if (catReports.length === 0) return null;
        return (
          <div key={cat.key} className="reports-center-section">
            <div className="reports-center-section-label">{cat.label}</div>
            <div className="reports-center-grid">
              {catReports.map((r) => (
                <ReportCard key={`${cat.key}-${r.slug}`} report={r} selected={r.slug === selectedSlug} onClick={() => pick(r.slug)} />
              ))}
            </div>
          </div>
        );
      })}

      {otherReports.length > 0 && (
        <div className="reports-center-section">
          <div className="reports-center-section-label">More reports</div>
          <div className="reports-center-grid">
            {otherReports.map((r) => (
              <ReportCard key={r.slug} report={r} selected={r.slug === selectedSlug} onClick={() => pick(r.slug)} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
