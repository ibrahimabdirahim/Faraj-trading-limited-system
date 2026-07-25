export default function DualCurrencyStat({
  icon, iconBg, iconColor, label, cdf, usd, cdfNegative, usdNegative,
}: {
  icon: React.ReactNode; iconBg: string; iconColor: string; label: string;
  cdf: string; usd: string; cdfNegative?: boolean; usdNegative?: boolean;
}) {
  return (
    <div className="card kpi-v2 kpi-dual hover-lift fade-in-up">
      <div className="kpi-top">
        <div className="kpi-ico" style={{ background: iconBg, color: iconColor }}>{icon}</div>
        <div className="kpi-label">{label}</div>
      </div>
      <div className="dual-currency">
        <div className="currency-chip cdf">
          <span className="currency-chip-label">CDF</span>
          <span className={`currency-chip-val ${cdfNegative ? "negative" : ""}`}>{cdf}</span>
        </div>
        <div className="currency-chip usd">
          <span className="currency-chip-label">USD</span>
          <span className={`currency-chip-val ${usdNegative ? "negative" : ""}`}>{usd}</span>
        </div>
      </div>
    </div>
  );
}
