"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import { fmtDate, fmtTime } from "@/lib/format";
import { REPORT_CATEGORIES, REPORT_ACCENTS, reportCategoryEntry, categorizedSlugs, type ReportCategoryKey } from "@/lib/reportCategories";
import DeleteReportButton from "./DeleteReportButton";
import type { ReportMetaLite } from "./ReportToolbar";

export type RecentReportRow = { id: string; slug: string; title: string; generatedAt: Date };

// The categorized report picker — replaces the old searchable combobox. Built entirely from the
// `reports` prop, which is ALREADY permission-filtered server-side (app/(app)/reports/page.tsx —
// supplier-domain and monthly-profit slugs only appear here if the viewer actually has access).
// A report card only renders if its slug is BOTH category-mapped (lib/reportCategories.ts) AND
// present in that filtered list — never falls back to the raw, unfiltered report registry.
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
  reports, selectedSlug, onSelect, recentReports, canDeletePurchase = false,
}: {
  reports: ReportMetaLite[];
  selectedSlug: string;
  onSelect: (slug: string) => void;
  recentReports: RecentReportRow[];
  // Scoped narrowly to "purchase" reports specifically — see deleteGeneratedReport's own
  // comment in app/actions.ts for why the Suppliers Reports workspace gets its own
  // suppliers:delete permission path instead of the admin-tier-only default every other report
  // type still uses. Only ever passed true from app/(app)/suppliers/reports/page.tsx.
  canDeletePurchase?: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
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
    setExpanded(false);
  }

  if (!expanded) {
    return (
      <div className="card reports-center-collapsed">
        <span className="report-card-ico sm" style={{ background: "var(--cdf-soft)", color: "var(--cdf)" }}>
          <Icon name={reportCategoryEntry(selectedSlug)?.icon ?? "report"} size={15} />
        </span>
        <div className="reports-center-collapsed-body">
          <b>{selected?.title ?? "Select a report"}</b>
          <span>{selected?.subtitle}</span>
        </div>
        <button type="button" className="btn" onClick={() => setExpanded(true)}>
          <Icon name="chart" className="ico" size={14} />Reports Center
        </button>
      </div>
    );
  }

  return (
    <div className="card reports-center">
      <div className="card-head">
        <div>
          <h3>Reports Center</h3>
          <div className="sub">Select the report you want — nothing generates until you configure filters and click Generate Report</div>
        </div>
        {selected && <button type="button" className="icon-btn" title="Collapse" onClick={() => setExpanded(false)} style={{ marginLeft: "auto" }}><Icon name="minimize" size={16} /></button>}
      </div>

      {recentReports.length > 0 && (
        <div className="reports-center-recent">
          <div className="reports-center-recent-label"><Icon name="history" size={12} />Recent Reports</div>
          <div className="reports-center-recent-list">
            {recentReports.map((r) => (
              <div key={r.id} className="reports-center-recent-item">
                <button type="button" className="reports-center-recent-item-select" onClick={() => pick(r.slug)}>
                  <b>{r.title}</b>
                  <span>{fmtDate(r.generatedAt)} · {fmtTime(r.generatedAt)}</span>
                </button>
                <div className="reports-center-recent-item-actions">
                  <Link href={`/reports/history/${r.id}`} className="icon-btn" title="View report" aria-label="View report"><Icon name="eye" size={13} /></Link>
                  {canDeletePurchase && r.slug === "purchase" && <DeleteReportButton id={r.id} title={r.title} />}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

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
          <div className="reports-center-section-label">All Reports</div>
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
