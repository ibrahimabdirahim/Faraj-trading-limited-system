import { redirect } from "next/navigation";
import { getCurrentUser, destroySession, isDatabaseConnectionError } from "@/lib/session";
import { getSettings } from "@/lib/settings";
import { getEffectivePermissions } from "@/lib/permissions";
import { prisma } from "@/lib/db";
import { startOfToday } from "@/lib/metrics";
import { getUnreadCount } from "@/lib/notifications";
import { checkTaskNotifications } from "@/app/actions";
import { getBranchAccess, branchWhere, branchIdWhere } from "@/lib/branchAccess";
import Sidebar from "@/components/layout/Sidebar";
import Topbar from "@/components/layout/Topbar";
import MobileBottomNav from "@/components/layout/MobileBottomNav";
import ToastHost from "@/components/shared/ToastHost";
import ReportWizard from "@/components/daily-reports/ReportWizard";
import IdleTimeoutMonitor from "@/components/shared/IdleTimeoutMonitor";

// Already true implicitly — getCurrentUser() calls cookies(), which opts this whole subtree
// out of the server-side Full Route Cache automatically (confirmed via `npm run build`'s route
// list: every page under this layout is marked "ƒ Dynamic", not statically prerendered). Stated
// explicitly anyway so a future refactor can't silently reintroduce static rendering here by
// changing how the session is read — this layout carries per-user role/permissions/nav, and
// those must never be server-cached and shared across users.
export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // This layout wraps every authenticated page, so it's the first thing to run on every
  // request — if the database is unreachable, this is where that surfaces, before any
  // individual page's own checkPageAccess ever gets a chance to. Recovering here (rather than
  // letting a raw Prisma error propagate into Next's default error page) sends users to
  // /login instead of a crash.
  let user, settings, permissions, branches, pending, unreadNotifications;
  try {
    // getCurrentUser() already returns null for a locked/deactivated account (see lib/session.ts).
    user = await getCurrentUser();
    if (!user) redirect("/login");

    // This layout wraps every authenticated page, so these 5 reads run on every single
    // navigation — none depends on another's result (reportsToday and branches.length are only
    // combined afterward, for `pending`), so they run concurrently instead of as 5 sequential
    // round trips, which is what made even the very first page after login feel slow.
    const today = startOfToday();
    // ReportWizard (the global "New Daily Report" launcher) and the sidebar's "N of M
    // branches reported today" progress must only ever offer/count branches this user is
    // actually authorized for — same branch-access rule as every other branch-scoped surface.
    const access = await getBranchAccess(user.id, user.roleRef?.key);
    // Opportunistic sweep for due task reminders/due-today notifications — see
    // findDueTaskNotifications' own comment (lib/tasks.ts) for why this runs here instead of a
    // cron job. Awaited before getUnreadCount below so a notification created by THIS sweep is
    // reflected in the bell count on the very same page load, not one request later. Never lets
    // a failure here take down the whole layout — it's a best-effort maintenance sweep, not
    // essential to rendering the page.
    await checkTaskNotifications().catch(() => {});
    let reportsToday: number;
    [settings, permissions, branches, reportsToday, unreadNotifications] = await Promise.all([
      getSettings(),
      getEffectivePermissions(user.id),
      prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, manager: true } }),
      prisma.dailyReport.count({ where: { date: today, deletedAt: null, ...branchWhere(access) } }),
      getUnreadCount(user.id),
    ]);
    pending = Math.max(0, branches.length - reportsToday);
  } catch (err) {
    if (!isDatabaseConnectionError(err)) throw err;
    await destroySession();
    redirect("/login");
  }

  return (
    <>
      {/* Mobile sidebar drawer toggle — see the .mobile-nav-* rules in app/globals.css for why
          this lives here (a plain checkbox, not React state) and Topbar's hamburger button. */}
      <input type="checkbox" id="mobile-nav" className="mobile-nav-check" aria-hidden="true" />
      <label htmlFor="mobile-nav" className="mobile-nav-backdrop" aria-hidden="true" />
      <div className="app">
        <Sidebar userName={user.name} role={user.roleRef.name} pending={pending} companyName={settings.companyName} companyLogo={settings.companyLogo} permissions={permissions} />
        <div className="main">
          <Topbar userName={user.name} role={user.roleRef.name} unreadNotifications={unreadNotifications} canCreateReport={permissions["daily-reports"].create} companyName={settings.companyName} />
          <div className="content">{children}</div>
        </div>
        {/* Mobile-only (see .mobile-bottom-nav in globals.css) — always mounted, hidden via CSS
            above the mobile breakpoint so there's no layout shift crossing it. */}
        <MobileBottomNav permissions={permissions} pending={pending} />
        <ToastHost />
        <ReportWizard branches={branches} canCreateProduct={permissions["products"].create} />
        <IdleTimeoutMonitor />
      </div>
    </>
  );
}
