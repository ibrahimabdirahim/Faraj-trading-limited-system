"use client";
import { useState } from "react";
import { CASH_POSITION_LABEL } from "@/lib/cashWindow";
import { Coins, PiggyBank, Receipt, Truck, Building2, Boxes } from "lucide-react";
import { fmt, todayInZone, MASKED_AMOUNT } from "@/lib/format";
import type { BranchComparisonRow, DateRangePreset } from "@/lib/metrics";
import type { DashboardOverview } from "@/lib/dashboardOverview";
import type { DashboardTaskSummary } from "@/lib/tasks";
import type { SmartAlertsResult } from "@/lib/smartAlerts";
import DualCurrencyStat from "./DualCurrencyStat";
import DualCurrencyKpiCard from "./DualCurrencyKpiCard";
import SmartAlertsCompactControl from "./SmartAlertsCompactControl";
import { compareLabel } from "./KpiCard";

type BranchRow = Omit<BranchComparisonRow, "revenueCdf" | "revenueUsd"> & { revenueCdf: number | null; revenueUsd: number | null; pctDiffVsTop: number };
type ExpenseCategoryRow = { categoryName: string; color: string | null; cdf: number; usd: number };

export type DashboardFilteredData = {
  label: string;
  branchComparison: BranchRow[];
  cashCollected: {
    cdf: number | null; usd: number | null;
    cdfDeltaPct: number | null; usdDeltaPct: number | null;
    cdfSeries: number[] | null; usdSeries: number[] | null;
  };
  missingReportsCount: number; missingReportsPrevious: number; missingReportsDeltaPct: number;
  expenseBreakdown: { totalCdf: number | null; totalUsd: number | null; cdfDeltaPct: number | null; usdDeltaPct: number | null; series: number[] | null; byCategory: ExpenseCategoryRow[] | null };
};

const PRESETS: { key: DateRangePreset; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "week", label: "This Week" },
  { key: "month", label: "This Month" },
  { key: "lastMonth", label: "Last Month" },
  { key: "year", label: "This Year" },
];


// One-screen Dashboard redesign (2026-09-16) — this component now owns exactly two of the
// Dashboard's flex rows: the period-filter bar (rendered alongside `heroSlot`, the server-
// rendered DashboardHero passed down from app/(app)/page.tsx, so the two sit on one visual title
// row — see .dash-title-row, app/globals.css) and the 6-card KPI row below it. Every OTHER
// section (Cash Flow, Financial Position, Outstanding Money, Inventory Position, Smart Alerts,
// Supplier Payment Summary, Top Branches, Recent Activity) is now fetched and rendered
// independently, directly in app/(app)/page.tsx — none of them are period-filter-dependent (they
// are either their own self-contained widget, like Cash Flow's own 7D/30D/90D toggle, or an
// all-time point-in-time snapshot, like every getDashboardOverview() figure), so bundling them
// into this component's re-fetch cycle was never necessary and only made the render tree harder
// to reason about. Only Cash Collected and Total Expenses genuinely move with this filter.
// Available Cash / `overview` are passed in as static props: point-in-time balances/counts
// (getDashboardOverview, lib/dashboardOverview.ts), never refetched here (see lib/metrics.ts's
// getAvailableCash comment — Available Cash is a running total, not a per-range figure; every
// getDashboardOverview() field is the same kind of all-time snapshot).
export default function DashboardFilteredSection({
  heroSlot, initialData, initialPreset, availableCash, cashWindowLabel, overview,
  canSuppliers, canBranches, canInventory, tz,
  taskSummary, tasksMasked, smartAlerts,
}: {
  heroSlot: React.ReactNode;
  initialData: DashboardFilteredData; initialPreset: DateRangePreset;
  availableCash: { cdf: number | null; usd: number | null };
  // The canonical cash window's label (describeCashWindow, lib/cashWindow.ts) — shown under
  // Available Cash so this card and the Cash Flow visibly name the same window.
  cashWindowLabel: string;
  overview: DashboardOverview; tz: string;
  canSuppliers: boolean; canBranches: boolean; canInventory: boolean;
  taskSummary: DashboardTaskSummary; tasksMasked: boolean; smartAlerts: SmartAlertsResult;
}) {
  const [preset, setPreset] = useState<DateRangePreset>(initialPreset);
  const [customMode, setCustomMode] = useState<"single" | "range" | null>(null);
  const [customFrom, setCustomFrom] = useState(todayInZone(tz));
  const [customTo, setCustomTo] = useState(todayInZone(tz));
  const [data, setData] = useState(initialData);
  const [loading, setLoading] = useState(false);

  async function load(p: DateRangePreset, from?: string, to?: string) {
    setLoading(true);
    const qs = new URLSearchParams({ preset: p, ...(from ? { from } : {}), ...(to ? { to } : {}) });
    try {
      const res = await fetch(`/api/dashboard-data?${qs}`);
      if (res.ok) setData(await res.json());
    } finally {
      setLoading(false);
    }
  }

  function selectPreset(p: DateRangePreset) {
    setPreset(p);
    setCustomMode(null);
    load(p);
  }

  function selectCustomSingle() {
    setPreset("custom");
    setCustomMode("single");
    load("custom", customFrom, customFrom);
  }

  function selectCustomRange() {
    setPreset("custom");
    setCustomMode("range");
    load("custom", customFrom, customTo);
  }

  function onCustomFromChange(v: string) {
    setCustomFrom(v);
    if (customMode === "single") load("custom", v, v);
    else if (customMode === "range" && v <= customTo) load("custom", v, customTo);
  }

  function onCustomToChange(v: string) {
    setCustomTo(v);
    if (customMode === "range" && customFrom <= v) load("custom", customFrom, v);
  }

  const financeMasked = data.cashCollected.cdf === null;
  const expensesMasked = data.expenseBreakdown.totalCdf === null;
  const cmp = compareLabel(preset);

  return (
    <>
      <div className="dash-title-row">
        {heroSlot}
        {/* 2026-10-16 installed-app audit: `flex:none` (flex-shrink 0) kept this bar at its
            max-content width (~1066px for the nine controls), so on an 820px tablet it overflowed
            the title row and the page instead of wrapping, and on phones its own overflow-x:auto
            never engaged. Shrinkable now (no grow — desktop layout unchanged); phones give it a
            full-width scrolling line via `.dash-title-row .rank-filter-bar` in globals.css. */}
        <div className="rank-filter-bar" style={{ marginBottom: 0, flex: "0 1 auto", minWidth: 0 }}>
          {PRESETS.map((p) => (
            <button key={p.key} className={`rank-filter-btn ${preset === p.key && !customMode ? "active" : ""}`} onClick={() => selectPreset(p.key)}>{p.label}</button>
          ))}
          <button className={`rank-filter-btn ${customMode === "single" ? "active" : ""}`} onClick={selectCustomSingle}>Custom Date</button>
          <button className={`rank-filter-btn ${customMode === "range" ? "active" : ""}`} onClick={selectCustomRange}>Custom Range</button>

          {customMode === "single" && (
            <div className="rank-filter-dates">
              <input type="date" className="field" style={{ width: "auto" }} value={customFrom} max={todayInZone(tz)} onChange={(e) => onCustomFromChange(e.target.value)} />
            </div>
          )}
          {customMode === "range" && (
            <div className="rank-filter-dates">
              <input type="date" className="field" style={{ width: "auto" }} value={customFrom} max={customTo} onChange={(e) => onCustomFromChange(e.target.value)} />
              <span style={{ color: "var(--muted)", fontSize: 12.5 }}>to</span>
              <input type="date" className="field" style={{ width: "auto" }} value={customTo} min={customFrom} max={todayInZone(tz)} onChange={(e) => onCustomToChange(e.target.value)} />
            </div>
          )}

          {!tasksMasked && <SmartAlertsCompactControl summary={taskSummary} masked={tasksMasked} smartAlerts={smartAlerts} tz={tz} />}
        </div>
      </div>

      <div className="dash-kpi-row kpi-grid-v2 dash" style={{ opacity: loading ? 0.5 : 1, transition: "opacity .15s", pointerEvents: loading ? "none" : undefined }}>
        {/* One card, two currencies, each with its own delta — replaces the old two single-currency
            KpiCard instances (Cash Collected CDF / Cash Collected USD). Still a reporting figure
            only — what branches reported collecting; Cash Collections never subtract from this
            (see Available Cash below, the only KPI a payment affects) — same "Report Only" tag,
            now shown once for the card rather than duplicated per currency. */}
        <DualCurrencyKpiCard
          icon={<Coins size={15} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Cash Collected"
          cdf={financeMasked ? MASKED_AMOUNT : fmt(data.cashCollected.cdf ?? 0)} usd={financeMasked ? MASKED_AMOUNT : `$${fmt(data.cashCollected.usd ?? 0)}`}
          cdfDeltaPct={financeMasked ? null : data.cashCollected.cdfDeltaPct} usdDeltaPct={financeMasked ? null : data.cashCollected.usdDeltaPct}
          compareTo={cmp}
        />
        <DualCurrencyStat
          icon={<PiggyBank size={15} />} iconBg="var(--good-soft)" iconColor="var(--good)" label="Available Cash"
          cdf={availableCash.cdf === null ? MASKED_AMOUNT : `${availableCash.cdf < 0 ? "-" : ""}${fmt(Math.abs(availableCash.cdf))}`}
          usd={availableCash.usd === null ? MASKED_AMOUNT : `${availableCash.usd < 0 ? "-$" : "$"}${fmt(Math.abs(availableCash.usd))}`}
          cdfNegative={(availableCash.cdf ?? 0) < 0} usdNegative={(availableCash.usd ?? 0) < 0}
          href={availableCash.cdf === null ? undefined : "/finance"}
          caption={availableCash.cdf === null ? undefined : `${CASH_POSITION_LABEL} ${cashWindowLabel}`}
        />
        <DualCurrencyKpiCard
          icon={<Receipt size={15} />} iconBg="var(--crit-soft)" iconColor="var(--crit)" label="Total Expenses"
          cdf={expensesMasked ? MASKED_AMOUNT : fmt(data.expenseBreakdown.totalCdf ?? 0)} usd={expensesMasked ? MASKED_AMOUNT : `$${fmt(data.expenseBreakdown.totalUsd ?? 0)}`}
          cdfDeltaPct={expensesMasked ? null : data.expenseBreakdown.cdfDeltaPct} usdDeltaPct={expensesMasked ? null : data.expenseBreakdown.usdDeltaPct}
          compareTo={cmp} href={expensesMasked ? undefined : "/finance/expenses"}
        />
        {/* Supplier/Branch Outstanding, Total Stock Value — all-time point-in-time snapshots from
            getDashboardOverview() (lib/dashboardOverview.ts), same canonical source as the
            Supplier/Branch reports and the Financial Position/Inventory Position panels below —
            deliberately NO delta/sparkline here (a balance, not a period sum — see that file's
            own header comment on why no percentage change is invented for these). */}
        {canSuppliers && (
          <DualCurrencyStat
            icon={<Truck size={15} />} iconBg="var(--crit-soft)" iconColor="var(--crit)" label="Supplier Outstanding"
            cdf={overview.suppliers.cdf < 0 ? `(${fmt(Math.abs(overview.suppliers.cdf))})` : fmt(overview.suppliers.cdf)}
            usd={overview.suppliers.usd < 0 ? `($${fmt(Math.abs(overview.suppliers.usd))})` : `$${fmt(overview.suppliers.usd)}`}
            caption="Current balance — not period-filtered"
            cdfNegative={overview.suppliers.cdf < 0} usdNegative={overview.suppliers.usd < 0}
            href="/reports/operations?slug=outstanding-balance&auto=1"
          />
        )}
        {canBranches && (
          <DualCurrencyStat
            icon={<Building2 size={15} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Branch Outstanding"
            cdf={overview.branches.cdf < 0 ? `(${fmt(Math.abs(overview.branches.cdf))})` : fmt(overview.branches.cdf)}
            usd={overview.branches.usd < 0 ? `($${fmt(Math.abs(overview.branches.usd))})` : `$${fmt(overview.branches.usd)}`}
            caption="Current balance — not period-filtered"
            cdfNegative={overview.branches.cdf < 0} usdNegative={overview.branches.usd < 0}
            href="/reports/operations?slug=branch-settlement&auto=1"
          />
        )}
        {canInventory && (
          <DualCurrencyStat
            icon={<Boxes size={15} />} iconBg="var(--cdf-soft)" iconColor="var(--cdf)" label="Total Stock Value"
            cdf={fmt(overview.totalStockValue.cdf)} usd={`$${fmt(overview.totalStockValue.usd)}`}
            caption="Current stock position — valued at saved rates"
            href="/reports/inventory"
          />
        )}
      </div>
    </>
  );
}
