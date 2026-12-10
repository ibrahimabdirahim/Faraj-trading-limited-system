import Link from "next/link";
import { notFound } from "next/navigation";
import { checkPageAccess } from "@/lib/permissions";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import UserActivityExport from "@/components/audit/UserActivityExport";
import { PresenceBadge, activityText } from "@/components/users/Presence";
import { getUserProfile, ACTIVITY_PAGE_SIZE } from "@/lib/usageAnalytics";
import { durationText } from "@/lib/usageConfig";
import { getConfiguredTimezone, formatLocalDate, formatLocalTime } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// One user's usage. Same access rule as the Audit Log, because it shows the same records.
export default async function UserActivityPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ page?: string }> }) {
  const { allowed } = await checkPageAccess("audit-log", "view");
  if (!allowed) return <AccessDenied module="Audit Log" reason="Audit Log access is granted per-user via the Permission Matrix in User Management." />;
  const [{ id }, query, tz] = await Promise.all([params, searchParams, getConfiguredTimezone()]);
  const page = Math.max(1, Math.floor(Number(query.page)) || 1);
  const profile = await getUserProfile(id, page, tz);
  if (!profile) notFound();
  const { user, presence, stats, history, historyCount } = profile;
  const when = (d: Date | null) => (d ? `${formatLocalDate(d, tz)} ${formatLocalTime(d, tz, { withZone: true })}` : "Not recorded");
  const pages = Math.max(1, Math.ceil(historyCount / ACTIVITY_PAGE_SIZE));
  const info: [string, React.ReactNode][] = [
    ["Email", user.email], ["Role", user.role], ["Assigned branch", user.branch], ["Account status", user.accountStatus],
    ["Online status", <PresenceBadge key="p" presence={presence.presence} />], ["Last login", when(user.lastLoginAt)], ["Last activity", activityText(presence.lastActivityAt)],
  ];
  const usage: [string, string][] = [
    ["Successful logins", String(stats.logins)], ["Failed login attempts", String(stats.failedLogins)], ["Sessions tracked", String(stats.sessions)],
    ["Average session", durationText(stats.avgSessionMs)], ["Recorded actions (all time)", String(stats.totalActions)], ["Actions, last 7 days", String(stats.last7)],
    ["Actions, last 30 days", String(stats.last30)], ["Most recent login", when(stats.lastLoginAt)], ["Most recent logout", when(stats.lastLogoutAt)],
  ];
  const block = (title: string, items: [string, React.ReactNode][]) => (
    <div className="card" style={{ padding: 16 }}>
      <h3 style={{ fontSize: 14, marginBottom: 10 }}>{title}</h3>
      <dl style={{ display: "grid", gridTemplateColumns: "minmax(140px, auto) 1fr", gap: "7px 14px", fontSize: 13, margin: 0 }}>
        {items.map(([k, v]) => <div key={k} style={{ display: "contents" }}><dt style={{ color: "var(--muted)" }}>{k}</dt><dd style={{ margin: 0 }}>{v}</dd></div>)}
      </dl>
    </div>
  );

  return (
    <>
      <PageHeader title={user.name} subtitle="User activity" actions={<><Link className="btn" href="/audit-log">Audit Log</Link><Link className="btn" href="/users">User Management</Link></>} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))", gap: 16, marginBottom: 16 }}>
        {block("User information", info)}
        {block("Usage statistics", usage)}
      </div>
      <div className="card" style={{ padding: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
          <h3 style={{ fontSize: 14 }}>Activity history ({historyCount.toLocaleString("en-US")})</h3>
          {historyCount > 0 && <UserActivityExport userId={user.id} userName={user.name} />}
        </div>
        {history.length === 0 ? <p className="t-sub">No activity recorded.</p> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Date and time</th><th>Activity</th><th>Entity</th><th>Branch</th><th>Details</th></tr></thead>
            <tbody>{history.map((h) => (
              <tr key={h.id}><td className="t-sub" style={{ whiteSpace: "nowrap" }}>{when(h.createdAt)}</td><td style={{ textTransform: "capitalize" }}>{h.action}</td><td className="t-sub">{h.entity || "—"}</td><td className="t-sub">{h.branchName || "—"}</td><td className="t-sub audit-detail-cell">{h.detail}</td></tr>
            ))}</tbody>
          </table></div>
        )}
        {pages > 1 && (
          <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 12 }}>
            {page > 1 && <Link className="btn" href={`/audit-log/users/${user.id}?page=${page - 1}`}>Newer</Link>}
            <span className="t-sub">Page {page} of {pages}</span>
            {page < pages && <Link className="btn" href={`/audit-log/users/${user.id}?page=${page + 1}`}>Older</Link>}
          </div>
        )}
      </div>
    </>
  );
}
