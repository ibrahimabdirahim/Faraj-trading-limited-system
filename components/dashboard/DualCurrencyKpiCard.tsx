import Link from "next/link";

// Side-by-side CDF/USD KPI card, each currency with its OWN value and its OWN delta% — unlike
// DualCurrencyStat (stacked CDF-then-USD, single shared delta), used for Available Cash where a
// single combined trend line is enough and the two currencies are never expected to move
// together. Cash Collected and Total Expenses both need each currency's own trend visible at a
// glance (they move independently, at different rates), and displayed as two columns rather than
// two separate cards to make clear these are one combined "how much today" answer in two
// currencies — never summed, never converted.
//
// Deliberately its OWN delta renderer (DeltaLine below), not the shared KpiTrendRow every
// single-column KPI card uses: KpiTrendRow puts the arrow, percentage, AND "vs X" label all on
// one `white-space:nowrap` line — fine in a full-width card, but here each currency only gets
// half the card's width, and "▲ 0.0% vs Yesterday" is wider than that half-column, so it
// overflowed into the neighboring column's text. Splitting the percentage and the "vs X" label
// onto two short lines (matching the two-line "↑ 12.5% / vs yesterday" shape from the original
// design spec) fits comfortably in a half-width column with no overflow.
function DeltaLine({ deltaPct, label }: { deltaPct?: number | null; label?: string }) {
  if (deltaPct == null) return null;
  const up = deltaPct >= 0;
  const color = up ? "var(--good)" : "var(--crit)";
  return (
    <div style={{ marginTop: 3 }}>
      <div style={{ fontSize: 10, fontWeight: 650, color, whiteSpace: "nowrap" }}>{up ? "▲" : "▼"} {Math.abs(deltaPct).toFixed(1)}%</div>
      {label && <div style={{ fontSize: 8.5, color: "var(--muted)", marginTop: 1 }}>{label}</div>}
    </div>
  );
}

export default function DualCurrencyKpiCard({
  icon, iconBg, iconColor, label, sub,
  cdf, usd, cdfDeltaPct, usdDeltaPct, compareTo, href,
}: {
  icon: React.ReactNode; iconBg: string; iconColor: string; label: string; sub?: string;
  cdf: string; usd: string;
  cdfDeltaPct?: number | null; usdDeltaPct?: number | null; compareTo?: string; href?: string;
}) {
  const className = `card kpi-v2 compact hover-lift fade-in-up${href ? " kpi-v2-link" : ""}`;
  const inner = (
    <>
      <div className="kpi-top">
        <div className="kpi-ico" style={{ background: iconBg, color: iconColor }}>{icon}</div>
        <div className="kpi-label">{label}</div>
      </div>
      <div className="dual-side">
        <div className="dual-side-col">
          <div className="dual-side-val">{cdf}<span className="unit">CDF</span></div>
          <DeltaLine deltaPct={cdfDeltaPct} label={compareTo} />
        </div>
        <div className="dual-side-col">
          <div className="dual-side-val">{usd}<span className="unit">USD</span></div>
          <DeltaLine deltaPct={usdDeltaPct} label={compareTo} />
        </div>
      </div>
      {sub && <span className="tag neutral" style={{ marginTop: 6, display: "inline-block" }}>{sub}</span>}
    </>
  );
  if (href) return <Link href={href} className={className}>{inner}</Link>;
  return <div className={className}>{inner}</div>;
}
