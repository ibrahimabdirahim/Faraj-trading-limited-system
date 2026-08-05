// The canonical KPI/summary card — was `components/dashboard/StatCard.tsx` (Dashboard-only);
// promoted here so every module can use the same card instead of hand-rolling its own (e.g.
// the Finance page's old inline `MiniStat` function, which duplicated this exact `.kpi-v2`/
// `.mini` shape). `compact` defaults to true to match the Dashboard's existing viewport-fit
// layout (see `.dash-fit` in app/globals.css) — pass `compact={false}` for a page with more
// vertical room to spare.
export default function SummaryCard({ icon, iconBg, iconColor, label, compact = true, children }: {
  icon: React.ReactNode; iconBg: string; iconColor: string; label: string; compact?: boolean; children: React.ReactNode;
}) {
  return (
    <div className={`card kpi-v2 hover-lift fade-in-up${compact ? " compact" : ""}`}>
      <div className="kpi-top">
        <div className="kpi-ico" style={{ background: iconBg, color: iconColor }}>{icon}</div>
        <div className="kpi-label">{label}</div>
      </div>
      {children}
    </div>
  );
}
