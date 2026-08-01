"use client";
import { useMemo, useRef, useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmtDateInput } from "@/lib/format";
import type { DateRangePreset } from "@/lib/metrics";
import type { ReportFilterState } from "@/lib/reportClient";
import ReportExportActions from "./ReportExportActions";

export type ReportMetaLite = { slug: string; title: string; subtitle: string; color: string };

const PRESETS: { key: DateRangePreset; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "week", label: "This Week" },
  { key: "month", label: "This Month" },
  { key: "lastMonth", label: "Last Month" },
  { key: "year", label: "This Year" },
];

const today = () => fmtDateInput(new Date());

export const EMPTY_FILTERS: ReportFilterState = { from: "", to: "", branchId: "", supplierId: "", status: "", currency: "" };

// Resolves a date-range preset's from/to strings the same way lib/metrics.ts's
// resolveDateRange does server-side, so the toolbar and the eventual generated report always
// agree on what "This Week"/"This Month"/etc. actually mean — kept in sync deliberately rather
// than re-implemented, but computed client-side (no fetch) since we only need the wire strings.
function presetRange(preset: DateRangePreset, customFrom?: string, customTo?: string): { from: string; to: string } {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  const iso = (dt: Date) => fmtDateInput(dt);
  if (preset === "today") return { from: iso(now), to: iso(now) };
  if (preset === "yesterday") { const yst = new Date(y, m, d - 1); return { from: iso(yst), to: iso(yst) }; }
  if (preset === "week") {
    const day = now.getDay();
    const monday = new Date(y, m, d - (day === 0 ? 6 : day - 1));
    return { from: iso(monday), to: iso(now) };
  }
  if (preset === "month") return { from: iso(new Date(y, m, 1)), to: iso(now) };
  if (preset === "lastMonth") return { from: iso(new Date(y, m - 1, 1)), to: iso(new Date(y, m, 0)) };
  if (preset === "year") return { from: iso(new Date(y, 0, 1)), to: iso(now) };
  return { from: customFrom ?? iso(now), to: customTo ?? iso(now) };
}

export default function ReportToolbar({
  reports, branches, suppliers, canExport, generating, current, filters, onFiltersChange, slug, onSlugChange, onGenerate,
}: {
  reports: ReportMetaLite[];
  branches: { id: string; name: string }[];
  suppliers: { id: string; name: string }[];
  canExport: boolean;
  generating: boolean;
  current: { id: string; slug: string; title: string } | null;
  filters: ReportFilterState;
  onFiltersChange: (f: ReportFilterState) => void;
  slug: string;
  onSlugChange: (slug: string) => void;
  onGenerate: (filterLabel: string) => void;
}) {
  const [typeQuery, setTypeQuery] = useState("");
  const [typeOpen, setTypeOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const typeBoxRef = useRef<HTMLDivElement>(null);

  const selected = reports.find((r) => r.slug === slug) ?? reports[0];
  const filteredReports = useMemo(() => {
    const q = typeQuery.trim().toLowerCase();
    if (!q) return reports;
    return reports.filter((r) => r.title.toLowerCase().includes(q) || r.subtitle.toLowerCase().includes(q));
  }, [reports, typeQuery]);

  // Derived (not stored) — whichever preset's range happens to match the current from/to, so
  // the highlighted button never drifts out of sync with the actual filter values (e.g. after
  // a manual date edit or a page reload).
  const activePreset = useMemo(() => PRESETS.find((p) => {
    const r = presetRange(p.key);
    return r.from === filters.from && r.to === filters.to;
  })?.key ?? null, [filters.from, filters.to]);

  function selectPreset(p: DateRangePreset) {
    setCustomOpen(false);
    const r = presetRange(p);
    onFiltersChange({ ...filters, from: r.from, to: r.to });
  }

  function dateLabel(): string {
    if (!filters.from && !filters.to) return "All time";
    if (filters.from === filters.to) return filters.from;
    return `${filters.from} → ${filters.to}`;
  }

  function filterLabel(): string {
    const bits: string[] = [activePreset ? PRESETS.find((p) => p.key === activePreset)!.label : dateLabel()];
    if (filters.branchId) bits.push(branches.find((b) => b.id === filters.branchId)?.name ?? "Branch");
    if (filters.supplierId) bits.push(suppliers.find((s) => s.id === filters.supplierId)?.name ?? "Supplier");
    if (filters.status) bits.push(filters.status === "approved" ? "Approved" : "Pending");
    bits.push(filters.currency ? `${filters.currency} only` : "Both currencies");
    return bits.join(" · ");
  }

  return (
    <div className="card report-toolbar" style={{ padding: 18 }}>
      <div className="report-toolbar-row">
        <div className="report-type-select" ref={typeBoxRef}>
          <label className="field-label">Report Type</label>
          <input
            className="field report-type-input"
            placeholder="Search report type…"
            value={typeOpen ? typeQuery : selected?.title ?? ""}
            onFocus={() => { setTypeOpen(true); setTypeQuery(""); }}
            onBlur={() => setTimeout(() => setTypeOpen(false), 120)}
            onChange={(e) => setTypeQuery(e.target.value)}
          />
          {typeOpen && (
            <div className="report-type-menu">
              {filteredReports.length === 0 ? (
                <div className="report-type-empty">No report type matches “{typeQuery}”.</div>
              ) : filteredReports.map((r) => (
                <div key={r.slug} className={`report-type-opt ${r.slug === slug ? "hi" : ""}`} onMouseDown={() => { onSlugChange(r.slug); setTypeOpen(false); setTypeQuery(""); }}>
                  <b>{r.title}</b>
                  <span>{r.subtitle}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="fg" style={{ minWidth: 170 }}>
          <label className="field-label">Branch</label>
          <select className="field" value={filters.branchId} onChange={(e) => onFiltersChange({ ...filters, branchId: e.target.value })}>
            <option value="">All branches</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>
        <div className="fg" style={{ minWidth: 170 }}>
          <label className="field-label">Supplier</label>
          <select className="field" value={filters.supplierId} onChange={(e) => onFiltersChange({ ...filters, supplierId: e.target.value })}>
            <option value="">All suppliers</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <div className="fg" style={{ minWidth: 140 }}>
          <label className="field-label">Status</label>
          <select className="field" value={filters.status} onChange={(e) => onFiltersChange({ ...filters, status: e.target.value })}>
            <option value="">Any status</option>
            <option value="approved">Approved</option>
            <option value="pending">Pending</option>
          </select>
        </div>
        <div className="fg">
          <label className="field-label">Currency</label>
          <div className="choice-row">
            <div className={`choice ${!filters.currency ? "sel" : ""}`} onClick={() => onFiltersChange({ ...filters, currency: "" })}>Both</div>
            <div className={`choice ${filters.currency === "CDF" ? "sel" : ""}`} onClick={() => onFiltersChange({ ...filters, currency: "CDF" })}>CDF</div>
            <div className={`choice ${filters.currency === "USD" ? "sel" : ""}`} onClick={() => onFiltersChange({ ...filters, currency: "USD" })}>USD</div>
          </div>
        </div>

        <div className="report-toolbar-actions">
          <button className="btn btn-primary" disabled={generating} onClick={() => onGenerate(filterLabel())}>
            <Icon name="spark" size={15} className="ico" />{generating ? "Generating…" : "Generate Report"}
          </button>
        </div>
      </div>

      <div className="rank-filter-bar" style={{ marginBottom: 0 }}>
        {PRESETS.map((p) => (
          <button key={p.key} className={`rank-filter-btn ${activePreset === p.key ? "active" : ""}`} onClick={() => selectPreset(p.key)}>{p.label}</button>
        ))}
        <button className={`rank-filter-btn ${customOpen || (!activePreset && (filters.from || filters.to)) ? "active" : ""}`} onClick={() => setCustomOpen(true)}><Icon name="filter" size={12} style={{ marginRight: 4 }} />Custom Date Range</button>
        {(customOpen || (!activePreset && (filters.from || filters.to))) && (
          <div className="rank-filter-dates">
            <input type="date" className="field" style={{ width: "auto" }} value={filters.from} max={filters.to || today()} onChange={(e) => onFiltersChange({ ...filters, from: e.target.value })} />
            <span style={{ color: "var(--muted)", fontSize: 12.5 }}>to</span>
            <input type="date" className="field" style={{ width: "auto" }} value={filters.to} min={filters.from} max={today()} onChange={(e) => onFiltersChange({ ...filters, to: e.target.value })} />
          </div>
        )}
      </div>

      {current && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", paddingTop: 14, borderTop: "1px solid var(--border)" }}>
          <span style={{ fontSize: 11.5, color: "var(--muted)", fontWeight: 600, marginRight: 4 }}>Export:</span>
          <ReportExportActions slug={current.slug} id={current.id} title={current.title} canExport={canExport} />
        </div>
      )}
    </div>
  );
}
