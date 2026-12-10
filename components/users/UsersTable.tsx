"use client";
import { useMemo } from "react";
import Link from "next/link";
import { timeAgo } from "@/lib/format";
import Icon from "@/components/shared/Icon";
import { PresenceBadge, activityText } from "@/components/users/Presence";
import { PRESENCE_LABEL, DEFAULT_INACTIVE_DAYS, isInactive, type Presence } from "@/lib/usageConfig";
import type { PermissionMap } from "@/lib/permissionTypes";
import PageHeader from "@/components/shared/PageHeader";
import SearchInput from "@/components/shared/SearchInput";
import EntityFilter from "@/components/shared/EntityFilter";
import StatusBadge from "@/components/shared/StatusBadge";
import SortableHeader, { makeSortableHeader } from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import AddUserForm from "@/components/users/AddUserForm";
import EditUserForm, { type EditableUser } from "@/components/users/EditUserForm";
import UserRowActions from "@/components/users/UserRowActions";
import UserDetailModal, { type UserDetail } from "@/components/users/UserDetailModal";
import PermissionMatrixForm from "@/components/users/PermissionMatrixForm";

export type UserRow = {
  id: string; name: string; email: string; username: string; active: boolean; locked: boolean; lockReason: string;
  roleId: string; roleKey: string; roleName: string; allBranches: boolean; branchIds: string[]; branchNames: string[];
  createdAt: Date; lastLoginAt: Date | null;
  presence?: Presence | null; lastActivityAt?: Date | null;
  effective: PermissionMap; roleDefaults: PermissionMap;
};

const FILTER_DEFAULTS = { q: "", role: "all", status: "all", branch: "all", online: "all", days: String(DEFAULT_INACTIVE_DAYS) };
// Module-level, not inline — useSortableRows depends on this staying stable across renders.
const SORTERS = {
  name: (u: UserRow) => u.name, email: (u: UserRow) => u.email, role: (u: UserRow) => u.roleName,
  branch: (u: UserRow) => (u.allBranches ? "All Branches" : u.branchNames.join(", ")),
  status: (u: UserRow) => (u.locked ? "locked" : u.active ? "active" : "inactive"),
  // "Never" logged in = no value, so those users sort last in both directions.
  lastLogin: (u: UserRow) => (u.lastLoginAt ? new Date(u.lastLoginAt).getTime() : null),
  online: (u: UserRow) => (u.presence === "online" ? 0 : u.presence === "recent" ? 1 : 2),
  lastActivity: (u: UserRow) => (u.lastActivityAt ? new Date(u.lastActivityAt).getTime() : null),
};

export default function UsersTable({ users, roles, branches, currentUserId, canCreate, canEdit, canDelete, canExport, tz, showActivity }: {
  users: UserRow[]; roles: { id: string; key: string; name: string }[]; branches: { id: string; name: string }[]; currentUserId: string;
  canCreate: boolean; canEdit: boolean; canDelete: boolean; canExport?: boolean; tz: string; showActivity?: boolean;
}) {
  const [{ q, role: roleFilter, status: statusFilter, branch: branchFilter, online: onlineFilter, days }, setFilter] = useUrlFilters(FILTER_DEFAULTS);

  const filtered = useMemo(() => users.filter((u) => {
    if (q && !`${u.name} ${u.email} ${u.username}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (roleFilter !== "all" && u.roleId !== roleFilter) return false;
    if (statusFilter === "active" && (!u.active || u.locked)) return false;
    if (statusFilter === "inactive" && u.active) return false;
    if (statusFilter === "locked" && !u.locked) return false;
    if (branchFilter !== "all" && !u.allBranches && !u.branchIds.includes(branchFilter)) return false;
    if (showActivity && onlineFilter === "inactive") return u.active && isInactive(u.lastActivityAt ? new Date(u.lastActivityAt) : null, Number(days) || DEFAULT_INACTIVE_DAYS, new Date());
    if (showActivity && onlineFilter !== "all" && u.presence !== onlineFilter) return false;
    return true;
  }), [users, q, roleFilter, statusFilter, branchFilter, onlineFilter, days, showActivity]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS);

  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  const exportColumns = ["Name", "Email", "Username", "Role", "Branch", "Status", "Last Login", ...(showActivity ? ["Online Status", "Last Activity"] : [])];
  const exportRows = sorted.map((u) => [
    u.name, u.email, u.username || "—", u.roleName,
    u.allBranches ? "All Branches" : u.branchNames.join(", ") || "—",
    u.locked ? "Locked" : u.active ? "Active" : "Inactive",
    u.lastLoginAt ? timeAgo(u.lastLoginAt) : "Never",
    ...(showActivity ? [PRESENCE_LABEL[u.presence ?? "offline"], activityText(u.lastActivityAt ?? null)] : []),
  ]);

  return (
    <>
      <PageHeader
        title="User Management"
        subtitle={`${users.length} user${users.length === 1 ? "" : "s"}`}
        actions={canCreate && <AddUserForm branches={branches} roles={roles} />}
      />

      <div className="card" style={{ display: "flex", gap: 10, flexWrap: "wrap", padding: 14, marginBottom: 14, alignItems: "center" }}>
        <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search name or email…" width={240} />
        <EntityFilter value={roleFilter} onChange={(v) => setFilter("role", v)} allLabel="All roles" options={roles.map((r) => ({ value: r.id, label: r.name }))} />
        <EntityFilter value={statusFilter} onChange={(v) => setFilter("status", v)} allLabel="All statuses" options={[{ value: "active", label: "Active" }, { value: "inactive", label: "Inactive" }, { value: "locked", label: "Locked" }]} />
        <EntityFilter value={branchFilter} onChange={(v) => setFilter("branch", v)} allLabel="All branches" options={branches.map((b) => ({ value: b.id, label: b.name }))} />
        {showActivity && <EntityFilter value={onlineFilter} onChange={(v) => setFilter("online", v)} allLabel="Any online status" options={[{ value: "online", label: "Online" }, { value: "recent", label: "Recently Active" }, { value: "offline", label: "Offline" }, { value: "inactive", label: `Inactive ${Number(days) || DEFAULT_INACTIVE_DAYS}+ days` }]} />}
        {canExport && sorted.length > 0 && <ExportToolbar filename="users" title="User Management" columns={exportColumns} rows={exportRows} />}
      </div>

      <div className="card">
        <div className="table-wrap"><table>
          <thead><tr>
            <SortableHeader label="Name" sortKey="name" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
            {h("Email", "email")}{h("Role", "role")}{h("Branch", "branch")}{h("Status", "status")}
            <SortableHeader label="Last login" sortKey="lastLogin" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
            {showActivity && <>{h("Online Status", "online")}{h("Last Activity", "lastActivity")}</>}
            <th></th>
          </tr></thead>
          <tbody>
            {sorted.map((u) => {
              const statusLabel = u.locked ? "Locked" : u.active ? "Active" : "Inactive";
              const statusClass = u.locked ? "blocked" : u.active ? "approved" : "missing";
              const branchLabel = u.allBranches ? "All Branches" : u.branchNames.length ? u.branchNames.join(", ") : "—";
              const detail: UserDetail = {
                id: u.id, name: u.name, email: u.email, roleName: u.roleName, status: statusClass as UserDetail["status"],
                statusLabel, branchLabel, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt, lockReason: u.lockReason,
              };
              const editable: EditableUser = { id: u.id, name: u.name, email: u.email, username: u.username, active: u.active, roleId: u.roleId, allBranches: u.allBranches, branchIds: u.branchIds };
              return (
                <tr key={u.id}>
                  <td className="t-name">{u.name}</td>
                  <td className="num"><div>{u.email}</div><div className="t-sub">@{u.username || "—"}</div></td>
                  <td><span className="prod-cat">{u.roleName}</span></td>
                  <td className="dot-unit">{branchLabel}</td>
                  <td><StatusBadge status={statusClass} tone={statusClass as "approved" | "blocked" | "missing"} label={statusLabel} /></td>
                  <td className="dot-unit">{u.lastLoginAt ? timeAgo(u.lastLoginAt) : "Never"}</td>
                  {showActivity && <>
                    <td><PresenceBadge presence={u.presence ?? "offline"} /></td>
                    <td className="dot-unit">{activityText(u.lastActivityAt ?? null)}</td>
                  </>}
                  <td>
                    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                      {showActivity && <Link className="icon-btn" href={`/audit-log/users/${u.id}`} title="View Activity" aria-label={`View activity of ${u.name}`}><Icon name="history" size={15} /></Link>}
                      <UserDetailModal user={detail} tz={tz} />
                      {canEdit && <EditUserForm user={editable} branches={branches} roles={roles} isSelf={u.id === currentUserId} />}
                      {canEdit && <PermissionMatrixForm userId={u.id} userName={u.name} roleDefaults={u.roleDefaults} effective={u.effective} isSelf={u.id === currentUserId} />}
                      <UserRowActions userId={u.id} userName={u.name} locked={u.locked} active={u.active} isSelf={u.id === currentUserId} canEdit={canEdit} canDelete={canDelete} />
                    </div>
                  </td>
                </tr>
              );
            })}
            {!filtered.length && <tr><td colSpan={showActivity ? 9 : 7} style={{ textAlign: "center", color: "var(--muted)", padding: 24 }}>No users match your filters.</td></tr>}
          </tbody>
        </table></div>
      </div>
    </>
  );
}
