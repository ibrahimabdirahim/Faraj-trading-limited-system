import Link from "next/link";
import { prisma } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import { checkPageAccess, ADMIN_TIER_ROLE_KEYS, type RoleKey } from "@/lib/permissions";
import { getConfiguredTimezone } from "@/lib/timezone";
import { withPerf } from "@/lib/perfMonitor";
import { getCashResetPreview, getSystemResetPreview } from "@/app/actions";
import { timeAgo } from "@/lib/format";
import Icon from "@/components/shared/Icon";
import SettingsForm from "@/components/settings/SettingsForm";
import AddBranchForm from "@/components/branches/AddBranchForm";
import EditBranchForm from "@/components/branches/EditBranchForm";
import DeleteBranchButton from "@/components/branches/DeleteBranchButton";
import LogoUpload from "@/components/settings/LogoUpload";
import ChangePasswordForm from "@/components/settings/ChangePasswordForm";
import MyAccountCard from "@/components/settings/MyAccountCard";
import CashResetPanel from "@/components/settings/CashResetPanel";
import SystemResetPanel from "@/components/settings/SystemResetPanel";
import AuditChangeViewer from "@/components/settings/AuditChangeViewer";
import HealthCheckPanel from "@/components/healthCheck/HealthCheckPanel";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

// "My Account" (own password) is self-service and available to every authenticated user
// regardless of the "settings" module permission — it only ever touches the caller's own
// record (see changeOwnPassword in app/actions.ts). Company-wide sections (company info,
// branches, backup, audit logs, danger zone) require settings.view; Danger Zone additionally
// requires the super_admin role specifically, checked again server-side in the action itself.
export default async function SettingsPage() {
  const { user, allowed: canViewSettings } = await checkPageAccess("settings", "view");
  const isSuperAdmin = user.roleRef.key === "super_admin";
  // Same hard, admin-tier-only rule the standalone /health-check route has always used (see
  // getSystemHealthCheck's own comment in app/actions.ts) — not a new permission-matrix module,
  // just this section's visibility gate, unchanged from before it moved here.
  const isAdminTier = ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey);

  // Five independent reads (none depends on another's result — canViewSettings/isSuperAdmin are
  // already known booleans by this point) batched into one Promise.all instead of five sequential
  // round-trips.
  const [settings, branches, logs, resetPreview, systemResetPreview, tz] = await withPerf("navigation:settings", () => Promise.all([
    getSettings(),
    canViewSettings ? prisma.branch.findMany({ orderBy: { sortOrder: "asc" } }) : Promise.resolve([]),
    canViewSettings ? prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 12, include: { user: true } }) : Promise.resolve([]),
    isSuperAdmin ? getCashResetPreview() : Promise.resolve(null),
    isSuperAdmin ? getSystemResetPreview() : Promise.resolve(null),
    getConfiguredTimezone(),
  ]));

  const NAV = [
    ...(canViewSettings ? [["#company", "Company & Currencies", "building"], ["#branches", "Branches", "branch"]] : []),
    ["#account", "My Account", "key"],
    ...(canViewSettings ? [["#backup", "Backup", "download"], ["#audit", "Audit Logs", "report"]] : []),
    ...(isAdminTier ? [["#health-check", "System Health Check", "shield"], ["#faraj-ai-analytics", "Faraj AI Analytics", "spark"]] : []),
    ...(isSuperAdmin ? [["#danger-zone", "Danger Zone", "alert"]] : []),
  ];

  return (
    <>
      <div className="page-head"><div><div className="page-title">Settings</div><div className="page-sub">Company, branches, currencies and system configuration</div></div></div>
      <div className="card set-grid">
        <div className="set-nav">
          {NAV.map((n, i) => <a key={n[0]} href={n[0]} className={i === 0 ? "on" : ""}><Icon name={n[2]} size={16} />{n[1]}</a>)}
        </div>
        <div className="set-body">
          {canViewSettings ? (
            <>
              <section id="company">
                <LogoUpload logo={settings.companyLogo} companyName={settings.companyName} />
                <SettingsForm initial={settings} />
              </section>

              <section id="branches" style={{ marginTop: 32 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                  <h3 style={{ fontSize: 16 }}>Branches</h3>
                  <AddBranchForm />
                </div>
                <div className="table-wrap" style={{ border: "1px solid var(--border)", borderRadius: 12 }}><table>
                  <thead><tr><th>Branch</th><th>Manager</th><th>Type</th><th>Status</th><th></th></tr></thead>
                  <tbody>{branches.map((b) => (
                    <tr key={b.id}><td><span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><span style={{ width: 10, height: 10, borderRadius: 3, background: b.color }} />{b.name}</span></td>
                      <td>{b.manager}</td><td className="dot-unit" style={{ textTransform: "capitalize" }}>{b.type}</td>
                      <td><span className={`status ${b.active ? "approved" : "missing"}`}><i />{b.active ? "Active" : "Inactive"}</span></td>
                      <td style={{ textAlign: "right", display: "flex", justifyContent: "flex-end", gap: 6 }}>
                        <EditBranchForm branch={{ id: b.id, name: b.name, manager: b.manager, color: b.color, type: b.type }} />
                        <DeleteBranchButton branch={{ id: b.id, name: b.name }} visible={isAdminTier} />
                      </td></tr>
                  ))}</tbody>
                </table></div>
              </section>

              <section style={{ marginTop: 32 }}>
                <div className="set-row"><div className="info"><h4>Users &amp; permissions</h4><p>Roles, branch access, login history and account security now live on their own page.</p></div>
                  <Link className="btn btn-primary" href="/users"><Icon name="users" className="ico" size={16} />Open User Management</Link></div>
              </section>
            </>
          ) : (
            <AccessDenied module="the rest of Settings" reason="Your role doesn't have permission to manage company settings, branches, backups, or audit logs." />
          )}

          <section id="account" style={{ marginTop: canViewSettings ? 32 : 0 }}>
            <h3 style={{ fontSize: 16, marginBottom: 8 }}>My Account</h3>
            {/* Own details from the SESSION user (checkPageAccess above) — never a client-supplied id. */}
            <MyAccountCard userId={user.id} />
            <ChangePasswordForm />
          </section>

          {canViewSettings && (
            <>
              <section id="backup" style={{ marginTop: 32 }}>
                <h3 style={{ fontSize: 16, marginBottom: 8 }}>Backup</h3>
                <div className="set-row"><div className="info"><h4>Database backup</h4><p>The database runs on PostgreSQL — use your hosting provider&apos;s automated backups (e.g. Render&apos;s daily Postgres backups) or run <code style={{ fontFamily: "var(--mono)", background: "var(--surface-2)", padding: "2px 6px", borderRadius: 5 }}>pg_dump</code> on a schedule.</p></div></div>
              </section>

              <section id="audit" style={{ marginTop: 32 }}>
                <h3 style={{ fontSize: 16, marginBottom: 8 }}>Audit Logs</h3>
                {logs.length ? (
                  <div className="table-wrap" style={{ border: "1px solid var(--border)", borderRadius: 12 }}><table>
                    <thead><tr><th>Action</th><th>Entity</th><th>Detail</th><th>By</th><th>When</th><th></th></tr></thead>
                    <tbody>{logs.map((l) => (
                      <tr key={l.id}><td className="t-name" style={{ textTransform: "capitalize" }}>{l.action}</td><td>{l.entity}</td>
                        <td className="dot-unit">{l.detail || "—"}</td><td>{l.user?.name ?? "—"}</td><td className="dot-unit">{timeAgo(l.createdAt)}</td>
                        <td><AuditChangeViewer action={l.action} entity={l.entity} previousValues={l.previousValues} newValues={l.newValues} /></td></tr>
                    ))}</tbody>
                  </table></div>
                ) : <p style={{ fontSize: 13, color: "var(--muted)" }}>No activity logged yet.</p>}
              </section>
            </>
          )}

          {isAdminTier && (
            <section id="health-check" style={{ marginTop: 32 }}>
              <h3 style={{ fontSize: 16, marginBottom: 4 }}>System Health Check</h3>
              <p style={{ fontSize: 13, color: "var(--muted)", marginBottom: 12 }}>Database, server, application, Faraj AI, and configuration status, plus a live financial-integrity sweep.</p>
              <HealthCheckPanel tz={tz} />
            </section>
          )}

          {isAdminTier && (
            <section id="faraj-ai-analytics" style={{ marginTop: 32 }}>
              <div className="set-row"><div className="info"><h4>Faraj AI Analytics</h4><p>Request volume, success rate, response time, local-handling rate, token usage, and intent breakdown for Faraj AI.</p></div>
                <Link className="btn btn-primary" href="/faraj-ai-analytics"><Icon name="spark" className="ico" size={16} />Open Faraj AI Analytics</Link></div>
            </section>
          )}

          {isSuperAdmin && resetPreview && systemResetPreview && (
            <section id="danger-zone" style={{ marginTop: 32 }}>
              <h3 style={{ fontSize: 16, marginBottom: 8 }}>Danger Zone</h3>
              <CashResetPanel preview={resetPreview} />
              <SystemResetPanel preview={systemResetPreview} />
            </section>
          )}
        </div>
      </div>
    </>
  );
}
