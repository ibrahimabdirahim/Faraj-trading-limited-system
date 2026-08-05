"use client";
import { useState } from "react";
import dynamic from "next/dynamic";
import Icon from "@/components/shared/Icon";
import { fmt, money } from "@/lib/format";
import StatCard from "@/components/shared/SummaryCard";
import DualCurrencyStat from "./DualCurrencyStat";
import { ChartsRowSkeleton } from "@/components/shared/LoadingSkeletons";
import type { MonthlyProfitKpis, MonthlyBranchProfitRow, ProfitTrendPeriod, ProfitTrendSeries } from "@/lib/branchProfit";
import type { BranchMonthlyPerformanceRow } from "@/lib/metrics";

// Lazy-loaded behind one dynamic import (same single-shared-chunk pattern as DashboardCharts.tsx)
// — this section's 2 charts are only needed once an admin actually views the Dashboard, and
// share one recharts bundle instead of two.
const BranchProfitCharts = dynamic(() => import("./BranchProfitCharts"), { ssr: false, loading: () => <ChartsRowSkeleton /> });

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export type MonthlyProfitData = { kpis: MonthlyProfitKpis; rows: MonthlyBranchProfitRow[] };

// A separate section with its own month+year picker, NOT the dashboard's global from/to filter —
// resolveDateRange's presets (today/week/year/custom) don't cleanly map to a single discrete
// month for 4 of its 6 presets, so forcing Monthly Profit through that pipe would leave most
// presets with nothing to show. Visible only to Super Administrator/General Administrator (see
// canManageMonthlyProfit) — page.tsx simply doesn't render this section for anyone else.
export default function MonthlyProfitSection({
  initialMonth, initialYear, initialData, initialPerformanceRows, trendPeriods, trendSeries,
}: {
  initialMonth: number; initialYear: number; initialData: MonthlyProfitData;
  initialPerformanceRows: BranchMonthlyPerformanceRow[];
  trendPeriods: ProfitTrendPeriod[]; trendSeries: ProfitTrendSeries[];
}) {
  const [month, setMonth] = useState(initialMonth);
  const [year, setYear] = useState(initialYear);
  const [data, setData] = useState(initialData);
  const [performanceRows, setPerformanceRows] = useState(initialPerformanceRows);
  const [loading, setLoading] = useState(false);

  async function load(m: number, y: number) {
    setLoading(true);
    try {
      const [profitRes, perfRes] = await Promise.all([
        fetch(`/api/monthly-profit-data?month=${m}&year=${y}`),
        fetch(`/api/monthly-performance-data?month=${m}&year=${y}`),
      ]);
      if (profitRes.ok) setData(await profitRes.json());
      if (perfRes.ok) setPerformanceRows((await perfRes.json()).rows);
    } finally {
      setLoading(false);
    }
  }

  function onMonthChange(m: number) { setMonth(m); load(m, year); }
  function onYearChange(y: number) { setYear(y); load(month, y); }

  const years = Array.from({ length: 6 }, (_, i) => new Date().getFullYear() - 4 + i);
  const { kpis } = data;

  return (
    <div className="card" style={{ padding: 14, marginTop: 16 }}>
      <div className="card-head" style={{ padding: 0, marginBottom: 10 }}>
        <div><h3 style={{ fontSize: 14 }}>Monthly Branch Profit</h3><div className="sub">Official month-end figures reported by each branch</div></div>
        <div style={{ display: "flex", gap: 8, marginLeft: "auto" }}>
          <select className="field" style={{ width: "auto" }} value={month} onChange={(e) => onMonthChange(Number(e.target.value))}>
            {MONTH_NAMES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
          </select>
          <select className="field" style={{ width: "auto" }} value={year} onChange={(e) => onYearChange(Number(e.target.value))}>
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </div>
      </div>

      <div className="kpi-grid-v2 dash" style={{ opacity: loading ? 0.5 : 1, transition: "opacity .15s" }}>
        <DualCurrencyStat
          icon={<Icon name="trendUp" size={15} />} iconBg="var(--good-soft)" iconColor="var(--good)" label="Total Monthly Profit"
          cdf={fmt(kpis.totalCdf)} usd={`$${fmt(kpis.totalUsd)}`}
        />
        <StatCard icon={<Icon name="trophy" size={15} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Highest Profit Branch">
          {kpis.highestBranch ? (
            <>
              <div className="kpi-val">{kpis.highestBranch.branchName}</div>
              <div className="kpi-second"><span className="sm">{money(kpis.highestBranch.amount, kpis.highestBranch.currency as "CDF" | "USD")}</span></div>
            </>
          ) : <div className="kpi-val" style={{ fontSize: 13, color: "var(--muted)" }}>No entries yet</div>}
        </StatCard>
        <StatCard icon={<Icon name="trendDown" size={15} />} iconBg="var(--crit-soft)" iconColor="var(--crit)" label="Lowest Profit Branch">
          {kpis.lowestBranch ? (
            <>
              <div className="kpi-val">{kpis.lowestBranch.branchName}</div>
              <div className="kpi-second"><span className="sm">{money(kpis.lowestBranch.amount, kpis.lowestBranch.currency as "CDF" | "USD")}</span></div>
            </>
          ) : <div className="kpi-val" style={{ fontSize: 13, color: "var(--muted)" }}>Not enough entries</div>}
        </StatCard>
        <DualCurrencyStat
          icon={<Icon name="bars" size={15} />} iconBg="var(--info-soft)" iconColor="var(--info)" label="Average Branch Profit"
          cdf={fmt(kpis.averageCdf)} usd={`$${fmt(kpis.averageUsd)}`}
        />
      </div>

      <div className="profit-charts-wrap">
        <BranchProfitCharts
          comparisonRows={data.rows.map((r) => ({ branchId: r.branchId, branchName: r.branchName, branchColor: r.branchColor, amount: r.amount, currency: r.currency }))}
          trendPeriods={trendPeriods} trendSeries={trendSeries}
          cashVsProfitRows={performanceRows.map((r) => ({ branchId: r.branchId, branchName: r.branchName, cashCdf: r.cashCdf, monthlyProfitCdf: r.monthlyProfit && r.monthlyProfit.currency === "CDF" ? r.monthlyProfit.amount : null }))}
        />
      </div>
    </div>
  );
}
