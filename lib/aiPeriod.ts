import "server-only";
// Faraj AI — centralized period resolver. Detects a time-period phrase in a chat message and
// turns it into the exact same {preset, customFrom, customTo} shape lib/metrics.ts's
// resolveDateRange() already knows how to turn into precise start/end dates — this file never
// computes a business date range itself beyond what the existing preset union already covers
// ("today"/"yesterday"/"week"/"month"/"lastMonth"/"year"), and only falls back to an explicit
// "custom" range (still resolved by the same startOfToday/dayStart/addDays/startOfWeek helpers
// resolveDateRange itself is built from) for periods that union doesn't name yet.
//
// Uses lib/metrics.ts's own startOfToday(tz) — the SAME business-timezone-aware "today" boundary
// every branch/report/expense figure Faraj AI actually queries (getBranchComparison,
// getCashCollectedInRange, getCompanyExpenseBreakdown, ...) resolves its own "today" through
// (2026-09-17 "Fix and Standardize All Date Handling" — startOfToday() itself was fixed to resolve
// in the CONFIGURED COMPANY TIMEZONE rather than the server's own ambient one; this file follows
// suit so Faraj AI's notion of "today" never disagrees with the notion the underlying data it
// queries uses). `now` is a REQUIRED parameter throughout this file, never defaulted — the same
// explicit contract lib/format.ts's todayInZone(tz) and lib/metrics.ts's startOfToday(tz)
// establish, so a caller can never silently resolve "today" against the wrong timezone by
// forgetting to pass it (a synchronous default here can't call the async getConfiguredTimezone()
// itself, and defaulting to a hardcoded fallback would be exactly the kind of silent, easy-to-miss
// wrong-timezone fallback this whole architecture exists to make impossible).
import { addDays, startOfWeek, type DateRangePreset } from "./metrics";
import { isValidBusinessDate } from "./businessDate";
import { fmtDateInput } from "./format";

// `now` (and every Date this file constructs from it) is UTC-midnight-anchored — the business-
// date convention startOfToday(tz) itself uses (see lib/businessDate.ts's parseBusinessDate) — so
// this is just fmtDateInput/formatBusinessDateInput under another name, kept for this file's own
// readability at each call site. UTC getters throughout this file (never local ones, which would
// re-interpret an already-correct instant through the server's own ambient timezone and can shift
// it by a day under a non-UTC-offset ambient TZ — the exact bug an earlier version of this file
// fixed for the OPPOSITE mismatch, back when startOfToday() was still server-local-anchored; see
// git history for "Universal Date & Period Understanding" if that context is ever needed again).
function localIso(d: Date): string {
  return fmtDateInput(d);
}

export type ResolvedPeriod = { preset: DateRangePreset; customFrom?: string; customTo?: string; label: string };

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTH_RE = "(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)";
const MONTH_NAMES_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// Flat lookup covering exactly the tokens MONTH_RE's alternation can capture — no fuzzy prefix
// matching, so it can never misresolve a token MONTH_RE didn't actually match.
const MONTH_LOOKUP: Record<string, number> = {
  january: 0, jan: 0, february: 1, feb: 1, march: 2, mar: 2, april: 3, apr: 3, may: 4,
  june: 5, jun: 5, july: 6, jul: 6, august: 7, aug: 7, september: 8, sep: 8, sept: 8,
  october: 9, oct: 9, november: 10, nov: 10, december: 11, dec: 11,
};
function monthIndex(name: string): number {
  return MONTH_LOOKUP[name.toLowerCase()] ?? -1;
}

// "September 2026" — plain UTC getters + a fixed name array, never .toLocaleDateString() (resolves
// the calendar month in whatever timezone the executing process happens to be in, which could
// disagree with a UTC-anchored value's own intended calendar month right at a boundary).
function fmtMonthYear(year: number, month0: number): string {
  return `${MONTH_NAMES_FULL[month0]} ${year}`;
}

// Whole calendar month [1st, next 1st) — shared by every "month name (+ year)" branch below.
function monthRange(year: number, month0: number): ResolvedPeriod {
  const from = new Date(Date.UTC(year, month0, 1));
  const to = new Date(Date.UTC(year, month0 + 1, 1));
  return { preset: "custom", customFrom: localIso(from), customTo: localIso(addDays(to, -1)), label: fmtMonthYear(year, month0) };
}

// A genuinely impossible calendar date ("31 February", "32 September") must never silently
// roll over into the following month the way a raw `new Date(y, m0, d)` would (e.g.
// `new Date(2026, 1, 31)` quietly becomes 3 March 2026) — every candidate below is validated
// through the SAME canonical calendar check the rest of the app already uses for business dates
// (isValidBusinessDate, lib/businessDate.ts) before it's ever returned. An invalid candidate
// returns null here, exactly like "no recognizable date at all" — callers already treat that as
// "ask for clarification, never guess" (see resolvePeriodPhrase's own top-of-file comment).
function toValidDate(y: number, m0: number, d: number): { y: number; m0: number; d: number } | null {
  const iso = `${y}-${String(m0 + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return isValidBusinessDate(iso) ? { y, m0, d } : null;
}

// ---- Single-date parsing — the shared primitive every "on/as of/specific date" branch below
// reuses, so there's exactly one place that decides date-format ambiguity (this app displays and
// inputs dates DD/MM/YYYY throughout — see lib/format.ts's fmtDate/fmtDateInput — so a bare
// slash-date here follows the same convention, never MM/DD). Returns null (never a guess) when
// the text doesn't contain a recognizable single date, OR when it names an impossible calendar
// date (see toValidDate above).
export function parseWrittenDate(text: string, now: Date): { y: number; m0: number; d: number } | null {
  const q = text.toLowerCase();

  // ISO: 2026-09-01
  let m = q.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return toValidDate(+m[1], +m[2] - 1, +m[3]);

  // DD/MM/YYYY or DD-MM-YYYY (this app's own date convention — never MM/DD).
  m = q.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/);
  if (m) return toValidDate(+m[3], +m[2] - 1, +m[1]);

  // "1 September 2026" / "1st September 2026"
  m = q.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}\\s+(\\d{4})\\b`));
  if (m) { const mi = monthIndex(m[2]); if (mi >= 0) return toValidDate(+m[3], mi, +m[1]); }

  // "September 1, 2026" / "September 1 2026"
  m = q.match(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`));
  if (m) { const mi = monthIndex(m[1]); if (mi >= 0) return toValidDate(+m[3], mi, +m[2]); }

  // "1 September" / "September 1" — no year given, so infer the most recent occurrence (this
  // year, unless that's still in the future, in which case last year) — never a future guess.
  m = q.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}\\b(?!\\s+\\d)`));
  if (m) { const mi = monthIndex(m[2]); if (mi >= 0) return inferYear(mi, +m[1], now); }
  m = q.match(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*,?\\s*\\d{4})`));
  if (m) { const mi = monthIndex(m[1]); if (mi >= 0) return inferYear(mi, +m[2], now); }

  return null;
}

function inferYear(month0: number, day: number, now: Date): { y: number; m0: number; d: number } | null {
  // Year inference must itself only ever try YEARS that produce a real calendar date — a day
  // that's impossible in EVERY year (e.g. "31 September", which has no 31st in any year) must
  // still come back null, never silently rolled over in whichever year toValidDate is first
  // tried against.
  const thisYear = toValidDate(now.getUTCFullYear(), month0, day);
  if (!thisYear) return toValidDate(now.getUTCFullYear() - 1, month0, day);
  const candidate = new Date(Date.UTC(now.getUTCFullYear(), month0, day));
  return candidate.getTime() > now.getTime() ? toValidDate(now.getUTCFullYear() - 1, month0, day) : thisYear;
}

function singleDay(y: number, m0: number, d: number, label?: string): ResolvedPeriod {
  const date = new Date(Date.UTC(y, m0, d));
  const iso = localIso(date);
  // "16 Sep 2026" via a fixed abbreviation array, never .toLocaleDateString() — see fmtMonthYear's
  // own comment for why.
  const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return { preset: "custom", customFrom: iso, customTo: iso, label: label ?? `${String(d).padStart(2, "0")} ${MONTH_ABBR[m0]} ${y}` };
}

// The most recent occurrence of `targetWeekday` (0=Sun..6=Sat) that is today-or-earlier —
// "this <weekday>" additionally requires it to fall within the current calendar week (Mon-Sun);
// "last <weekday>" requires the PRIOR calendar week; a bare weekday name (neither qualifier) uses
// whichever is more recent, capped at today (never a future date).
function resolveWeekday(targetWeekday: number, qualifier: "this" | "last" | null, now: Date): Date {
  const monday = startOfWeek(now);
  const thisWeekOccurrence = addDays(monday, targetWeekday === 0 ? 6 : targetWeekday - 1);
  if (qualifier === "this") return thisWeekOccurrence;
  if (qualifier === "last") return addDays(thisWeekOccurrence, -7);
  // Bare weekday: this week's occurrence if it's today or in the past, else last week's.
  return thisWeekOccurrence.getTime() <= now.getTime() ? thisWeekOccurrence : addDays(thisWeekOccurrence, -7);
}

// "from Monday to Friday" — resolved against the CURRENT calendar week (no year/month given in
// the phrase itself, so there's no other date to anchor it to).
function resolveWeekdayToWeekdayRange(q: string, now: Date): ResolvedPeriod | null {
  const m = q.match(/\bfrom\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\s+to\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  if (!m) return null;
  const monday = startOfWeek(now);
  const offsetFromMonday = (idx: number) => (idx === 0 ? 6 : idx - 1); // Sun=0..Sat=6 -> days after Monday
  const from = addDays(monday, offsetFromMonday(WEEKDAYS.indexOf(m[1])));
  const to = addDays(monday, offsetFromMonday(WEEKDAYS.indexOf(m[2])));
  return { preset: "custom", customFrom: localIso(from), customTo: localIso(to), label: `${m[1]} to ${m[2]}` };
}

// "between 2026-08-01 and 2026-08-10" / "from 2026-08-01 to 2026-08-10" (ISO), OR the same shape
// with two written dates ("from August 1 to August 15", "between August 1 and August 31") — both
// sides parsed through the same parseWrittenDate primitive above, so date-format handling never
// diverges between a single-date phrase and a range phrase.
function resolveExplicitDateRange(q: string, now: Date): ResolvedPeriod | null {
  let m = q.match(/\b(?:between|from)\s+(\d{4}-\d{2}-\d{2})\s+(?:and|to)\s+(\d{4}-\d{2}-\d{2})\b/);
  if (m) {
    // Both sides validated as real calendar dates (never a silent rollover) — ORDERING (end
    // before start) is deliberately NOT checked here: lib/aiDataQuality.ts's checkPeriodQuality
    // already flags a resolved from>=to range as a critical, clearly-worded issue the model is
    // instructed to surface rather than answer past — one place decides that, not two.
    if (!isValidBusinessDate(m[1]) || !isValidBusinessDate(m[2])) return null;
    return { preset: "custom", customFrom: m[1], customTo: m[2], label: `${m[1]} → ${m[2]}` };
  }

  m = q.match(/\b(?:between|from)\s+(.+?)\s+(?:and|to)\s+(.+?)(?:\?|$)/);
  if (m) {
    const a = parseWrittenDate(m[1], now);
    const b = parseWrittenDate(m[2], now);
    if (a && b) {
      const fromIso = localIso(new Date(Date.UTC(a.y, a.m0, a.d)));
      const toIso = localIso(new Date(Date.UTC(b.y, b.m0, b.d)));
      return { preset: "custom", customFrom: fromIso, customTo: toIso, label: `${fromIso} → ${toIso}` };
    }
  }

  // Bare "August 1 to August 15" — no leading "from"/"between" at all. Found in audit: without
  // this, the phrase fell through to the single-date parser, which matched only "August 1" and
  // silently discarded "to August 15" entirely — a real range silently truncated to one day, not
  // just a missed match. Gated on BOTH sides independently parsing as a full written date (never
  // just "contains the word 'to'"), so an unrelated sentence like "payment to congo trading" can't
  // misfire — neither side there parses as a date at all.
  m = q.match(/\b(.+?)\s+to\s+(.+?)(?:\?|$)/);
  if (m) {
    const a = parseWrittenDate(m[1], now);
    const b = parseWrittenDate(m[2], now);
    if (a && b) {
      const fromIso = localIso(new Date(Date.UTC(a.y, a.m0, a.d)));
      const toIso = localIso(new Date(Date.UTC(b.y, b.m0, b.d)));
      return { preset: "custom", customFrom: fromIso, customTo: toIso, label: `${fromIso} → ${toIso}` };
    }
  }
  return null;
}

// Returns null when the message contains no recognizable period phrase at all — callers treat
// that as "no period change requested," never as "assume today."
export function resolvePeriodPhrase(text: string, now: Date): ResolvedPeriod | null {
  const q = text.toLowerCase().trim();

  const explicit = resolveExplicitDateRange(q, now) ?? resolveWeekdayToWeekdayRange(q, now);
  if (explicit) return explicit;

  // "since X" — open-ended toward today, INCLUSIVE of X itself (the natural reading of "since").
  let openEnded = q.match(/\bsince\s+(.+?)(?:\?|$)/);
  if (openEnded) {
    const d = parseWrittenDate(openEnded[1], now);
    if (d) {
      const from = localIso(new Date(Date.UTC(d.y, d.m0, d.d)));
      return { preset: "custom", customFrom: from, customTo: localIso(now), label: `Since ${from}` };
    }
  }
  // "before X" — EXCLUSIVE of X, open-ended toward the past. Bounded by a generous 10-year anchor
  // so the underlying range is always well-formed; this is never a claim that data exists that far
  // back — real records naturally bound the actual result, nothing is fabricated by searching a
  // wider window than necessary.
  openEnded = q.match(/\bbefore\s+(.+?)(?:\?|$)/);
  if (openEnded) {
    const d = parseWrittenDate(openEnded[1], now);
    if (d) {
      const boundary = new Date(Date.UTC(d.y, d.m0, d.d));
      const to = localIso(addDays(boundary, -1));
      const from = localIso(new Date(Date.UTC(d.y - 10, d.m0, d.d)));
      return { preset: "custom", customFrom: from, customTo: to, label: `Before ${localIso(boundary)}` };
    }
  }
  // "after X" — EXCLUSIVE of X, open-ended toward today.
  openEnded = q.match(/\bafter\s+(.+?)(?:\?|$)/);
  if (openEnded) {
    const d = parseWrittenDate(openEnded[1], now);
    if (d) {
      const boundary = new Date(Date.UTC(d.y, d.m0, d.d));
      const from = localIso(addDays(boundary, 1));
      return { preset: "custom", customFrom: from, customTo: localIso(now), label: `After ${localIso(boundary)}` };
    }
  }

  // "last 7 days" / "past 30 days" / "previous 3 days" — a rolling window ending TODAY
  // (inclusive), distinct from "this week"/"last week"'s calendar-aligned boundaries.
  let m = q.match(/\b(?:last|past|previous)\s+(\d{1,3})\s+days?\b/);
  if (m) {
    const n = +m[1];
    return { preset: "custom", customFrom: localIso(addDays(now, -(n - 1))), customTo: localIso(now), label: `Last ${n} Days` };
  }
  // "previous 3 months" — N complete prior calendar months, excluding the current in-progress one.
  m = q.match(/\b(?:previous|last)\s+(\d{1,2})\s+months?\b/);
  if (m) {
    const n = +m[1];
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - n, 1));
    const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    return { preset: "custom", customFrom: localIso(from), customTo: localIso(addDays(to, -1)), label: `Previous ${n} Months` };
  }

  // Month + explicit year, no day ("August 2025", "January 2026") — must run before the bare
  // single-date check below, whose own day-component test would otherwise never fire for a
  // "Month Year" phrase (correctly — there's no day here), and before the bare-month-name branch
  // further down so a year isn't silently discarded.
  const hasDayComponent = new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH_RE}\\b|\\b${MONTH_RE}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/-]\\d{1,2}[/-]\\d{4}`).test(q);
  m = q.match(new RegExp(`\\b${MONTH_RE}\\s+(\\d{4})\\b`));
  if (m && !hasDayComponent) {
    const mi = monthIndex(m[1]);
    if (mi >= 0) return monthRange(+m[2], mi);
  }

  // Any explicit single date ("what happened on 1 September?", "show me September 1, 2026",
  // "2026-09-01", "01/09/2026") — checked before the bare-month-name branch so a full date is
  // never mistaken for just its month. Returns null OUTRIGHT (never falls through to the
  // bare-month-name branch below) when a day component was explicitly named but didn't resolve to
  // a real calendar date ("31 February") — found live: without this early return, "31 February"
  // silently fell through to the bare "February" match further down and returned the WHOLE
  // MONTH, a substitution the user never asked for and a real violation of "do not silently
  // convert an invalid date" (2026-09-16 "Universal Date & Period Understanding").
  if (hasDayComponent) {
    const single = parseWrittenDate(q, now);
    return single ? singleDay(single.y, single.m0, single.d) : null;
  }

  // Bare month name, no year, no day ("show me August", "what about July?") — the most recent
  // occurrence (this year, unless that month hasn't happened yet this year, in which case last
  // year) — never a future guess.
  m = q.match(new RegExp(`\\b${MONTH_RE}\\b`));
  if (m) {
    const mi = monthIndex(m[1]);
    if (mi >= 0) {
      const y = mi > now.getUTCMonth() ? now.getUTCFullYear() - 1 : now.getUTCFullYear();
      return monthRange(y, mi);
    }
  }

  // Bare 4-digit year ("2025", "in 2025", "for 2026") — a full calendar year, distinct from the
  // "this year"/"last year" relative presets below.
  m = q.match(/\b(20\d{2})\b/);
  if (m) {
    const y = +m[1];
    return { preset: "custom", customFrom: `${y}-01-01`, customTo: `${y}-12-31`, label: String(y) };
  }

  if (/\bday before yesterday\b/.test(q)) {
    const d = addDays(now, -2);
    return singleDay(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), "Day Before Yesterday");
  }
  if (/\byesterday\b/.test(q)) return { preset: "yesterday", label: "Yesterday" };
  if (/\btomorrow\b/.test(q)) {
    const d = localIso(addDays(now, 1));
    return { preset: "custom", customFrom: d, customTo: d, label: "Tomorrow" };
  }
  if (/\bnext\s*week\b/.test(q)) {
    const nextMonday = addDays(startOfWeek(now), 7);
    return { preset: "custom", customFrom: localIso(nextMonday), customTo: localIso(addDays(nextMonday, 6)), label: "Next Week" };
  }
  if (/\blast\s*week\b/.test(q)) {
    const thisMonday = startOfWeek(now);
    return { preset: "custom", customFrom: localIso(addDays(thisMonday, -7)), customTo: localIso(addDays(thisMonday, -1)), label: "Last Week" };
  }
  if (/\bthis\s*week\b/.test(q)) return { preset: "week", label: "This Week" };
  if (/\bnext\s*month\b/.test(q)) {
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 1));
    return { preset: "custom", customFrom: localIso(from), customTo: localIso(addDays(to, -1)), label: fmtMonthYear(now.getUTCFullYear(), now.getUTCMonth() + 1) };
  }
  if (/\blast\s*month\b|\bprevious\s*month\b/.test(q)) return { preset: "lastMonth", label: "Last Month" };
  // "month to date" is exactly "this month" (1st -> today) — same underlying preset, just a
  // different common phrasing; checked alongside "this month" so both resolve identically.
  if (/\bthis\s*month\b|\bmonth[\s-]to[\s-]date\b|\bmtd\b/.test(q)) return { preset: "month", label: "This Month" };
  if (/\blast\s*year\b/.test(q)) {
    const y = now.getUTCFullYear() - 1;
    return { preset: "custom", customFrom: `${y}-01-01`, customTo: `${y}-12-31`, label: String(y) };
  }
  // "year to date" is exactly "this year" (Jan 1 -> today) — same alias treatment as MTD above.
  if (/\bthis\s*year\b|\byear[\s-]to[\s-]date\b|\bytd\b/.test(q)) return { preset: "year", label: "This Year" };

  // "beginning of the month" / "earlier this month" — the first third of the current month
  // through today; "end of the month" — the last third through today (or the full remainder if
  // today hasn't reached it yet). Both are disclosed conventions, not exact idioms, since neither
  // phrase names a precise boundary on its own.
  if (/\b(beginning of (the |this )?month|early this month|earlier this month|start of (the |this )?month)\b/.test(q)) {
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), Math.min(10, now.getUTCDate())));
    return { preset: "custom", customFrom: localIso(from), customTo: localIso(to.getTime() >= from.getTime() ? to : from), label: "Beginning of This Month" };
  }
  if (/\b(end of (the |this )?month|late this month)\b/.test(q)) {
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), Math.max(21, now.getUTCDate() - 9)));
    return { preset: "custom", customFrom: localIso(from), customTo: localIso(now), label: "End of This Month" };
  }
  // "recently" — no precise meaning of its own; treated as a rolling last-7-days window, the same
  // convention "last 7 days" itself resolves to above.
  if (/\brecently\b/.test(q)) return { preset: "custom", customFrom: localIso(addDays(now, -6)), customTo: localIso(now), label: "Recently (Last 7 Days)" };

  // Single weekday name, with or without a "this"/"last" qualifier ("Monday", "last Monday",
  // "this Monday") — checked LAST among relative phrases since a bare weekday name is the
  // least-specific signal and must never shadow a more specific match above (e.g. "last month").
  m = q.match(/\b(this|last)?\s*(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  if (m) {
    const qualifier = m[1] === "this" ? "this" : m[1] === "last" ? "last" : null;
    const target = WEEKDAYS.indexOf(m[2]);
    const d = resolveWeekday(target, qualifier, now);
    return singleDay(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), `${m[2][0].toUpperCase()}${m[2].slice(1)}`);
  }

  // "today" checked last — it's a substring of nothing else above, but keeping it last mirrors
  // the natural specificity order (a more specific phrase always wins if somehow both matched).
  if (/\btoday\b/.test(q)) return { preset: "today", label: "Today" };

  return null;
}

// ---- Comparison detection ----
// "compare July and August" / "July vs August" / "compare this month with last month" — resolves
// BOTH sides through resolvePeriodPhrase itself (never a second date-parsing implementation), so
// any phrase this file can already resolve as a single period can also appear on either side of a
// comparison. Returns null when either side can't be resolved, or when there's no comparison
// phrasing at all — callers fall through to the normal single-period path in that case.
export type PeriodComparison = { a: ResolvedPeriod; b: ResolvedPeriod };

export function resolveComparisonPeriods(text: string, now: Date): PeriodComparison | null {
  const q = text.toLowerCase().trim();
  const m = q.match(/\bcompare\s+(.+?)\s+(?:with|and|to|vs\.?|versus)\s+(.+?)(?:\?|$)/)
    ?? q.match(/^(.+?)\s+vs\.?\s+(.+?)(?:\?|$)/)
    ?? q.match(/^(.+?)\s+versus\s+(.+?)(?:\?|$)/);
  if (!m) return null;
  const a = resolvePeriodPhrase(m[1], now);
  const b = resolvePeriodPhrase(m[2], now);
  if (!a || !b) return null;
  return { a, b };
}
