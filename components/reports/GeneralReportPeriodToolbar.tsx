"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { todayInZone } from "@/lib/format";
import { parseGeneralReportPeriod } from "@/lib/generalReportPeriod";
import { PRESETS, presetRange } from "./ReportToolbar";

type Mode = "" | "single" | "custom";

// The General Report's own period selector (2026-09-17 "Reporting, Stock, Cash Flow & Balance
// Improvements"; Single Date + validation added 2026-10-01) — deliberately NOT the full
// ReportToolbar (that component always renders Supplier/Declarer/Customer/Status/Currency filters
// this report has none of, and turns an always-visible dashboard into a click-to-generate one).
// Reuses ReportToolbar's own PRESETS/presetRange so "This Week" etc. can never mean something
// different here than anywhere else in Reports — the ONE canonical definition, never a second one.
// Navigates via the URL (?from=&to=&mode=) so app/(app)/reports/page.tsx (a Server Component)
// re-renders with the new period — no client data-fetch of its own.
//
// Three ways to pick a period, all producing the same inclusive from/to pair:
//   presets        — Today … This Year (company calendar day, todayInZone(tz)); from/to from presetRange.
//   Single Date    — ONE picker; from === to; the report covers exactly that business day.
//   Custom Range   — two pickers, both inclusive; navigates only once both are set and the end is
//                    not before the start (parseGeneralReportPeriod — the SAME check the server
//                    page and the export builder apply, so a reversed range is refused everywhere).
export default function GeneralReportPeriodToolbar({ tz, from, to, mode = "", error = null }: { tz: string; from: string; to: string; mode?: Mode; error?: string | null }) {
  const router = useRouter();
  const today = todayInZone(tz);

  const activePreset = useMemo(() => PRESETS.find((p) => {
    const r = presetRange(p.key, tz);
    return r.from === from && r.to === to;
  })?.key ?? null, [from, to, tz]);

  // Which control is open: the URL's own mode wins; otherwise derive it from the pair itself.
  const derived: Mode = mode || (activePreset ? "" : from && from === to ? "single" : from || to ? "custom" : "");
  const [view, setView] = useState<Mode>(derived);
  const [customFrom, setCustomFrom] = useState(from);
  const [customTo, setCustomTo] = useState(to);
  const [localError, setLocalError] = useState<string | null>(null);

  function go(nextFrom: string, nextTo: string, nextMode: Mode) {
    const sp = new URLSearchParams();
    if (nextFrom) sp.set("from", nextFrom);
    if (nextTo) sp.set("to", nextTo);
    if (nextMode && (nextFrom || nextTo)) sp.set("mode", nextMode);
    router.push(sp.toString() ? `/reports?${sp.toString()}` : "/reports");
  }

  function selectPreset(key: (typeof PRESETS)[number]["key"]) {
    setView(""); setLocalError(null);
    const r = presetRange(key, tz);
    go(r.from, r.to, "");
  }

  function selectSingle(date: string) {
    setLocalError(null);
    if (!date) return;
    const parsed = parseGeneralReportPeriod(date, date);
    if (!parsed.ok) { setLocalError(parsed.error); return; }
    go(date, date, "single");
  }

  function selectCustom(nextFrom: string, nextTo: string) {
    setCustomFrom(nextFrom); setCustomTo(nextTo);
    if (!nextFrom || !nextTo) { setLocalError(null); return; } // wait for the second date
    const parsed = parseGeneralReportPeriod(nextFrom, nextTo);
    if (!parsed.ok) { setLocalError(parsed.error); return; }
    setLocalError(null);
    go(nextFrom, nextTo, "custom");
  }

  const shownError = localError ?? error;

  return (
    <div className="rank-filter-bar" style={{ marginBottom: 0, rowGap: 8 }}>
      {PRESETS.map((p) => (
        <button key={p.key} type="button" className={`rank-filter-btn ${view === "" && activePreset === p.key ? "active" : ""}`} onClick={() => selectPreset(p.key)}>{p.label}</button>
      ))}
      <button type="button" className={`rank-filter-btn ${view === "single" ? "active" : ""}`} aria-pressed={view === "single"} onClick={() => { setView("single"); setLocalError(null); }}>
        <Icon name="report" size={12} style={{ marginRight: 4 }} />Single Date
      </button>
      <button type="button" className={`rank-filter-btn ${view === "custom" ? "active" : ""}`} aria-pressed={view === "custom"} onClick={() => { setView("custom"); setLocalError(null); }}>
        <Icon name="filter" size={12} style={{ marginRight: 4 }} />Custom Date Range
      </button>
      {view === "single" && (
        <div className="rank-filter-dates">
          <label className="field-label" htmlFor="general-report-single-date" style={{ margin: 0 }}>Date</label>
          <input id="general-report-single-date" type="date" className="field" style={{ width: "auto" }} value={from === to ? from : ""} max={today} onChange={(e) => selectSingle(e.target.value)} />
        </div>
      )}
      {view === "custom" && (
        <div className="rank-filter-dates">
          <input type="date" className="field" style={{ width: "auto" }} aria-label="Start date" value={customFrom} max={customTo || today} onChange={(e) => selectCustom(e.target.value, customTo)} />
          <span style={{ color: "var(--muted)", fontSize: 12.5 }}>to</span>
          <input type="date" className="field" style={{ width: "auto" }} aria-label="End date" value={customTo} min={customFrom} max={today} onChange={(e) => selectCustom(customFrom, e.target.value)} />
        </div>
      )}
      {shownError && <span role="alert" style={{ color: "var(--crit)", fontSize: 12.5 }}>{shownError}</span>}
    </div>
  );
}
