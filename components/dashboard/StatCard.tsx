// Always compact — the Dashboard's viewport-fit layout (see .dash-fit in globals.css) is this
// component's only remaining consumer.
export default function StatCard({ icon, iconBg, iconColor, label, children }: {
  icon: React.ReactNode; iconBg: string; iconColor: string; label: string; children: React.ReactNode;
}) {
  return (
    <div className="card kpi-v2 compact hover-lift fade-in-up">
      <div className="kpi-top">
        <div className="kpi-ico" style={{ background: iconBg, color: iconColor }}>{icon}</div>
        <div className="kpi-label">{label}</div>
      </div>
      {children}
    </div>
  );
}
