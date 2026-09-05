import { Spark } from "@/components/shared/ChartPrimitives";
import StatCard from "@/components/shared/SummaryCard";
import type { DateRangePreset } from "@/lib/metrics";

// "vs Yesterday" is only literally true when the dashboard's global filter is "Today" — every
// other preset compares against its own equivalent-length prior period (see previousPeriod in
// lib/metrics.ts), so the label reflects that instead of overclaiming "Yesterday" for e.g. a
// custom range or "This Month".
export function compareLabel(preset: DateRangePreset): string {
  return preset === "today" ? "vs Yesterday" : "vs previous period";
}

// Shared delta + sparkline row — used by both KpiCard (single-value KPIs) and DualCurrencyStat
// (Available Cash / Today's Expenses), so every trend indicator on the Dashboard looks and
// behaves the same. `deltaPct`/`series` are null for point-in-time KPIs (Available Cash,
// Warehouse Stock) which have no prior period to compare against.
export function KpiTrendRow({ deltaPct, series, label }: { deltaPct?: number | null; series?: number[] | null; label?: string }) {
  if (deltaPct == null && (!series || series.length < 2)) return null;
  const up = (deltaPct ?? 0) >= 0;
  const trendColor = deltaPct == null ? "var(--muted)" : up ? "var(--good)" : "var(--crit)";
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 3, gap: 6 }}>
      {deltaPct != null ? (
        <span style={{ fontSize: 9.5, fontWeight: 650, color: trendColor, whiteSpace: "nowrap" }}>
          {up ? "▲" : "▼"} {Math.abs(deltaPct).toFixed(1)}%{label ? ` ${label}` : ""}
        </span>
      ) : <span />}
      {series && series.length >= 2 && <Spark data={series} w={30} h={14} color={trendColor} fill={false} />}
    </div>
  );
}

export default function KpiCard({ icon, iconBg, iconColor, label, deltaPct, series, compareTo, href, children }: {
  icon: React.ReactNode; iconBg: string; iconColor: string; label: string;
  deltaPct?: number | null; series?: number[] | null; compareTo?: string; href?: string; children: React.ReactNode;
}) {
  return (
    <StatCard icon={icon} iconBg={iconBg} iconColor={iconColor} label={label} href={href}>
      {children}
      <KpiTrendRow deltaPct={deltaPct} series={series} label={compareTo} />
    </StatCard>
  );
}
