import { Coins, Landmark } from "lucide-react";

export default function DualCurrencyStat({
  icon, iconBg, iconColor, label, cdf, usd, cdfNegative, usdNegative,
}: {
  icon: React.ReactNode; iconBg: string; iconColor: string; label: string;
  cdf: string; usd: string; cdfNegative?: boolean; usdNegative?: boolean;
}) {
  return (
    <div className="card kpi-v2 kpi-dual hover-lift fade-in-up">
      <div className="kpi-dual-pattern" aria-hidden="true" />
      <div className="kpi-top">
        <div className="kpi-ico" style={{ background: iconBg, color: iconColor }}>{icon}</div>
        <div className="kpi-label">{label}</div>
      </div>
      <div className="dual-currency">
        <div className={`currency-card cdf ${cdfNegative ? "negative" : ""}`}>
          <span className="currency-pill"><Coins size={11} />CDF</span>
          <span className="currency-amt">{cdf}</span>
          <span className="currency-name">Congolese Franc</span>
        </div>
        <div className={`currency-card usd ${usdNegative ? "negative" : ""}`}>
          <span className="currency-pill"><Landmark size={11} />USD</span>
          <span className="currency-amt">{usd}</span>
          <span className="currency-name">US Dollar</span>
        </div>
      </div>
    </div>
  );
}
