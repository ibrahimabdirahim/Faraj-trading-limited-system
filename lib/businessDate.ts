// THE canonical business-date utility (2026-09-16 "Permanent Date/Time Architecture — Zero
// Recurrence"). Every business-date parse, validation, construction, comparison, and display in
// this codebase must go through a function in this file — never a page/action's own inline
// `new Date(...)` arithmetic. See docs/DATE_TIME_ARCHITECTURE.md for the full policy this file
// implements; the two rules that matter most:
//
//   "Business dates are calendar dates, not timestamps. They must never be parsed, stored,
//    compared, or displayed using ambient timezone-dependent logic."
//
//   "System timestamps represent real instants and must be formatted using the explicit
//    configured company timezone." (lib/timezone.ts — a completely separate concern from this
//    file, and the two must never be mixed. A business date has no timeZone parameter anywhere
//    in this file, on purpose — there is no instant to convert.)
//
// A business date is always represented as either:
//   - a "YYYY-MM-DD" string (the wire/display format — what an HTML `<input type="date">`
//     produces, what every business-date table cell/prop in this app carries), or
//   - a Date object anchored at EXACT UTC midnight of that calendar day (what Prisma stores and
//     returns for a business-date column) — constructed ONLY via parseBusinessDate below, never
//     via `new Date(str + "T00:00:00")` (parses as ambient PROCESS-LOCAL time per the
//     ECMAScript spec — the exact bug this file exists to make structurally impossible to
//     reintroduce) or any other ambient-timezone-dependent construction.
// Never anything in between (a Date built any other way), and never a business date threaded
// through `lib/timezone.ts`'s company-timezone machinery — that's for actual instants only.

const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Parses a leading "YYYY-MM-DD" prefix out of a string purely by regex/string-splitting — no
// Date construction, no timezone involved at all. Matches a full ISO datetime's date portion too
// (e.g. "2026-09-07T00:00:00.000Z"), so a Date's own `.toISOString()` round-trips through this
// safely. Returns null for anything else, so callers can fall back to a different code path.
export function splitDateOnly(s: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
}

// THE one canonical way to turn a "YYYY-MM-DD" business-date string (an HTML `<input
// type="date">` value, a report filter bound, etc.) into a Prisma-storable Date. Anchors the
// instant at UTC midnight via Date.UTC(), which is fully deterministic regardless of
// process.env.TZ or the server's ambient OS/container timezone — unlike `new Date(str +
// "T00:00:00")`, which the ECMAScript spec parses as LOCAL time (no zone suffix = local, unlike
// a bare "YYYY-MM-DD" alone, which IS always UTC) — so the exact same string could silently
// resolve to a different stored instant depending on which timezone happened to be running the
// process at that moment. This was a real, confirmed production bug (2026-09-16 "Live Date/Time
// Verification And Fix" — see that ticket's own history in
// app/(app)/branches/accounts/payments/page.tsx's comment). Throws on anything that isn't a
// real, well-formed calendar date (including "2026-02-30" — JS's own Date constructor would
// otherwise silently roll that into March, corrupting the intended date instead of rejecting it).
export function parseBusinessDate(s: string): Date {
  const parts = splitDateOnly(s);
  if (!parts) throw new Error(`parseBusinessDate: "${s}" is not a YYYY-MM-DD date string.`);
  const { y, m, d } = parts;
  const date = new Date(Date.UTC(y, m - 1, d));
  // Date.UTC silently normalizes an out-of-range day/month (e.g. Date.UTC(2026,1,30) becomes
  // March 2 instead of throwing) — reading the constructed date's own UTC components back out
  // and comparing catches that instead of storing a quietly-corrupted date.
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    throw new Error(`parseBusinessDate: "${s}" is not a real calendar date.`);
  }
  return date;
}

// The inclusive end-of-day counterpart to parseBusinessDate — for a `lte`/`<=` upper bound on a
// business-date range filter (e.g. a report's "to" date). Same UTC-anchored determinism;
// 23:59:59.999 UTC on the given calendar day, never the server's ambient midnight-of-tomorrow.
export function endOfBusinessDate(s: string): Date {
  const d = parseBusinessDate(s);
  return new Date(d.getTime() + 24 * 60 * 60 * 1000 - 1);
}

// True/false wrapper around parseBusinessDate, for a caller that wants to validate a business-date
// string (e.g. a form field) without needing the constructed Date or wanting a thrown exception.
export function isValidBusinessDate(s: string): boolean {
  try {
    parseBusinessDate(s);
    return true;
  } catch {
    return false;
  }
}

// Compares two business dates — either "YYYY-MM-DD" strings or Dates built via parseBusinessDate
// — returning the same -1/0/1 convention as Array.prototype.sort's comparator. String inputs are
// compared lexicographically WITHOUT constructing a Date at all (a zero-padded "YYYY-MM-DD"
// string already sorts identically to its calendar-date order — this is simpler and even safer
// than a Date-based comparison, never mind faster); a Date input is reduced to its UTC-anchored
// "YYYY-MM-DD" string first (formatBusinessDateInput below) so mixed string/Date calls always
// compare correctly against each other.
export function compareBusinessDates(a: Date | string, b: Date | string): -1 | 0 | 1 {
  const as = typeof a === "string" ? a : formatBusinessDateInput(a);
  const bs = typeof b === "string" ? b : formatBusinessDateInput(b);
  if (as < bs) return -1;
  if (as > bs) return 1;
  return 0;
}

// UTC calendar-date components — a business date is always stored anchored at UTC midnight (see
// parseBusinessDate above), so extracting it via UTC getters (never
// getFullYear()/getMonth()/getDate(), which read the AMBIENT process-local calendar day) is what
// makes the write -> store -> read round-trip deterministic in EVERY environment — local
// machine, Render, a redeploy, a different container base image, anything — none of which need
// to agree on an ambient timezone any more.
export function formatBusinessDateInput(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// Human-readable display form ("07 Sep 2026") — accepts either a "YYYY-MM-DD" string (the fast,
// zero-Date-construction path: this can NEVER be timezone-shifted by anything downstream) or a
// Date object (reduced to the same string shape via formatBusinessDateInput's own UTC-getter
// extraction above, then formatted identically), so a business date and its equivalent Date can
// never render differently from each other regardless of which process/timezone runs this code.
export function formatBusinessDate(d: Date | string): string {
  if (typeof d === "string") {
    const parts = splitDateOnly(d);
    if (parts) return `${String(parts.d).padStart(2, "0")} ${MONTH_ABBR[parts.m - 1]} ${parts.y}`;
  }
  const date = typeof d === "string" ? new Date(d) : d;
  return formatBusinessDate(formatBusinessDateInput(date));
}
