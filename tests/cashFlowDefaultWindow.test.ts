// Regression test for the 2026-09-17 "Live Report Stops At September 15" investigation.
// Root cause: app/(app)/reports/page.tsx computed the Cash Flow panel's default date window from
// a raw `new Date()` instant — fmtDateInput (a UTC-getter formatter meant for an already
// business-date-anchored Date) applied to that live instant, plus the same instant used directly
// as a Prisma query boundary — silently resolving "today" against the server process's own
// ambient timezone instead of Africa/Lubumbashi. Fixed by anchoring on startOfToday(tz)
// (businessToday) instead. See that file's own comment for the full explanation.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { startOfToday, addDays } from "../lib/metrics";
import { fmtDateInput } from "../lib/format";

// Same fixed-Date monkeypatch technique tests/dateTime.test.ts's section E already established,
// reused here to reproduce the bug deterministically instead of waiting for a real clock.
function withFixedNow<T>(instant: Date, fn: () => T): T {
  const OriginalDate = global.Date;
  class FixedDate extends OriginalDate {
    constructor(...args: [] | [value: number | string]) {
      if (args.length === 0) super(instant.getTime());
      else super(args[0] as string);
    }
    static override now() { return instant.getTime(); }
  }
  global.Date = FixedDate as DateConstructor;
  try {
    return fn();
  } finally {
    global.Date = OriginalDate;
  }
}

describe("Cash Flow default window — must anchor on startOfToday(tz), never a raw new Date() instant", () => {
  const LUBUMBASHI = "Africa/Lubumbashi";

  test("REGRESSION: the old `fmtDateInput(new Date())` pattern silently drifted under a non-CAT server ambient timezone at a real production instant", () => {
    // 2026-09-17 19:35 CAT (the exact time of day the live bug report described activity at) —
    // in UTC this is still 2026-09-17 (CAT is ahead of UTC), so this specific instant does NOT
    // itself demonstrate more than the already-known 1-day midnight-boundary risk — proving the
    // fix is correct at an ordinary time of day, not just at the boundary.
    const instant = new Date("2026-09-17T17:35:00.000Z"); // 19:35 CAT
    const oldPattern = withFixedNow(instant, () => fmtDateInput(new Date()));
    const fixed = withFixedNow(instant, () => fmtDateInput(startOfToday(LUBUMBASHI)));
    assert.equal(fixed, "2026-09-17", "startOfToday(tz) must resolve to the real CAT business date");
    assert.equal(oldPattern, fixed, "at this ordinary time of day the two happen to agree — the bug is a boundary-window risk, not a permanent divergence (see the boundary test below for where they actually diverge)");
  });

  test("REGRESSION: the two patterns diverge exactly at the CAT midnight boundary — the old pattern silently defaults Cash Flow's end date to yesterday for ~2 hours a day", () => {
    const instant = new Date("2026-09-16T22:30:00.000Z"); // 2026-09-17 00:30 CAT
    const oldPattern = withFixedNow(instant, () => fmtDateInput(new Date()));
    const fixed = withFixedNow(instant, () => fmtDateInput(startOfToday(LUBUMBASHI)));
    assert.equal(oldPattern, "2026-09-16", "the old pattern reads UTC's own calendar day, still 2026-09-16 at this instant");
    assert.equal(fixed, "2026-09-17", "startOfToday(tz) correctly reads 2026-09-17, already rolled over in CAT");
    assert.notEqual(oldPattern, fixed, "the whole point of the fix: these must diverge at exactly this boundary");
  });

  // 2026-09-25: the Cash Flow worksheet now opens on THE canonical cash window (see
  // tests/cashReportWindowParity.test.ts); this pins the shared exclusive-upper-bound rule
  // (startOfToday(tz) + 1 day) that window, and any [today-N, today+1) window, is built on.
  test("a business-date window built on startOfToday(tz) ([today-13, today+1)) includes today's own transactions, exclusive upper bound", () => {
    const instant = new Date("2026-09-17T17:35:00.000Z");
    const { from, to } = withFixedNow(instant, () => {
      const businessToday = startOfToday(LUBUMBASHI);
      return { from: addDays(businessToday, -13), to: addDays(businessToday, 1) };
    });
    assert.equal(fmtDateInput(from), "2026-09-04");
    // `to` is exclusive — a transaction dated exactly 2026-09-17 (stored as UTC midnight, the
    // business-date convention) must be < `to` to be included.
    const sept17 = new Date("2026-09-17T00:00:00.000Z");
    assert.ok(sept17 < to, "a transaction dated 2026-09-17 must fall inside the [from, to) window");
    const sept18 = new Date("2026-09-18T00:00:00.000Z");
    assert.ok(!(sept18 < to), "2026-09-18 must NOT be included — the window ends at today, not tomorrow");
  });
});
