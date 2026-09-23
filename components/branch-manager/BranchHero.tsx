import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";

// Every value here is the authenticated user's own real branch row (lib/branchManagerDashboard.ts)
// — never a typed-in name or location. `notes` is the only free-text location-like field the
// Branch model has; it is shown only when set.
export default function BranchHero({ name, notes, active }: { name: string; notes: string; active: boolean }) {
  return (
    <div className="card bm-hero">
      <div className="bm-hero-body">
        <div className="bm-hero-title"><span>{name}</span><StatusBadge status={active ? "approved" : "missing"} tone={active ? "approved" : "missing"} label={active ? "Active" : "Inactive"} /></div>
        <div className="bm-hero-meta">{notes ? <span><Icon name="building" size={13} /> {notes}</span> : null}<span><Icon name="dashboard" size={13} /> Branch Manager Dashboard</span></div>
        <div className="bm-hero-quote">&ldquo;Manage Today, Build a Stronger Tomorrow&rdquo;</div>
      </div>
      <div className="bm-hero-badge"><Icon name="trendUp" size={26} /><div>Consistent Operations<br />Stronger Results</div></div>
    </div>
  );
}
