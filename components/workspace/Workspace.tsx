import Link from "next/link";
import Icon from "@/components/shared/Icon";
import { timeAgo } from "@/lib/format";
import { formatLocalTime, formatLocalWeekday, formatLocalLongDate } from "@/lib/timezone";
import type { WorkspaceData } from "@/lib/workspace";
import type { Module } from "@/lib/permissions";

type WorkspaceUser = { name: string; roleRef: { name: string }; active: boolean; locked: boolean };

// Mirrors the icon/color choices in components/layout/Sidebar.tsx's NAV (not imported — that
// list is a local, unexported const in a "use client" file, and this is a small enough,
// deliberate duplication of presentation-only metadata) so a restricted user's Quick Actions
// grid still feels like the same app as the sidebar they're looking at. Every entry is gated
// by the exact module:view permission below — never hardcoded per role.
// singleBranchLabel/singleBranchSub override the defaults once the branch-access layer
// (lib/branchAccess.ts) narrows every one of these pages to one branch — mirrors the exact
// wording the spec asks for ("My Branch Inventory", etc.); modules that read the same
// regardless of scope (Daily Reports, Branches) keep their plain label.
const WORKSPACE_ACTIONS: { module: Module; href: string; label: string; sub: string; icon: string; color: string; singleBranchLabel?: string; singleBranchSub?: string }[] = [
  { module: "daily-reports", href: "/reports-daily", label: "Daily Reports", sub: "Create or view today's report", icon: "report", color: "var(--info)" },
  // Products deliberately has no tile here either (2026-09-10) — same reasoning as
  // components/layout/Sidebar.tsx's NAV, which this list otherwise mirrors: it's an internal
  // Inventory entity now, reached via Inventory's own "+ Add Product"/View/Edit.
  { module: "inventory", href: "/inventory", label: "Inventory", sub: "View authorized inventory", icon: "inventory", color: "var(--warn)", singleBranchLabel: "My Branch Inventory", singleBranchSub: "View your branch's stock" },
  { module: "suppliers", href: "/suppliers", label: "Suppliers", sub: "View authorized supplier info", icon: "coins", color: "var(--good)" },
  { module: "branches", href: "/branches", label: "Branches", sub: "View branch information", icon: "branch", color: "var(--info)" },
  { module: "finance", href: "/finance", label: "Finance", sub: "View authorized finance data", icon: "finance", color: "var(--good)" },
  { module: "expense-management", href: "/finance/expenses", label: "Expenses", sub: "View authorized expenses", icon: "transfer", color: "var(--warn)", singleBranchLabel: "My Branch Expenses", singleBranchSub: "View your branch's expenses" },
  { module: "monthly-branch-profit", href: "/monthly-branch-profit", label: "Branch Performance", sub: "View branch performance", icon: "trophy", color: "var(--cdf)" },
  { module: "reports", href: "/reports", label: "Reports", sub: "Generate authorized reports", icon: "chart", color: "var(--info)", singleBranchLabel: "My Branch Reports", singleBranchSub: "Generate reports for your branch" },
  { module: "user-management", href: "/users", label: "User Management", sub: "Manage users", icon: "users", color: "var(--brand)" },
  { module: "audit-log", href: "/audit-log", label: "Audit Log", sub: "View the audit trail", icon: "history", color: "var(--warn)" },
];

function ActionTile({ href, label, sub, icon, color }: { href: string; label: string; sub: string; icon: string; color: string }) {
  return (
    <Link href={href} className="workspace-action">
      <span className="workspace-action-ico" style={{ background: `color-mix(in srgb, ${color} 16%, transparent)`, color }}>
        <Icon name={icon} size={18} />
      </span>
      <span className="workspace-action-body">
        <b>{label}</b>
        <span>{sub}</span>
      </span>
    </Link>
  );
}

export default function Workspace({ user, data, tz }: { user: WorkspaceUser; data: WorkspaceData; tz: string }) {
  const isSingleBranch = !data.allBranches && data.branchNames.length === 1;
  const actions = WORKSPACE_ACTIONS
    .filter((a) => data.permissions[a.module]?.view)
    .map((a) => (isSingleBranch && a.singleBranchLabel ? { ...a, label: a.singleBranchLabel, sub: a.singleBranchSub ?? a.sub } : a));
  const canViewProfile = data.permissions.settings?.view;
  const now = new Date();
  // Resolved in the configured business timezone via lib/timezone.ts (never the server process's
  // own default, UTC on Render) — the same "today" a viewer in Congo actually sees must never
  // silently roll over 2-3 hours early/late relative to their own wall clock.
  const dayLabel = formatLocalWeekday(tz);
  const dateLabel = formatLocalLongDate(tz);

  return (
    <div className="workspace">
      <div className="workspace-head">
        <h1>Welcome to Faraj OS</h1>
        <p>Your workspace is ready. Here are the tools and activities available to you.</p>
      </div>

      <div className="workspace-top-grid">
        <div className="card workspace-card">
          <div className="workspace-card-title"><Icon name="user" size={14} />Profile</div>
          <div className="workspace-profile-name">{user.name}</div>
          <div className="workspace-kv-list">
            <div className="workspace-kv"><span>Role</span><b>{user.roleRef.name}</b></div>
            {data.branchNames.length > 0 && (
              <div className="workspace-kv"><span>{isSingleBranch ? "Your Branch" : "Branches"}</span><b>{data.branchNames.join(", ")}</b></div>
            )}
            {data.allBranches && <div className="workspace-kv"><span>Branch</span><b>All branches</b></div>}
            <div className="workspace-kv">
              <span>Status</span>
              <span className={`status ${user.locked ? "blocked" : user.active ? "approved" : "missing"}`}>
                <i />{user.locked ? "Locked" : user.active ? "Active" : "Inactive"}
              </span>
            </div>
          </div>
        </div>

        <div className="card workspace-card">
          <div className="workspace-card-title"><Icon name="report" size={14} />Today</div>
          <div className="workspace-today-day">{dayLabel}</div>
          <div className="workspace-today-date">{dateLabel}</div>
          <div className="workspace-today-time">{formatLocalTime(now, tz, { withZone: true })}</div>
        </div>
      </div>

      {actions.length > 0 && (
        <div className="workspace-section">
          <div className="workspace-section-label">Quick Actions</div>
          <div className="workspace-actions-grid">
            {actions.map((a) => <ActionTile key={a.module} {...a} />)}
            <Link href="#workspace-notifications" className="workspace-action">
              <span className="workspace-action-ico" style={{ background: "color-mix(in srgb, var(--brand) 16%, transparent)", color: "var(--brand)" }}>
                <Icon name="bell" size={18} />
              </span>
              <span className="workspace-action-body"><b>Notifications</b><span>View notifications</span></span>
            </Link>
            {canViewProfile && (
              <Link href="/settings" className="workspace-action">
                <span className="workspace-action-ico" style={{ background: "color-mix(in srgb, var(--muted) 16%, transparent)", color: "var(--muted)" }}>
                  <Icon name="user" size={18} />
                </span>
                <span className="workspace-action-body"><b>My Profile</b><span>Manage personal profile</span></span>
              </Link>
            )}
          </div>
        </div>
      )}

      <div className="workspace-bottom-grid">
        <div className="card workspace-card">
          <div className="workspace-card-title"><Icon name="checkCircle" size={14} />My Tasks</div>
          {data.tasks.length === 0 ? (
            <div className="workspace-empty">Everything is up to date.</div>
          ) : (
            <div className="workspace-task-list">
              {data.tasks.map((t, i) => (
                <Link key={i} href={t.href} className="workspace-task">
                  <Icon name="alert" size={13} />
                  <span>{t.label}</span>
                </Link>
              ))}
            </div>
          )}
        </div>

        <div className="card workspace-card">
          <div className="workspace-card-title"><Icon name="history" size={14} />Recent Activity</div>
          {data.recentActivity.length === 0 ? (
            <div className="workspace-empty">No recent activity yet.</div>
          ) : (
            <div className="workspace-activity-list">
              {data.recentActivity.map((a, i) => (
                <div key={i} className="workspace-activity-row">
                  <span>{a.action} {a.entity}{a.detail ? ` — ${a.detail}` : ""}</span>
                  <b>{timeAgo(a.createdAt)}</b>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card workspace-card" id="workspace-notifications">
          <div className="workspace-card-title"><Icon name="bell" size={14} />Notifications</div>
          {data.notifications.length === 0 ? (
            <div className="workspace-empty">No notifications yet.</div>
          ) : (
            <div className="workspace-activity-list">
              {data.notifications.map((n) => (
                <div key={n.id} className="workspace-activity-row" style={{ opacity: n.readAt ? 0.65 : 1 }}>
                  <span><b style={{ fontWeight: n.readAt ? 500 : 700 }}>{n.title}</b>{n.body ? ` — ${n.body}` : ""}</span>
                  <b>{timeAgo(n.createdAt)}</b>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="workspace-help">
        <Icon name="info" size={14} />
        <span>
          Need help?{data.adminContactName ? ` Contact ${data.adminContactName}, or ` : " Contact your administrator, or "}
          {canViewProfile ? <Link href="/settings">manage your profile</Link> : "reach out for access to more tools"}.
        </span>
      </div>
    </div>
  );
}
