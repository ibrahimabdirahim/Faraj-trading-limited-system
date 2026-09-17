"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { todayInZone } from "@/lib/format";
import { PRESETS, presetRange } from "./ReportToolbar";

// The General Report's own period selector (2026-09-17 "Reporting, Stock, Cash Flow & Balance
// Improvements") — deliberately NOT the full ReportToolbar (that component always renders
// Supplier/Declarer/Customer/Status/Currency filters this report has none of, and turns an
// always-visible dashboard into a click-to-generate one). Reuses ReportToolbar's own PRESETS/
// presetRange so "This Month" etc. can never mean something different here than anywhere else in
// Reports — the ONE canonical definition, never a second one. Navigates via the URL (?from=&to=)
// so app/(app)/reports/page.tsx (a Server Component) re-renders with the new period — no client
// data-fetch of its own.
export default function GeneralReportPeriodToolbar({ tz, from, to }: { tz: string; from: string; to: string }) {
  const router = useRouter();
  const [customOpen, setCustomOpen] = useState(false);

  const activePreset = useMemo(() => PRESETS.find((p) => {
    const r = presetRange(p.key, tz);
    return r.from === from && r.to === to;
  })?.key ?? null, [from, to, tz]);

  function go(nextFrom: string, nextTo: string) {
    const sp = new URLSearchParams();
    if (nextFrom) sp.set("from", nextFrom);
    if (nextTo) sp.set("to", nextTo);
    router.push(sp.toString() ? `/reports?${sp.toString()}` : "/reports");
  }

  function selectPreset(key: (typeof PRESETS)[number]["key"]) {
    setCustomOpen(false);
    const r = presetRange(key, tz);
    go(r.from, r.to);
  }

  return (
    <div className="rank-filter-bar" style={{ marginBottom: 0 }}>
      {PRESETS.map((p) => (
        <button key={p.key} className={`rank-filter-btn ${activePreset === p.key ? "active" : ""}`} onClick={() => selectPreset(p.key)}>{p.label}</button>
      ))}
      <button className={`rank-filter-btn ${customOpen || (!activePreset && (from || to)) ? "active" : ""}`} onClick={() => setCustomOpen(true)}><Icon name="filter" size={12} style={{ marginRight: 4 }} />Custom Date Range</button>
      {(customOpen || (!activePreset && (from || to))) && (
        <div className="rank-filter-dates">
          <input type="date" className="field" style={{ width: "auto" }} value={from} max={to || todayInZone(tz)} onChange={(e) => go(e.target.value, to)} />
          <span style={{ color: "var(--muted)", fontSize: 12.5 }}>to</span>
          <input type="date" className="field" style={{ width: "auto" }} value={to} min={from} max={todayInZone(tz)} onChange={(e) => go(from, e.target.value)} />
        </div>
      )}
    </div>
  );
}
