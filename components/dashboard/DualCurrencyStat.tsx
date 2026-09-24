import Link from "next/link";
import { KpiTrendRow } from "./KpiCard";
import NegativeBalanceBadge from "@/components/shared/NegativeBalanceBadge";

// Plain white card — no gradient/colored background, just the amount + a small unit tag, per
// "remove all background colors... clean white card design" (Available Cash / Today's Expenses
// still show both currencies in one card; Cash Collected is split into two single-currency
// KpiCard instances instead — see DashboardFilteredSection). Available Cash is allowed to go
// negative (see the Negative Balance business rule) — cdfNegative/usdNegative drive both the red
// text and the badge, never a clamp to zero.
export default function DualCurrencyStat({
  icon, iconBg, iconColor, label, cdf, usd, cdfNegative, usdNegative, deltaPct, series, compareTo, href, caption,
}: {
  icon: React.ReactNode; iconBg: string; iconColor: string; label: string;
  cdf: string; usd: string; cdfNegative?: boolean; usdNegative?: boolean;
  deltaPct?: number | null; series?: number[] | null; compareTo?: string; href?: string;
  // One small line under the amounts — the Available Cash card uses it for the canonical cash
  // window ("Cash Position 10 Sep 2026 – 24 Sep 2026"), the same string the Cash Flow shows.
  caption?: string;
}) {
  const className = `card kpi-v2 compact hover-lift fade-in-up${href ? " kpi-v2-link" : ""}`;
  const inner = (
    <>
      <div className="kpi-top">
        <div className="kpi-ico" style={{ background: iconBg, color: iconColor }}>{icon}</div>
        <div className="kpi-label">{label}</div>
      </div>
      <div className="dual-plain">
        <div className={`dual-plain-val ${cdfNegative ? "negative" : ""}`}>{cdf}<span className="unit">CDF</span>{cdfNegative && <NegativeBalanceBadge />}</div>
        <div className={`dual-plain-val ${usdNegative ? "negative" : ""}`}>{usd}<span className="unit">USD</span>{usdNegative && <NegativeBalanceBadge />}</div>
      </div>
      <KpiTrendRow deltaPct={deltaPct} series={series} label={compareTo} />
      {caption && <div className="kpi-second"><span className="sm">{caption}</span></div>}
    </>
  );
  if (href) return <Link href={href} className={className}>{inner}</Link>;
  return <div className={className}>{inner}</div>;
}
