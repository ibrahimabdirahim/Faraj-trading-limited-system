import { redirect } from "next/navigation";
import { getCurrentUser, destroySession, isDatabaseConnectionError } from "@/lib/session";
import { getSettings } from "@/lib/settings";
import { getEffectivePermissions } from "@/lib/permissions";
import { prisma } from "@/lib/db";
import { startOfToday } from "@/lib/metrics";
import { getUnreadCount } from "@/lib/notifications";
import Sidebar from "@/components/layout/Sidebar";
import Topbar from "@/components/layout/Topbar";
import ToastHost from "@/components/shared/ToastHost";
import ReportWizard from "@/components/daily-reports/ReportWizard";
import IdleTimeoutMonitor from "@/components/shared/IdleTimeoutMonitor";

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

    settings = await getSettings();
    permissions = await getEffectivePermissions(user.id);
    branches = await prisma.branch.findMany({ where: { type: "branch", active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, manager: true } });

    const today = startOfToday();
    const reportsToday = await prisma.dailyReport.count({ where: { date: today, deletedAt: null } });
    pending = Math.max(0, branches.length - reportsToday);
    unreadNotifications = await getUnreadCount(user.id);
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
          <Topbar userName={user.name} role={user.roleRef.name} unreadNotifications={unreadNotifications} canCreateReport={permissions["daily-reports"].create} />
          <div className="content">{children}</div>
        </div>
        <ToastHost />
        <ReportWizard branches={branches} />
        <IdleTimeoutMonitor />
      </div>
    </>
  );
}
