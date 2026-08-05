// Generalizes the `.page-head/.page-title/.page-sub/.head-actions` markup every page currently
// hand-writes identically (Finance, Product Distribution, Suppliers, etc. — see app/globals.css
// for the shared CSS this already relies on).
export default function PageHeader({
  title, subtitle, actions,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="page-head">
      <div>
        <div className="page-title">{title}</div>
        {subtitle && <div className="page-sub">{subtitle}</div>}
      </div>
      {actions && <div className="head-actions">{actions}</div>}
    </div>
  );
}
