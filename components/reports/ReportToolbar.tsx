"use client";
import { useMemo, useState } from "react";
import Icon from "@/components/shared/Icon";
import { todayInZone, localIso } from "@/lib/format";
import type { DateRangePreset } from "@/lib/metrics";
import type { ReportFilterState } from "@/lib/reportClient";
import ReportExportActions from "./ReportExportActions";

export type ReportMetaLite = { slug: string; title: string; subtitle: string; color: string };

export const PRESETS: { key: DateRangePreset; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "week", label: "This Week" },
  { key: "month", label: "This Month" },
  { key: "lastMonth", label: "Last Month" },
  { key: "year", label: "This Year" },
];

export const EMPTY_FILTERS: ReportFilterState = { from: "", to: "", branchId: "", myBranches: "", supplierId: "", declarerId: "", customerId: "", status: "", currency: "", includeInactive: "" };

// Resolves a date-range preset's from/to strings the same way lib/metrics.ts's
// resolveDateRange does server-side, so the toolbar and the eventual generated report always
// agree on what "This Week"/"This Month"/etc. actually mean — kept in sync deliberately rather
// than re-implemented, but computed client-side (no fetch) since we only need the wire strings.
//
// Anchored on `todayInZone(tz)` (the COMPANY calendar day), never on the browser's own ambient
// `new Date()` reading — and formatted via LOCAL getters (`localIso`, imported from lib/format.ts
// — shared with DashboardCashFlowPanel's own "N days ago" helper — matching the LOCAL-getter
// Dates constructed from that anchor throughout this function), never `fmtDateInput` (UTC
// getters) — that exact local/UTC-getter mismatch was the real root cause of a previously-shipped
// bug (2026-09-16 "Trace One Wrong Date Against Audit Log"): this function's own "Today"/"This
// Week"/etc. buttons silently resolved to the WRONG calendar day whenever the browser's own
// timezone was east of UTC (which includes Africa/Lubumbashi itself), specifically between
// midnight and ~2 AM company time every single day.
export function presetRange(preset: DateRangePreset, tz: string, customFrom?: string, customTo?: string): { from: string; to: string } {
  const [ty, tm, td] = todayInZone(tz).split("-").map(Number);
  const y = ty, m = tm - 1, d = td;
  const now = new Date(y, m, d); // local-getter Date anchored on the COMPANY's "today", not the browser's own
  if (preset === "today") return { from: localIso(now), to: localIso(now) };
  if (preset === "yesterday") { const yst = new Date(y, m, d - 1); return { from: localIso(yst), to: localIso(yst) }; }
  if (preset === "week") {
    const day = now.getDay(); // datetime-audit: reviewed — `now` is built from todayInZone(tz) with local-getter construction (the documented localIso pairing), so this is the business weekday
    const monday = new Date(y, m, d - (day === 0 ? 6 : day - 1));
    return { from: localIso(monday), to: localIso(now) };
  }
  if (preset === "month") return { from: localIso(new Date(y, m, 1)), to: localIso(now) };
  if (preset === "lastMonth") return { from: localIso(new Date(y, m - 1, 1)), to: localIso(new Date(y, m, 0)) };
  if (preset === "year") return { from: localIso(new Date(y, 0, 1)), to: localIso(now) };
  return { from: customFrom ?? localIso(now), to: customTo ?? localIso(now) };
}

export default function ReportToolbar({
  reports, branches, suppliers, declarers = [], customers = [], canExport, generating, current, filters, onFiltersChange, slug, onGenerate, allBranches = true, tz,
}: {
  reports: ReportMetaLite[];
  branches: { id: string; name: string }[];
  suppliers: { id: string; name: string }[];
  declarers?: { id: string; name: string }[];
  customers?: { id: string; name: string }[];
  canExport: boolean;
  generating: boolean;
  current: { id: string; slug: string; title: string } | null;
  filters: ReportFilterState;
  onFiltersChange: (f: ReportFilterState) => void;
  slug: string;
  onGenerate: (filterLabel: string) => void;
  // False for a branch-restricted viewer — swaps "All branches" for "My Assigned Branches"
  // (server-resolved from their own UserBranch rows, never a client-supplied list — see
  // lib/branchAccess.ts / getReportTable's myBranches handling in lib/reports.ts). Defaults to
  // true so every existing caller (all admin-tier in practice today) keeps "All branches".
  allBranches?: boolean;
  tz: string;
}) {
  const [customOpen, setCustomOpen] = useState(false);

  const selected = reports.find((r) => r.slug === slug) ?? reports[0];

  // Derived (not stored) — whichever preset's range happens to match the current from/to, so
  // the highlighted button never drifts out of sync with the actual filter values (e.g. after
  // a manual date edit or a page reload).
  const activePreset = useMemo(() => PRESETS.find((p) => {
    const r = presetRange(p.key, tz);
    return r.from === filters.from && r.to === filters.to;
  })?.key ?? null, [filters.from, filters.to, tz]);

  function selectPreset(p: DateRangePreset) {
    setCustomOpen(false);
    const r = presetRange(p, tz);
    onFiltersChange({ ...filters, from: r.from, to: r.to });
  }

  function dateLabel(): string {
    if (!filters.from && !filters.to) return "All time";
    if (filters.from === filters.to) return filters.from;
    return `${filters.from} → ${filters.to}`;
  }

  function filterLabel(): string {
    const bits: string[] = [activePreset ? PRESETS.find((p) => p.key === activePreset)!.label : dateLabel()];
    if (filters.myBranches) bits.push("My Assigned Branches");
    else if (filters.branchId) bits.push(branches.find((b) => b.id === filters.branchId)?.name ?? "Branch");
    if (filters.supplierId) bits.push(suppliers.find((s) => s.id === filters.supplierId)?.name ?? "Supplier");
    if (filters.declarerId) bits.push(declarers.find((d) => d.id === filters.declarerId)?.name ?? "Declarer");
    if (filters.customerId) bits.push(customers.find((c) => c.id === filters.customerId)?.name ?? "Customer");
    if (filters.status) bits.push(filters.status === "approved" ? "Approved" : "Pending");
    bits.push(filters.currency ? `${filters.currency} only` : "Both currencies");
    if (filters.includeInactive === "1") bits.push("Includes inactive branches");
    if (slug === "declarer-dispatch") bits.push(filters.view === "summary" ? "Summary Statement" : "Detailed Statement");
    return bits.join(" · ");
  }

  return (
    <div className="card report-toolbar" style={{ padding: 18 }}>
      <div className="report-toolbar-row">
        <div className="fg" style={{ minWidth: 200 }}>
          <label className="field-label">Report Type</label>
          <div className="field" style={{ display: "flex", alignItems: "center", color: "var(--text)", fontWeight: 620, cursor: "default" }}>{selected?.title ?? "—"}</div>
        </div>

        <div className="fg" style={{ minWidth: 170 }}>
          <label className="field-label">Branch</label>
          <select
            className="field"
            value={filters.myBranches ? "__mine__" : filters.branchId}
            onChange={(e) => {
              const v = e.target.value;
              onFiltersChange(v === "__mine__" ? { ...filters, branchId: "", myBranches: "1" } : { ...filters, branchId: v, myBranches: "" });
            }}
          >
            {allBranches && <option value="">All branches</option>}
            {/* Only offered once there's more than one authorized branch to combine — a
                single-branch viewer just sees their one branch below, already the effect a
                "My Branches" option would have. */}
            {!allBranches && branches.length > 1 && <option value="__mine__">My Assigned Branches</option>}
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>
        {/* Every report type before Customer's own genuinely supported a Supplier narrow (even
            Declarer Payment, via its linked Purchase's Supplier) — Customer Sales/Payment are the
            first that don't, so this is the first slug this filter is conditionally hidden for. */}
        {slug !== "customer-sales" && slug !== "customer-payment" && slug !== "declarer-dispatch" && (
          <div className="fg" style={{ minWidth: 170 }}>
            <label className="field-label">Supplier</label>
            <select className="field" value={filters.supplierId} onChange={(e) => onFiltersChange({ ...filters, supplierId: e.target.value })}>
              <option value="">All suppliers</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
        )}
        {/* Declarer Payment Report (§22) and Declarer Dispatch Report (2026-09-14) — the Declarer
            this report is filtered to, distinct from the Supplier filter above (a payment can be
            narrowed by either or both — the linked Purchase's own Supplier for the latter). */}
        {(slug === "declarer-payment" || slug === "declarer-dispatch") && (
          <div className="fg" style={{ minWidth: 170 }}>
            <label className="field-label">Declarer</label>
            <select className="field" value={filters.declarerId} onChange={(e) => onFiltersChange({ ...filters, declarerId: e.target.value })}>
              <option value="">All declarers</option>
              {declarers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
        )}
        {/* Declarer Dispatch Report only — Detailed (one row per product line, unchanged) or Summary
            (one row per original dispatch). Presentation only; every other filter is untouched. */}
        {slug === "declarer-dispatch" && (
          <div className="fg" style={{ minWidth: 190 }}>
            <label className="field-label">Statement View</label>
            <select className="field" value={filters.view === "summary" ? "summary" : "detailed"} onChange={(e) => onFiltersChange({ ...filters, view: e.target.value === "summary" ? "summary" : "" })}>
              <option value="detailed">Detailed Statement</option>
              <option value="summary">Summary Statement</option>
            </select>
          </div>
        )}
        {/* Customer Sales/Payment Report only — the Customer this report is filtered to, same
            conditional-gating pattern as the Declarer filter above. */}
        {(slug === "customer-sales" || slug === "customer-payment") && (
          <div className="fg" style={{ minWidth: 170 }}>
            <label className="field-label">Customer</label>
            <select className="field" value={filters.customerId} onChange={(e) => onFiltersChange({ ...filters, customerId: e.target.value })}>
              <option value="">All customers</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
        )}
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

        {/* Branch Settlement Report only — a deactivated branch can still carry a real,
            historical goods/payment balance that would otherwise silently disappear from this
            report the moment it's deactivated. Opt-in, never on by default, so every other
            report (and this one, until asked) keeps today's active-branches-only behavior. */}
        {slug === "branch-settlement" && (
          <div className="fg">
            <label className="field-label">&nbsp;</label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, height: 38, fontSize: 12.5, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={filters.includeInactive === "1"}
                onChange={(e) => onFiltersChange({ ...filters, includeInactive: e.target.checked ? "1" : "" })}
              />
              Include inactive branches
            </label>
          </div>
        )}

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
            <input type="date" className="field" style={{ width: "auto" }} value={filters.from} max={filters.to || todayInZone(tz)} onChange={(e) => onFiltersChange({ ...filters, from: e.target.value })} />
            <span style={{ color: "var(--muted)", fontSize: 12.5 }}>to</span>
            <input type="date" className="field" style={{ width: "auto" }} value={filters.to} min={filters.from} max={todayInZone(tz)} onChange={(e) => onFiltersChange({ ...filters, to: e.target.value })} />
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
