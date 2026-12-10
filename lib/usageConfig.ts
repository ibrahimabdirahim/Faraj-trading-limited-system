// Usage-tracking rules (2026-12-10). Pure and client-safe: the thresholds and the definitions every screen and export shares.
import { IDLE_LOGOUT_MS } from "./idleTimeout";

export const HEARTBEAT_INTERVAL_MS = 60 * 1000; // an open, visible tab reports in this often
export const ONLINE_WINDOW_MS = 2 * 60 * 1000; // Online: an open session with a heartbeat this recent
export const RECENT_WINDOW_MS = 15 * 60 * 1000; // Recently Active: user input this recently, but not Online
export const DEFAULT_INACTIVE_DAYS = 30;
export const INACTIVE_DAY_CHOICES = [7, 30, 90];
// Signing in and out are access events, not work: they are counted as logins, never as "actions".
export const NON_WORK_ACTIONS = ["login", "logout"];

export type Presence = "online" | "recent" | "offline";
export const PRESENCE_LABEL: Record<Presence, string> = { online: "Online", recent: "Recently Active", offline: "Offline" };

export type SessionTimes = { loginAt: Date; lastSeenAt: Date; lastActivityAt: Date; endedAt: Date | null };

export const lastKnownAt = (s: Pick<SessionTimes, "lastSeenAt" | "lastActivityAt">): Date => (s.lastSeenAt > s.lastActivityAt ? s.lastSeenAt : s.lastActivityAt);
// A session nobody closed (browser shut, laptop asleep) is over once the idle timeout has passed since we last heard from it.
export const isLapsed = (s: SessionTimes, now: Date): boolean => !s.endedAt && now.getTime() - lastKnownAt(s).getTime() > IDLE_LOGOUT_MS;

// How long a FINISHED session lasted: sign-in to sign-out, or for a lapsed one sign-in to the last time we heard from it.
// null = still running; it is left out of averages.
export function sessionDurationMs(s: SessionTimes, now: Date): number | null {
  const end = s.endedAt ?? (isLapsed(s, now) ? lastKnownAt(s) : null);
  return end ? Math.max(0, end.getTime() - s.loginAt.getTime()) : null;
}

export function presenceOf(openSessions: SessionTimes[], lastActivity: Date | null, accountUsable: boolean, now: Date): Presence {
  if (!accountUsable) return "offline";
  if (openSessions.some((s) => !s.endedAt && now.getTime() - s.lastSeenAt.getTime() <= ONLINE_WINDOW_MS)) return "online";
  if (lastActivity && now.getTime() - lastActivity.getTime() <= RECENT_WINDOW_MS) return "recent";
  return "offline";
}

export const isInactive = (lastActivityAt: Date | null, days: number, now: Date): boolean => !lastActivityAt || now.getTime() - lastActivityAt.getTime() > days * 86_400_000;

export const average = (values: number[]): number | null => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

// null reads "Not available" — never 0: no recorded session is not a zero-length one.
export function durationText(ms: number | null): string {
  if (ms === null) return "Not available";
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return "under 1 min";
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return h ? `${h} h ${m} min` : `${m} min`;
}

export const USAGE_PERIODS = [
  { value: "today", label: "Today" }, { value: "yesterday", label: "Yesterday" }, { value: "7d", label: "Last 7 Days" }, { value: "30d", label: "Last 30 Days" },
  { value: "thisMonth", label: "This Month" }, { value: "lastMonth", label: "Last Month" }, { value: "custom", label: "Custom Range" },
] as const;
export type UsagePeriod = (typeof USAGE_PERIODS)[number]["value"];

// Calendar arithmetic on "YYYY-MM-DD" business dates (anchored at UTC midnight, so no timezone can shift them).
const anchor = (day: string) => { const [y, m, d] = day.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const text = (y: number, m: number, d: number) => { const x = new Date(Date.UTC(y, m, d)); return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, "0")}-${String(x.getUTCDate()).padStart(2, "0")}`; };
export const addDaysText = (day: string, n: number): string => { const a = anchor(day); return text(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate() + n); };
const isDay = (v: string | undefined): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(anchor(v).getTime()) && addDaysText(v, 0) === v;

export type UsageRange = { period: UsagePeriod; from: string; to: string };
// `today` is the business date (in the configured timezone) the caller computed. An unknown period or a bad custom date falls back to Last 7 Days.
export function resolveUsageRange(today: string, period?: string, from?: string, to?: string): UsageRange {
  const a = anchor(today), y = a.getUTCFullYear(), m = a.getUTCMonth();
  switch (period) {
    case "today": return { period, from: today, to: today };
    case "yesterday": { const d = addDaysText(today, -1); return { period, from: d, to: d }; }
    case "30d": return { period, from: addDaysText(today, -29), to: today };
    case "thisMonth": return { period, from: text(y, m, 1), to: today };
    case "lastMonth": return { period, from: text(y, m - 1, 1), to: text(y, m, 0) };
    case "custom": if (isDay(from) && isDay(to) && from <= to) return { period, from, to }; break;
  }
  return { period: "7d", from: addDaysText(today, -6), to: today };
}
