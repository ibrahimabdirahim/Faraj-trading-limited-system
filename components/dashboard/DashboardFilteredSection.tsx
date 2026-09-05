"use client";
import { useState } from "react";
import dynamic from "next/dynamic";
import { Coins, DollarSign, PiggyBank, Warehouse, ClipboardList, Receipt } from "lucide-react";
import { fmt, fmtDateInput, MASKED_AMOUNT } from "@/lib/format";
import type { BranchComparisonRow, DateRangePreset, SupplierPaymentSummary } from "@/lib/metrics";
import StatCard from "@/components/shared/SummaryCard";
import DualCurrencyStat from "./DualCurrencyStat";
import KpiCard, { compareLabel } from "./KpiCard";
import TopBranchesTable from "./TopBranchesTable";
import { ChartsRowSkeleton } from "@/components/shared/LoadingSkeletons";

// The 3 recharts-based charts are the heaviest dependency on this page — lazy-loaded (no SSR)
// behind ONE dynamic import of the combined DashboardCharts component (not 3 separate dynamic
// imports) so recharts and all 3 charts land in a single chunk instead of 3 near-duplicate
// chunks each independently bundling the full recharts dependency graph.
const DashboardCharts = dynamic(() => import("./DashboardCharts"), { ssr: false, loading: () => <ChartsRowSkeleton /> });

type BranchRow = Omit<BranchComparisonRow, "revenueCdf" | "revenueUsd"> & { revenueCdf: number | null; revenueUsd: number | null; pctDiffVsTop: number };
type ExpenseCategoryRow = { categoryName: string; color: string | null; cdf: number; usd: number };

export type DashboardFilteredData = {
  label: string;
  branchComparison: BranchRow[];
  // All-time (system start → now), never re-scoped by the filter above — see
  // getAllTimeBranchPerformance in lib/metrics.ts. Feeds TopBranchesTable only;
  // branchComparison (range-scoped) still feeds the "Branch Cash Collection" chart.
  topBranches: BranchRow[];
  cashCollected: {
    cdf: number | null; usd: number | null;
    cdfDeltaPct: number | null; usdDeltaPct: number | null;
    cdfSeries: number[] | null; usdSeries: number[] | null;
  };
  missingReportsCount: number; missingReportsPrevious: number; missingReportsDeltaPct: number;
  expenseBreakdown: { totalCdf: number | null; totalUsd: number | null; previousCdf: number | null; deltaPct: number | null; series: number[] | null; byCategory: ExpenseCategoryRow[] | null };
};

const PRESETS: { key: DateRangePreset; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "week", label: "This Week" },
  { key: "month", label: "This Month" },
  { key: "lastMonth", label: "Last Month" },
  { key: "year", label: "This Year" },
];

const today = () => fmtDateInput(new Date());

// The single global filter — owns the selected range and the one combined fetch that keeps
// every range-dependent KPI, all 3 charts, and the Top Branches table in agreement (see
// app/api/dashboard-data/route.ts). Available Cash / Warehouse Stock are passed in as static
// props: point-in-time balances, never refetched here (see lib/metrics.ts's getAvailableCash
// comment — Available Cash is a running total, not a per-range figure).
export default function DashboardFilteredSection({
  initialData, initialPreset, availableCash, warehouseStockTotal, lowStockCount, canViewBranchDetail,
  supplierPaymentSummary, supplierMasked,
}: {
  initialData: DashboardFilteredData; initialPreset: DateRangePreset;
  availableCash: { cdf: number | null; usd: number | null };
  warehouseStockTotal: number; lowStockCount: number;
  canViewBranchDetail: boolean;
  supplierPaymentSummary: SupplierPaymentSummary | null; supplierMasked: boolean;
}) {
  const [preset, setPreset] = useState<DateRangePreset>(initialPreset);
  const [customMode, setCustomMode] = useState<"single" | "range" | null>(null);
  const [customFrom, setCustomFrom] = useState(today());
  const [customTo, setCustomTo] = useState(today());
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
      <div className="rank-filter-bar" style={{ marginBottom: 0, flex: "none" }}>
        {PRESETS.map((p) => (
          <button key={p.key} className={`rank-filter-btn ${preset === p.key && !customMode ? "active" : ""}`} onClick={() => selectPreset(p.key)}>{p.label}</button>
        ))}
        <button className={`rank-filter-btn ${customMode === "single" ? "active" : ""}`} onClick={selectCustomSingle}>Custom Date</button>
        <button className={`rank-filter-btn ${customMode === "range" ? "active" : ""}`} onClick={selectCustomRange}>Custom Range</button>
        <span style={{ marginLeft: "auto", fontSize: 11.5, color: "var(--muted)", fontWeight: 600 }}>{data.label}</span>

        {customMode === "single" && (
          <div className="rank-filter-dates">
            <input type="date" className="field" style={{ width: "auto" }} value={customFrom} max={today()} onChange={(e) => onCustomFromChange(e.target.value)} />
          </div>
        )}
        {customMode === "range" && (
          <div className="rank-filter-dates">
            <input type="date" className="field" style={{ width: "auto" }} value={customFrom} max={customTo} onChange={(e) => onCustomFromChange(e.target.value)} />
            <span style={{ color: "var(--muted)", fontSize: 12.5 }}>to</span>
            <input type="date" className="field" style={{ width: "auto" }} value={customTo} min={customFrom} max={today()} onChange={(e) => onCustomToChange(e.target.value)} />
          </div>
        )}
      </div>

      <div className="dash-fit-kpis kpi-grid-v2 dash" style={{ opacity: loading ? 0.5 : 1, transition: "opacity .15s", pointerEvents: loading ? "none" : undefined }}>
        <KpiCard
          icon={<Coins size={15} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Cash Collected (CDF)"
          deltaPct={financeMasked ? null : data.cashCollected.cdfDeltaPct} series={financeMasked ? null : data.cashCollected.cdfSeries} compareTo={cmp}
          href={financeMasked ? undefined : "/reports-daily"}
        >
          <div className="kpi-val big num">{financeMasked ? MASKED_AMOUNT : fmt(data.cashCollected.cdf ?? 0)}<span className="unit">CDF</span></div>
          {/* A reporting figure only — what branches reported collecting. Branch Payments never
              subtract from this (see Available Cash below, the only KPI a payment affects). */}
          <span className="tag neutral" style={{ marginTop: 4, display: "inline-block" }}>Report Only</span>
        </KpiCard>
        <KpiCard
          icon={<DollarSign size={15} />} iconBg="var(--usd-soft)" iconColor="var(--usd)" label="Cash Collected (USD)"
          deltaPct={financeMasked ? null : data.cashCollected.usdDeltaPct} series={financeMasked ? null : data.cashCollected.usdSeries} compareTo={cmp}
          href={financeMasked ? undefined : "/reports-daily"}
        >
          <div className="kpi-val big num">{financeMasked ? MASKED_AMOUNT : `$${fmt(data.cashCollected.usd ?? 0)}`}</div>
          <span className="tag neutral" style={{ marginTop: 4, display: "inline-block" }}>Report Only</span>
        </KpiCard>
        <DualCurrencyStat
          icon={<PiggyBank size={15} />} iconBg="var(--good-soft)" iconColor="var(--good)" label="Available Cash"
          cdf={availableCash.cdf === null ? MASKED_AMOUNT : `${availableCash.cdf < 0 ? "-" : ""}${fmt(Math.abs(availableCash.cdf))}`}
          usd={availableCash.usd === null ? MASKED_AMOUNT : `${availableCash.usd < 0 ? "-$" : "$"}${fmt(Math.abs(availableCash.usd))}`}
          cdfNegative={(availableCash.cdf ?? 0) < 0} usdNegative={(availableCash.usd ?? 0) < 0}
          href={availableCash.cdf === null ? undefined : "/finance"}
        />
        <StatCard icon={<Warehouse size={15} />} iconBg="var(--cdf-soft)" iconColor="var(--cdf)" label="Warehouse Stock" href="/inventory">
          <div className="kpi-val num">{fmt(warehouseStockTotal)}<span className="unit">units</span></div>
          <div className="kpi-second"><span className="sm">{lowStockCount} low-stock</span></div>
        </StatCard>
        <DualCurrencyStat
          icon={<Receipt size={15} />} iconBg="var(--crit-soft)" iconColor="var(--crit)" label="Total Expenses"
          cdf={expensesMasked ? MASKED_AMOUNT : fmt(data.expenseBreakdown.totalCdf ?? 0)} usd={expensesMasked ? MASKED_AMOUNT : `$${fmt(data.expenseBreakdown.totalUsd ?? 0)}`}
          deltaPct={expensesMasked ? null : data.expenseBreakdown.deltaPct} series={expensesMasked ? null : data.expenseBreakdown.series} compareTo={cmp}
          href={expensesMasked ? undefined : "/finance/expenses"}
        />
        <StatCard icon={<ClipboardList size={15} />} iconBg="var(--warn-soft)" iconColor="var(--warn)" label="Pending Reports" href="/reports-daily">
          <div className="kpi-val num">{data.missingReportsCount}</div>
          <div className="kpi-second">
            <span className="sm" style={{ color: data.missingReportsDeltaPct <= 0 ? "var(--good)" : "var(--crit)" }}>
              {data.missingReportsDeltaPct <= 0 ? "▼" : "▲"} {Math.abs(data.missingReportsDeltaPct).toFixed(0)}% {cmp}
            </span>
          </div>
        </StatCard>
      </div>

      <DashboardCharts
        branchRows={data.branchComparison.map((r) => ({ branchId: r.id, branchName: r.name, color: r.color, revenueCdf: r.revenueCdf }))}
        financeMasked={financeMasked}
        supplierPaymentSummary={supplierPaymentSummary}
        supplierMasked={supplierMasked}
        expenseByCategory={data.expenseBreakdown.byCategory}
        expenseTotalCdf={data.expenseBreakdown.totalCdf ?? 0} expenseTotalUsd={data.expenseBreakdown.totalUsd ?? 0}
        expenseMasked={expensesMasked}
      />

      <div className="dash-fit-branches">
        {/* All-time by design (see DashboardFilteredData's own comment) — deliberately NOT
            data.label, which is the filter's own range label ("Today", "This Week", …) and
            would otherwise mislabel this panel's actually-all-time figures. */}
        <TopBranchesTable rows={data.topBranches} label="All-time" canViewBranchDetail={canViewBranchDetail} />
      </div>
    </>
  );
}
