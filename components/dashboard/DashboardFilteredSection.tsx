"use client";
import { useState } from "react";
import dynamic from "next/dynamic";
import { Coins, PiggyBank, Warehouse, Receipt } from "lucide-react";
import { fmt, fmtDateInput, MASKED_AMOUNT } from "@/lib/format";
import type { BranchComparisonRow, DateRangePreset, SupplierPaymentSummary } from "@/lib/metrics";
import StatCard from "@/components/shared/SummaryCard";
import DualCurrencyStat from "./DualCurrencyStat";
import DualCurrencyKpiCard from "./DualCurrencyKpiCard";
import { compareLabel } from "./KpiCard";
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

const today = () => fmtDateInput(new Date());

// The single global filter — owns the selected range and the one combined fetch that keeps
// every range-dependent KPI and all 3 charts in agreement (see app/api/dashboard-data/route.ts).
// "Top Performing Branches" is fetched and rendered separately (see app/(app)/page.tsx's
// TopBranchesSection) — it's all-time, not range-dependent, and lives outside .dash-2col so it
// can use the full page width instead of being squeezed into this column. Available Cash /
// Warehouse Stock are passed in as static props: point-in-time balances, never refetched here
// (see lib/metrics.ts's getAvailableCash comment — Available Cash is a running total, not a
// per-range figure).
export default function DashboardFilteredSection({
  initialData, initialPreset, availableCash, warehouseStockTotal, lowStockCount, hasReorderLevels,
  supplierPaymentSummary, supplierMasked,
}: {
  initialData: DashboardFilteredData; initialPreset: DateRangePreset;
  availableCash: { cdf: number | null; usd: number | null };
  warehouseStockTotal: number; lowStockCount: number; hasReorderLevels: boolean;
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
        {/* One card, two currencies, each with its own delta — replaces the old two single-currency
            KpiCard instances (Cash Collected CDF / Cash Collected USD). Still a reporting figure
            only — what branches reported collecting; Branch Payments never subtract from this
            (see Available Cash below, the only KPI a payment affects) — same "Report Only" tag,
            now shown once for the card rather than duplicated per currency. */}
        <DualCurrencyKpiCard
          icon={<Coins size={15} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label={`Overall Cash Collected (${data.label})`}
          cdf={financeMasked ? MASKED_AMOUNT : fmt(data.cashCollected.cdf ?? 0)} usd={financeMasked ? MASKED_AMOUNT : `$${fmt(data.cashCollected.usd ?? 0)}`}
          cdfDeltaPct={financeMasked ? null : data.cashCollected.cdfDeltaPct} usdDeltaPct={financeMasked ? null : data.cashCollected.usdDeltaPct}
          compareTo={cmp} href={financeMasked ? undefined : "/reports-daily"}
          sub={financeMasked ? undefined : "Report Only"}
        />
        <DualCurrencyKpiCard
          icon={<Receipt size={15} />} iconBg="var(--crit-soft)" iconColor="var(--crit)" label={`Total Expenses (${data.label})`}
          cdf={expensesMasked ? MASKED_AMOUNT : fmt(data.expenseBreakdown.totalCdf ?? 0)} usd={expensesMasked ? MASKED_AMOUNT : `$${fmt(data.expenseBreakdown.totalUsd ?? 0)}`}
          cdfDeltaPct={expensesMasked ? null : data.expenseBreakdown.cdfDeltaPct} usdDeltaPct={expensesMasked ? null : data.expenseBreakdown.usdDeltaPct}
          compareTo={cmp} href={expensesMasked ? undefined : "/finance/expenses"}
        />
        <DualCurrencyStat
          icon={<PiggyBank size={15} />} iconBg="var(--good-soft)" iconColor="var(--good)" label="Available Cash"
          cdf={availableCash.cdf === null ? MASKED_AMOUNT : `${availableCash.cdf < 0 ? "-" : ""}${fmt(Math.abs(availableCash.cdf))}`}
          usd={availableCash.usd === null ? MASKED_AMOUNT : `${availableCash.usd < 0 ? "-$" : "$"}${fmt(Math.abs(availableCash.usd))}`}
          cdfNegative={(availableCash.cdf ?? 0) < 0} usdNegative={(availableCash.usd ?? 0) < 0}
          href={availableCash.cdf === null ? undefined : "/finance"}
        />
        <StatCard icon={<Warehouse size={15} />} iconBg="var(--cdf-soft)" iconColor="var(--cdf)" label="Warehouse Stock" href="/inventory">
          <div className="kpi-val num">{fmt(warehouseStockTotal)}<span className="unit">units</span></div>
          <div className="kpi-second">
            {hasReorderLevels ? (
              <span className="sm" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <span style={{ width: 6, height: 6, borderRadius: "50%", background: lowStockCount > 0 ? "var(--warn)" : "var(--good)", display: "inline-block" }} />
                {lowStockCount} product{lowStockCount === 1 ? "" : "s"} low stock
              </span>
            ) : (
              <span className="sm" style={{ color: "var(--muted)" }}>No reorder levels set</span>
            )}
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
    </>
  );
}
