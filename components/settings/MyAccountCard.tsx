import { prisma } from "@/lib/db";
import { timeAgo } from "@/lib/format";
import { formatLocalDateTime, getConfiguredTimezone } from "@/lib/timezone";

// "My Account" details (2026-10-17): the signed-in user's OWN name, username, email, role, branch
// assignment and status, resolved from the authenticated session's user id only — the page passes
// `userId` from checkPageAccess, never from a query string, form or client state, so no one can read
// another account's details through this card. Read-only, self-service: available to every
// authenticated user alongside the existing password change; it never exposes the password hash,
// sessions or permission overrides, and editing anyone (including oneself) stays in User
// Management under its own permissions.
export default async function MyAccountCard({ userId }: { userId: string }) {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { name: true, username: true, email: true, active: true, locked: true, allBranches: true, createdAt: true, lastLoginAt: true, roleRef: { select: { name: true } }, branches: { select: { branch: { select: { name: true } } }, orderBy: { branch: { sortOrder: "asc" } } } },
  });
  if (!u) return null;
  // Timestamps (last sign-in, created) are live instants: shown in the company timezone with the
  // timestamp formatter, never the UTC-getter business-date formatters (scripts/dateTimeAudit.ts).
  const tz = await getConfiguredTimezone();
  const status = u.locked ? "Locked" : u.active ? "Active" : "Inactive";
  const branches = u.allBranches ? "All branches" : u.branches.length ? u.branches.map((b) => b.branch.name).join(", ") : "No branch assigned";
  const rows: [string, string][] = [
    ["Name", u.name], ["Username", u.username ?? "—"], ["Email", u.email], ["Role", u.roleRef.name], ["Branch access", branches], ["Status", status],
    ["Last sign-in", u.lastLoginAt ? `${timeAgo(u.lastLoginAt)} · ${formatLocalDateTime(u.lastLoginAt, tz)}` : "—"], ["Member since", formatLocalDateTime(u.createdAt, tz)],
  ];
  return (
    <div className="set-row" data-testid="my-account-card">
      <div className="info" style={{ flex: 1 }}>
        <h4>My account details</h4>
        <p>The account you are signed in as. To change your name, email, role or branch access, ask an administrator (User Management).</p>
        <dl className="my-account-grid">
          {rows.map(([k, v]) => (<div key={k}><dt>{k}</dt><dd>{v}</dd></div>))}
        </dl>
      </div>
    </div>
  );
}
