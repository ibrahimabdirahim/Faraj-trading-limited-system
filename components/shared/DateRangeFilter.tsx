"use client";
import { fmtDateInput } from "@/lib/format";
import type { DateRangePreset } from "@/lib/metrics";

const PRESETS: { key: DateRangePreset; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "week", label: "This Week" },
  { key: "month", label: "This Month" },
  { key: "lastMonth", label: "Last Month" },
  { key: "year", label: "This Year" },
];

const today = () => fmtDateInput(new Date());

// Generalizes the Dashboard's own date-range filter bar (components/dashboard/
// DashboardFilteredSection.tsx) into a reusable, controlled component — same presets, same
// `.rank-filter-bar`/`.rank-filter-btn`/`.rank-filter-dates` markup/CSS, same
// resolveDateRange()-compatible preset vocabulary (lib/metrics.ts), so every module's date
// filter looks and behaves identically to the one the Dashboard already has. Purely
// presentational/controlled — pair with `useDateRangeFilter` (lib/useUrlFilters.ts) for
// URL-persisted state, or wire it to local state directly (as the Dashboard still does, since
// it drives a client-side fetch rather than a server navigation).
export default function DateRangeFilter({
  preset, customFrom, customTo, onChange, label,
}: {
  preset: DateRangePreset;
  customFrom: string;
  customTo: string;
  onChange: (preset: DateRangePreset, customFrom: string, customTo: string) => void;
  label?: string;
}) {
  const customMode: "single" | "range" | null = preset !== "custom" ? null : customFrom === customTo ? "single" : "range";

  return (
    <div className="rank-filter-bar" style={{ marginBottom: 0 }}>
      {PRESETS.map((p) => (
        <button key={p.key} className={`rank-filter-btn ${preset === p.key ? "active" : ""}`} onClick={() => onChange(p.key, customFrom, customTo)}>{p.label}</button>
      ))}
      <button className={`rank-filter-btn ${customMode === "single" ? "active" : ""}`} onClick={() => onChange("custom", today(), today())}>Custom Date</button>
      <button className={`rank-filter-btn ${customMode === "range" ? "active" : ""}`} onClick={() => onChange("custom", customFrom, customTo)}>Custom Range</button>
      {label && <span style={{ marginLeft: "auto", fontSize: 11.5, color: "var(--muted)", fontWeight: 600 }}>{label}</span>}

      {customMode === "single" && (
        <div className="rank-filter-dates">
          <input type="date" className="field" style={{ width: "auto" }} value={customFrom} max={today()} onChange={(e) => onChange("custom", e.target.value, e.target.value)} />
        </div>
      )}
      {customMode === "range" && (
        <div className="rank-filter-dates">
          <input type="date" className="field" style={{ width: "auto" }} value={customFrom} max={customTo} onChange={(e) => onChange("custom", e.target.value, customTo)} />
          <span style={{ color: "var(--muted)", fontSize: 12.5 }}>to</span>
          <input type="date" className="field" style={{ width: "auto" }} value={customTo} min={customFrom} max={today()} onChange={(e) => onChange("custom", customFrom, e.target.value)} />
        </div>
      )}
    </div>
  );
}
