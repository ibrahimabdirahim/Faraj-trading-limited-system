import "server-only";
// Faraj AI — centralized period resolver. Detects a time-period phrase in a chat message and
// turns it into the exact same {preset, customFrom, customTo} shape lib/metrics.ts's
// resolveDateRange() already knows how to turn into precise start/end dates — this file never
// computes a business date range itself beyond what the existing preset union already covers
// ("today"/"yesterday"/"week"/"month"/"lastMonth"/"year"), and only falls back to an explicit
// "custom" range (still resolved by the same startOfToday/dayStart/addDays/startOfWeek helpers
// resolveDateRange itself is built from) for periods that union doesn't name yet (last week,
// last year, tomorrow, an explicit date range, a weekday range).
import { startOfToday, addDays, startOfWeek, type DateRangePreset } from "./metrics";
import { fmtDateInput } from "./format";

export type ResolvedPeriod = { preset: DateRangePreset; customFrom?: string; customTo?: string; label: string };

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

// "from Monday to Friday" — resolved against the CURRENT calendar week (no year/month given in
// the phrase itself, so there's no other date to anchor it to).
function resolveWeekdayRange(q: string): ResolvedPeriod | null {
  const m = q.match(/\bfrom\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\s+to\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  if (!m) return null;
  const monday = startOfWeek(startOfToday());
  const offsetFromMonday = (idx: number) => (idx === 0 ? 6 : idx - 1); // Sun=0..Sat=6 -> days after Monday
  const from = addDays(monday, offsetFromMonday(WEEKDAYS.indexOf(m[1])));
  const to = addDays(monday, offsetFromMonday(WEEKDAYS.indexOf(m[2])));
  return { preset: "custom", customFrom: fmtDateInput(from), customTo: fmtDateInput(to), label: `${m[1]} to ${m[2]}` };
}

// "between 2026-08-01 and 2026-08-10" / "from 2026-08-01 to 2026-08-10" — an explicit, unambiguous
// ISO date range typed (or spoken and transcribed) directly.
function resolveExplicitDateRange(q: string): ResolvedPeriod | null {
  const m = q.match(/\b(?:between|from)\s+(\d{4}-\d{2}-\d{2})\s+(?:and|to)\s+(\d{4}-\d{2}-\d{2})\b/);
  if (!m) return null;
  return { preset: "custom", customFrom: m[1], customTo: m[2], label: `${m[1]} → ${m[2]}` };
}

// Returns null when the message contains no recognizable period phrase at all — callers treat
// that as "no period change requested," never as "assume today."
export function resolvePeriodPhrase(text: string): ResolvedPeriod | null {
  const q = text.toLowerCase().trim();

  const explicit = resolveExplicitDateRange(q) ?? resolveWeekdayRange(q);
  if (explicit) return explicit;

  if (/\byesterday\b/.test(q)) return { preset: "yesterday", label: "Yesterday" };
  if (/\btomorrow\b/.test(q)) {
    const d = fmtDateInput(addDays(startOfToday(), 1));
    return { preset: "custom", customFrom: d, customTo: d, label: "Tomorrow" };
  }
  if (/\blast\s*week\b/.test(q)) {
    const thisMonday = startOfWeek(startOfToday());
    return { preset: "custom", customFrom: fmtDateInput(addDays(thisMonday, -7)), customTo: fmtDateInput(addDays(thisMonday, -1)), label: "Last Week" };
  }
  if (/\bthis\s*week\b/.test(q)) return { preset: "week", label: "This Week" };
  if (/\blast\s*month\b|\bprevious\s*month\b/.test(q)) return { preset: "lastMonth", label: "Last Month" };
  if (/\bthis\s*month\b/.test(q)) return { preset: "month", label: "This Month" };
  if (/\blast\s*year\b/.test(q)) {
    const y = startOfToday().getFullYear() - 1;
    return { preset: "custom", customFrom: `${y}-01-01`, customTo: `${y}-12-31`, label: String(y) };
  }
  if (/\bthis\s*year\b/.test(q)) return { preset: "year", label: "This Year" };
  // "today" checked last — it's a substring of nothing else above, but keeping it last mirrors
  // the natural specificity order (a more specific phrase always wins if somehow both matched).
  if (/\btoday\b/.test(q)) return { preset: "today", label: "Today" };

  return null;
}
