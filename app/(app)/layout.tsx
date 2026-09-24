import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser, destroySession, isDatabaseConnectionError } from "@/lib/session";
import { getSettings } from "@/lib/settings";
import { getEffectivePermissions } from "@/lib/permissions";
import { prisma } from "@/lib/db";
import { startOfToday } from "@/lib/metrics";
import { getUnreadCount } from "@/lib/notifications";
import { checkTaskNotifications } from "@/app/actions";
import { getBranchAccess, branchWhere, branchIdWhere } from "@/lib/branchAccess";
import { getConfiguredTimezone } from "@/lib/timezone";
import { createPerfRecorder } from "@/lib/perfMonitor";
import Sidebar from "@/components/layout/Sidebar";
import Topbar from "@/components/layout/Topbar";
import MobileBottomNav from "@/components/layout/MobileBottomNav";
import ToastHost from "@/components/shared/ToastHost";
import ReportWizard from "@/components/daily-reports/ReportWizard";
import IdleTimeoutMonitor from "@/components/shared/IdleTimeoutMonitor";
import WorkspaceEscape from "@/components/shared/WorkspaceEscape";

// Already true implicitly — getCurrentUser() calls cookies(), which opts this whole subtree
// out of the server-side Full Route Cache automatically (confirmed via `npm run build`'s route
// list: every page under this layout is marked "ƒ Dynamic", not statically prerendered). Stated
// explicitly anyway so a future refactor can't silently reintroduce static rendering here by
// changing how the session is read — this layout carries per-user role/permissions/nav, and
// those must never be server-cached and shared across users.
export const dynamic = "force-dynamic";

// 2026-09-19 "Public Software Landing Page + Private Internal System" — noindex the entire
// authenticated application (every route under this layout, none of which defines its own
// `robots` to override this). The public marketing page (app/page.tsx) is the only route meant
// to appear in search results.
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // This layout wraps every authenticated page, so it's the first thing to run on every
  // request — if the database is unreachable, this is where that surfaces, before any
  // individual page's own checkPageAccess ever gets a chance to. Recovering here (rather than
  // letting a raw Prisma error propagate into Next's default error page) sends users to
  // /os instead of a crash.
  // Perf instrumentation (2026-09-16 "Performance Root-Cause Investigation — Login + Button
  // Clicks") — timing markers only, zero behavior change. This layout runs on EVERY authenticated
  // navigation (not just the first one after login), so this is the single most representative
  // place to capture real "click -> new page" server-side timing — see lib/perfMonitor.ts. Every
  // performance.now()/Date call lives inside createPerfRecorder() itself, never written directly
  // in this component's own body — eslint-plugin-react-hooks's `purity` rule (this project's
  // Next.js lint config) correctly rejects an impure call inlined in a Server Component's render.
  const perf = createPerfRecorder("layout");
  let user, settings, permissions, branches, pending, unreadNotifications, tz;
  try {
    // getCurrentUser() already returns null for a locked/deactivated account (see lib/session.ts).
    user = await perf.stage("getCurrentUser (session lookup)", () => getCurrentUser());
    if (!user) redirect("/os");

    // This layout wraps every authenticated page, so everything here runs on every single
    // navigation — reduced to 2 sequential waves instead of 4 (2026-09-16 "Live Interaction &
    // Performance Optimization"; was: getBranchAccess, then checkTaskNotifications, then a
    // 5-way Promise.all — 3 blocking round-trips before the KPI-adjacent batch even started).
    // Opportunistic sweep for due task reminders/due-today notifications — see
    // findDueTaskNotifications' own comment (lib/tasks.ts) for why this runs here instead of a
    // cron job, and checkTaskNotifications' own comment (app/actions.ts) for its throttle. Never
    // awaited: it used to block every navigation on 1-2 extra DB round trips for a best-effort
    // maintenance sweep that's now also throttled to once/minute — a reminder that becomes due in
    // the same instant a user navigates may show up in the bell count one navigation later
    // instead of the same one, an acceptable tradeoff. `.catch(() => {})` still applies so an
    // unhandled rejection from this fire-and-forget call can never surface anywhere.
    checkTaskNotifications().catch(() => {});
    // ReportWizard (the global "New Daily Report" launcher) and the sidebar's "N of M branches
    // reported today" progress must only ever offer/count branches this user is actually
    // authorized for — same branch-access rule as every other branch-scoped surface. Everything
    // in this batch is independent of everything else in it (settings/permissions/unread-count
    // don't need `access`, and `access` doesn't need them) — the only real dependency is the
    // SECOND batch below, which needs `access` itself.
    let access;
    [access, settings, permissions, unreadNotifications, tz] = await perf.stage(
      "wave 1: branchAccess+settings+permissions+unreadCount+tz (parallel)",
      () => Promise.all([
        getBranchAccess(user!.id, user!.roleRef?.key),
        getSettings(),
        getEffectivePermissions(user!.id),
        getUnreadCount(user!.id),
        // Free — getConfiguredTimezone() calls the SAME cache()-wrapped getSettings() already
        // being fetched above, so this is never a second DB round trip. Needed by ReportWizard's
        // own Date field default (2026-09-16 "Trace One Wrong Date Against Audit Log" — see
        // lib/format.ts's todayInZone for the real bug this closes).
        getConfiguredTimezone(),
      ]),
    );
    // Business-date "today" (startOfToday(tz)) — needs `tz` from wave 1 above, so this can't be
    // computed before that resolves (see 2026-09-17 "Fix and Standardize All Date Handling" —
    // startOfToday() now resolves in the configured company timezone, never the server's own
    // ambient one).
    const today = startOfToday(tz);
    let reportsToday: number;
    [branches, reportsToday] = await perf.stage(
      "wave 2: branches+reportsToday (parallel)",
      () => Promise.all([
        prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, manager: true } }),
        prisma.dailyReport.count({ where: { date: today, deletedAt: null, ...branchWhere(access) } }),
      ]),
    );
    pending = Math.max(0, branches.length - reportsToday);
    perf.finish();
  } catch (err) {
    if (!isDatabaseConnectionError(err)) throw err;
    await destroySession();
    redirect("/os");
  }

  return (
    <>
      {/* Mobile sidebar drawer toggle — see the .mobile-nav-* rules in app/globals.css for why
          this lives here (a plain checkbox, not React state) and Topbar's hamburger button. */}
      <input type="checkbox" id="mobile-nav" className="mobile-nav-check" aria-hidden="true" />
      <label htmlFor="mobile-nav" className="mobile-nav-backdrop" aria-hidden="true" />
      <div className="app">
        <Sidebar userName={user.name} role={user.roleRef.name} roleKey={user.roleRef?.key} pending={pending} companyName={settings.companyName} companyLogo={settings.companyLogo} permissions={permissions} />
        <div className="main">
          <Topbar userName={user.name} role={user.roleRef.name} unreadNotifications={unreadNotifications} canCreateReport={permissions["daily-reports"].create} companyName={settings.companyName} />
          <div className="content">{children}</div>
        </div>
        {/* Mobile-only (see .mobile-bottom-nav in globals.css) — always mounted, hidden via CSS
            above the mobile breakpoint so there's no layout shift crossing it. */}
        <MobileBottomNav permissions={permissions} pending={pending} roleKey={user.roleRef?.key} />
        <ToastHost />
        <ReportWizard branches={branches} tz={tz} />
        <IdleTimeoutMonitor />
        <WorkspaceEscape />
      </div>
    </>
  );
}
