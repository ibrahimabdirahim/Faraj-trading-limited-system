import { getSettings } from "./settings";

// The single centralized timezone utility — every displayed timestamp (top-bar clock, greeting,
// Recent Business Activity, Audit Log, exports, ...) must resolve its timezone through
// getConfiguredTimezone() and format through the functions below, never through the server
// process's or the viewer's browser's own local timezone. Database timestamps are always
// stored/queried in UTC (unchanged) — only display is converted.

export const DEFAULT_TIMEZONE = "Africa/Lubumbashi";

export const TIMEZONE_OPTIONS: { value: string; label: string }[] = [
  { value: "Africa/Lubumbashi", label: "Lubumbashi — CAT (UTC+2)" },
  { value: "Africa/Kinshasa", label: "Kinshasa — WAT (UTC+1)" },
  { value: "Africa/Nairobi", label: "Nairobi — EAT (UTC+3)" },
];

// Fixed abbreviations for the timezones this app actually configures — Intl's own
// `timeZoneName: "short"` renders African zones as "GMT+2" rather than "CAT"/"EAT"/"WAT" (most
// ICU data only catalogs abbreviations for zones that observe DST), so these are supplied
// directly. Any other IANA zone (if ever configured) falls back to a computed "UTC+N" instead.
const TZ_ABBREVIATIONS: Record<string, string> = {
  "Africa/Lubumbashi": "CAT",
  "Africa/Nairobi": "EAT",
  "Africa/Kinshasa": "WAT",
};

// Reads the configured company timezone (Settings → Company & Currencies). There is no
// per-user override in this app (no timezone field on User) — every viewer sees the same
// company-configured local time, which is what "Otherwise use the Faraj OS company timezone"
// reduces to when no per-user setting exists.
export async function getConfiguredTimezone(): Promise<string> {
  const settings = await getSettings();
  return settings.companyTimezone || DEFAULT_TIMEZONE;
}

function tzAbbreviation(tz: string, date: Date): string {
  if (TZ_ABBREVIATIONS[tz]) return TZ_ABBREVIATIONS[tz];
  const part = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "shortOffset" }).formatToParts(date).find((p) => p.type === "timeZoneName");
  return (part?.value ?? "").replace("GMT", "UTC") || tz;
}

function civilDateInZone(date: Date, tz: string): { y: number; m: number; d: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get("year"), m: get("month"), d: get("day") };
}

// The civil calendar date AND wall-clock hour of an ARBITRARY instant in `tz` — e.g. for a
// read-only diagnostic deciding whether a stored `createdAt` fell inside a specific hour window
// of its own CAT calendar day (scripts/auditHistoricalBusinessDates.ts). Every Intl.DateTimeFormat
// call in this app lives here, never inlined at the call site (see docs/DATE_TIME_ARCHITECTURE.md).
export function civilDateAndHourInZone(date: Date, tz: string): { y: number; m: number; d: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get("year"), m: get("month"), d: get("day"), hour: get("hour") };
}

// ---- An INSTANT read as a business date (2026-10-05 "One canonical business date") ------------
// The three helpers below are the ONLY sanctioned way to turn a stored instant into a business
// calendar date or wall-clock time. They exist so no call site ever reaches for a UTC getter
// (formatBusinessDateInput / fmtDate / fmtDateInput — correct ONLY for a UTC-midnight-anchored
// business-date column) or a local getter (getHours / getMonth — the server's or the browser's
// zone) on a real timestamp. At 00:30 CAT on 5 Oct the instant is 4 Oct 22:30 UTC: a UTC getter
// says the 4th, these say the 5th.

// "2026-10-05" — the calendar day an instant falls on in `tz`.
export function businessDateOfInstant(date: Date | string, tz: string): string {
  const { y, m, d } = civilDateInZone(typeof date === "string" ? new Date(date) : date, tz);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// "00:30" — the wall-clock time of an instant in `tz` (24-hour, zero-padded).
export function civilTimeInZone(date: Date | string, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(typeof date === "string" ? new Date(date) : date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${get("hour")}:${get("minute")}`;
}

// For a column that holds BOTH conventions (StockMovement.date: every receipt / dispatch /
// settlement writer stores a UTC-midnight business date, while a manual stock adjustment stores
// the instant it was made — the column has no separate createdAt, and the adjustment's duplicate
// guard needs that instant). A value at exactly UTC midnight is a business date and is read as
// one; anything else is an instant and is read in `tz`. Lets existing rows show the right day
// without rewriting them.
export function storedDateToBusinessDate(date: Date, tz: string): string {
  const isDateOnly = date.getUTCHours() === 0 && date.getUTCMinutes() === 0 && date.getUTCSeconds() === 0 && date.getUTCMilliseconds() === 0;
  if (isDateOnly) return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
  return businessDateOfInstant(date, tz);
}

// The same wall-clock moment `months` calendar months later, in `tz` — for a repeating reminder
// (an instant with a time of day). Month arithmetic happens on the civil date AS LIVED in `tz`,
// never with setMonth on the server's own clock; a day that doesn't exist in the target month
// (31 Jan + 1 month) clamps to that month's last day.
export function addMonthsInZone(date: Date, months: number, tz: string): Date {
  const { y, m, d } = civilDateInZone(date, tz);
  const [hh, mm] = civilTimeInZone(date, tz).split(":").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const ty = first.getUTCFullYear(), tm = first.getUTCMonth() + 1;
  const lastDay = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  return zonedDateTimeToUtc(ty, tm, Math.min(d, lastDay), hh, mm, 0, tz);
}

// "21 Aug 2026" — matches lib/format.ts's fmtDate output shape, but resolved in `tz` instead of
// the runtime's own local timezone. For call sites (like Audit Log's export) that need the date
// and time as separate columns rather than formatLocalDateTime's combined compact form.
export function formatLocalDate(date: Date | string, tz: string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: tz }).format(d);
}

// The business day ("YYYY-MM-DD") an instant fell on in `tz` — comparable with a stored business date.
export function businessDayOf(date: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

// "9:26 AM", or "9:26 AM CAT" with withZone — always resolved in `tz` via Intl's own `timeZone`
// option, regardless of which process (browser or Node server) happens to execute this.
export function formatLocalTime(date: Date | string, tz: string, opts?: { withZone?: boolean }): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz }).format(d);
  return opts?.withZone ? `${time} ${tzAbbreviation(tz, d)}` : time;
}

// Compact activity/audit timestamp: "9:26 AM" if `date`'s civil day in `tz` is today, "Aug 20,
// 9:26 AM" if it's another day this year, "Aug 20, 2026, 9:26 AM" if older — "today" is always
// decided by the calendar date IN `tz`, never the server's or browser's own timezone.
export function formatLocalDateTime(date: Date | string, tz: string, opts?: { withZone?: boolean }): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const time = formatLocalTime(d, tz, opts);
  const dc = civilDateInZone(d, tz);
  const nc = civilDateInZone(new Date(), tz);
  if (dc.y === nc.y && dc.m === nc.m && dc.d === nc.d) return time;
  const monthDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: tz }).format(d);
  if (dc.y === nc.y) return `${monthDay}, ${time}`;
  return `${monthDay}, ${dc.y}, ${time}`;
}

// "Friday, 21 August 2026" — the dashboard hero's date label, in the configured timezone.
export function formatLocalDateLabel(tz: string): string {
  return new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: tz }).format(new Date());
}

// "Wednesday" / "21 August 2026" — the same weekday+date formatLocalDateLabel combines into one
// string, split into two pieces for layouts that show them on separate lines (e.g. Workspace's
// own "Today" card). Exist so no OTHER file ever needs to construct its own
// `new Intl.DateTimeFormat(...)` — every Intl.DateTimeFormat call in this app lives here, in the
// one official timezone utility (see this file's own header comment / docs/DATE_TIME_ARCHITECTURE.md).
export function formatLocalWeekday(tz: string): string {
  return new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: tz }).format(new Date());
}
export function formatLocalLongDate(tz: string): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: tz }).format(new Date());
}
// "September 2026" — a month heading for a given instant (e.g. a UTC-midnight-anchored business
// date such as the first of the month), resolved in `tz`. Added 2026-09-23 for the Branch Manager
// Dashboard's "Branch Performance (This Month)" panel; lives here for the same reason as the two above.
export function formatLocalMonthLabel(date: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: tz }).format(date);
}

export function getGreeting(tz: string): string {
  const hour = Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: tz }).format(new Date()));
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

// Reconstructs the real UTC instant for a given Y-M-D H:M:S wall-clock reading IN `tz` — the
// reverse of what Intl's `timeZone` option does for display. Standard offset-correction: guess
// the UTC instant, read what wall-clock time that guess actually shows in `tz`, and correct by
// however far off the guess was. No timezone library needed for this one conversion.
function zonedDateTimeToUtc(y: number, m: number, d: number, hour: number, minute: number, second: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d, hour, minute, second);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(guess));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asIfUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return new Date(guess - (asIfUtc - guess));
}

function zonedMidnightToUtc(y: number, m: number, d: number, tz: string): Date {
  return zonedDateTimeToUtc(y, m, d, 0, 0, 0, tz);
}

// Parses a "YYYY-MM-DD" date + "HH:MM" time as wall-clock in `tz`, returning the real UTC instant
// — for a genuine DATE+TIME field (Category C: neither a pure Business Date nor a system-
// generated timestamp), e.g. Task.reminderDate/dueDate combined with their own free-text
// reminderTime/dueTime fields. A user picking "12 Sep, 9:00 AM" means that wall-clock moment AS
// LIVED IN THE COMPANY'S OWN CONFIGURED TIMEZONE, never the server's ambient process timezone
// (the same bug class `new Date(dateStr + "T" + timeStr + ":00")` — no zone suffix, parsed as
// ambient-local per the ECMAScript spec — caused for pure business dates; see
// docs/DATE_TIME_ARCHITECTURE.md's "Known remaining gap" note this function closes). Throws on a
// malformed date or time string, same discipline as parseBusinessDate (lib/businessDate.ts).
export function parseZonedDateTime(dateStr: string, timeStr: string, tz: string): Date {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!dm) throw new Error(`parseZonedDateTime: "${dateStr}" is not a YYYY-MM-DD date string.`);
  const tm = /^(\d{2}):(\d{2})$/.exec(timeStr);
  if (!tm) throw new Error(`parseZonedDateTime: "${timeStr}" is not an HH:MM time string.`);
  const [y, mo, d] = [Number(dm[1]), Number(dm[2]), Number(dm[3])];
  const [hour, minute] = [Number(tm[1]), Number(tm[2])];
  if (hour > 23 || minute > 59) throw new Error(`parseZonedDateTime: "${timeStr}" is not a valid HH:MM time.`);
  const date = zonedDateTimeToUtc(y, mo, d, hour, minute, 0, tz);
  // Same out-of-range guard as parseBusinessDate — Date.UTC silently normalizes an invalid
  // calendar date (e.g. day 30 of February) instead of throwing, so verify it round-trips.
  const check = civilDateInZone(date, tz);
  if (check.y !== y || check.m !== mo || check.d !== d) throw new Error(`parseZonedDateTime: "${dateStr}" is not a real calendar date.`);
  return date;
}

// "2026-09-16" in `tz`, right now — the machine-readable counterpart to formatLocalDate, for the
// one legitimate non-display use a business-timezone "today" has: dating a generated file (report
// PDF/Excel/CSV filenames). Deliberately NOT built from `new Date().toISOString().slice(0, 10)`
// (that's UTC, exactly the pattern this file exists to replace) — reuses civilDateInZone the same
// way every other function here does.
export function formatLocalDateStamp(tz: string): string {
  const { y, m, d } = civilDateInZone(new Date(), tz);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// Start of "today" in `tz`, as a real UTC Date — for range-filtering queries (e.g.
// getRecentActivity in lib/metrics.ts) that must decide "today" using the company timezone.
// Deliberately separate from lib/metrics.ts's own startOfToday(), which is shared by Daily
// Reports/branch metrics that are out of scope for this fix and must keep their existing
// (server-local) behavior unchanged.
export function startOfTodayInZone(tz: string): Date {
  const { y, m, d } = civilDateInZone(new Date(), tz);
  return zonedMidnightToUtc(y, m, d, tz);
}

// Start of "today" in `tz`, as a UTC-MIDNIGHT-ANCHORED business-date Date — the SAME anchoring
// convention parseBusinessDate (lib/businessDate.ts) uses for every business-date column
// (DailyReport.date, CompanyExpense.date, SupplierPurchase.date, Task.dueDate, Goal.startDate,
// ...). Deliberately DIFFERENT from startOfTodayInZone just above, which returns the actual zoned
// INSTANT of midnight (for filtering a real timestamp field like createdAt) — comparing a
// business-date column against that would silently be off by the timezone's own UTC offset (2
// hours for CAT), since a business-date row's stored instant is always UTC midnight, never
// "midnight AS LIVED in tz". Use this one for any "Today"/"This Week"/etc. preset that ultimately
// filters a business-date field (lib/metrics.ts's resolveDateRange/startOfToday and everything
// built on them); use startOfTodayInZone for a timestamp field. (2026-09-17 "Fix and Standardize
// All Date Handling" — this closes the gap startOfTodayInZone's own original comment documented as
// deliberately out of scope: "Daily Reports/branch metrics... must keep their existing (server-
// local) behavior unchanged" no longer applies once this exists.)
export function businessTodayInZone(tz: string): Date {
  const { y, m, d } = civilDateInZone(new Date(), tz);
  return new Date(Date.UTC(y, m - 1, d));
}

// The exclusive end of TODAY's business day (tomorrow's UTC-midnight-anchored business date) in
// the configured company timezone — THE bound every LIVE balance passes to openingAmountsAsOf
// (lib/openingEligibility.ts), so a live balance applies the exact same "an opening counts only
// once in force" rule as a report closing on today's date (2026-10-01 "Final accounting
// consistency audit"). Server-side only (reads the configured timezone from settings).
export async function businessDayEndNow(): Promise<Date> {
  const today = businessTodayInZone(await getConfiguredTimezone());
  return new Date(today.getTime() + 24 * 60 * 60 * 1000);
}

// Start/end of a GIVEN "YYYY-MM-DD" calendar day, as real UTC instants, in `tz` (2026-09-16 "Live
// Date/Time Verification And Fix"). For range-filtering a SYSTEM TIMESTAMP field (createdAt,
// generatedAt, approvedAt — an actual instant, e.g. GeneratedReport.generatedAt) by a
// date-picker's "from"/"to" — a viewer picking "12 Sep – 15 Sep" means those calendar days AS
// LIVED IN THE COMPANY'S OWN TIMEZONE, not raw UTC and not the server's ambient timezone. This is
// the timestamp-filtering counterpart to lib/format.ts's parseBusinessDate/endOfBusinessDate,
// which stay UTC-anchored on purpose because a pure BUSINESS DATE (Purchase.date, Payment.date,
// ...) has no time-of-day or timezone concept at all — never conflate the two: a business date
// uses parseBusinessDate, a system-timestamp range filter uses these.
export function startOfDayInZone(dateStr: string, tz: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr);
  if (!m) throw new Error(`startOfDayInZone: "${dateStr}" is not a YYYY-MM-DD date string.`);
  return zonedMidnightToUtc(Number(m[1]), Number(m[2]), Number(m[3]), tz);
}

export function endOfDayInZone(dateStr: string, tz: string): Date {
  return new Date(startOfDayInZone(dateStr, tz).getTime() + 24 * 60 * 60 * 1000 - 1);
}
