// Regression test for the 2026-09-18 "Final System-Wide Date Consistency Check" — proves that
// every canonical "current business date" consumer agrees with the Dashboard's own resolution,
// at every CAT midnight-boundary instant, under multiple ambient server timezones. This is a
// cross-function AGREEMENT test (not a correctness test of any one function alone — those already
// exist in tests/dateTime.test.ts's sections A-G) — the point is proving the whole system reads
// the same business day, not just that any single helper is internally correct.
//
// The Dashboard (app/(app)/dashboard/page.tsx) resolves "today" through two canonical paths that must
// always agree:
//   1. resolveDateRange("today", tz) (lib/metrics.ts) -> startOfToday(tz) -> businessTodayInZone(tz)
//      (lib/timezone.ts) — the UTC-midnight-anchored BUSINESS DATE used for every date-filtered
//      query (KPIs, Cash Flow, reports).
//   2. formatLocalDateLabel(tz)/formatLocalDate(new Date(), tz) (lib/timezone.ts) — the DISPLAY
//      label, converting the real current instant through `tz` via Intl.DateTimeFormat.
// Client-side forms use a third path, todayInZone(tz) (lib/format.ts) — also Intl.DateTimeFormat-
// based — for "today" as a date-input default. All three must resolve to the identical calendar
// day for the same real instant, regardless of what timezone the server process itself is running in.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { startOfToday } from "../lib/metrics";
import { todayInZone, fmtDateInput, parseBusinessDate } from "../lib/format";
import { formatLocalDate } from "../lib/timezone";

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

// "DD Mon YYYY" (formatLocalDate's own shape) -> "YYYY-MM-DD", so every canonical function's
// output can be compared on the same footing.
function toIso(ddMonYyyy: string): string {
  const [d, mon, y] = ddMonYyyy.split(" ");
  // en-GB's Intl "short" month abbreviates September as "Sept" (4 letters), unlike every other
  // month — matched here exactly as formatLocalDate/Intl.DateTimeFormat actually produces it.
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"];
  const m = MONTHS.indexOf(mon) + 1;
  return `${y}-${String(m).padStart(2, "0")}-${d.padStart(2, "0")}`;
}

const LUBUMBASHI = "Africa/Lubumbashi";
const AMBIENT_ZONES = ["UTC", "America/New_York", "Asia/Tokyo"];

// The exact 6 CAT wall-clock boundary instants this ticket's own methodology asks for, spanning
// the 2026-09-17 -> 2026-09-18 midnight boundary (CAT = UTC+2).
const BOUNDARY_CASES: { label: string; utcIso: string; expectedBusinessDate: string }[] = [
  { label: "2026-09-17 23:59 CAT", utcIso: "2026-09-17T21:59:00.000Z", expectedBusinessDate: "2026-09-17" },
  { label: "2026-09-18 00:00 CAT", utcIso: "2026-09-17T22:00:00.000Z", expectedBusinessDate: "2026-09-18" },
  { label: "2026-09-18 01:00 CAT", utcIso: "2026-09-17T23:00:00.000Z", expectedBusinessDate: "2026-09-18" },
  { label: "2026-09-18 01:59 CAT", utcIso: "2026-09-17T23:59:00.000Z", expectedBusinessDate: "2026-09-18" },
  { label: "2026-09-18 02:00 CAT", utcIso: "2026-09-18T00:00:00.000Z", expectedBusinessDate: "2026-09-18" },
  { label: "2026-09-18 02:01 CAT", utcIso: "2026-09-18T00:01:00.000Z", expectedBusinessDate: "2026-09-18" },
];

describe("Dashboard date consistency — every canonical 'today' consumer must agree, at every CAT boundary, under every ambient server timezone", () => {
  const originalTz = process.env.TZ;

  test("resolveDateRange's startOfToday(tz), the client-safe todayInZone(tz), and the display formatLocalDate(now, tz) all resolve the identical business day", () => {
    try {
      for (const zone of AMBIENT_ZONES) {
        process.env.TZ = zone;
        for (const { label, utcIso, expectedBusinessDate } of BOUNDARY_CASES) {
          const instant = new Date(utcIso);
          const serverBusinessDate = withFixedNow(instant, () => fmtDateInput(startOfToday(LUBUMBASHI)));
          const clientBusinessDate = withFixedNow(instant, () => todayInZone(LUBUMBASHI));
          const displayBusinessDate = withFixedNow(instant, () => toIso(formatLocalDate(new Date(), LUBUMBASHI)));

          assert.equal(serverBusinessDate, expectedBusinessDate, `ambient TZ=${zone}, ${label}: startOfToday(tz) should resolve to ${expectedBusinessDate}`);
          assert.equal(clientBusinessDate, expectedBusinessDate, `ambient TZ=${zone}, ${label}: todayInZone(tz) should resolve to ${expectedBusinessDate}`);
          assert.equal(displayBusinessDate, expectedBusinessDate, `ambient TZ=${zone}, ${label}: formatLocalDate(now, tz) should resolve to ${expectedBusinessDate}`);
          // The actual agreement check — not just "each is individually correct" but "all three
          // literally produce the same string for the same instant."
          assert.equal(serverBusinessDate, clientBusinessDate, `ambient TZ=${zone}, ${label}: server and client 'today' must be identical`);
          assert.equal(clientBusinessDate, displayBusinessDate, `ambient TZ=${zone}, ${label}: client and display 'today' must be identical`);
        }
      }
    } finally {
      process.env.TZ = originalTz;
    }
  });

  test("changing the machine/server ambient timezone alone never changes the resolved business date for the same real instant", () => {
    const instant = new Date("2026-09-18T00:00:00.000Z"); // 02:00 CAT — inside the classic risk window
    try {
      const results = AMBIENT_ZONES.map((zone) => {
        process.env.TZ = zone;
        return withFixedNow(instant, () => fmtDateInput(startOfToday(LUBUMBASHI)));
      });
      for (const r of results) assert.equal(r, "2026-09-18", "every ambient timezone must resolve the identical CAT business date");
      assert.equal(new Set(results).size, 1, "all ambient-timezone results must be byte-identical to each other");
    } finally {
      process.env.TZ = originalTz;
    }
  });
});

describe("Historical business date protection — 2026-09-15/16/17 must never shift", () => {
  test("saved business dates round-trip exactly, regardless of ambient server timezone", () => {
    const originalTz = process.env.TZ;
    try {
      for (const zone of [...AMBIENT_ZONES, LUBUMBASHI]) {
        process.env.TZ = zone;
        for (const saved of ["2026-09-15", "2026-09-16", "2026-09-17"]) {
          assert.equal(fmtDateInput(parseBusinessDate(saved)), saved, `ambient TZ=${zone}: saved business date ${saved} must round-trip unchanged`);
        }
      }
    } finally {
      process.env.TZ = originalTz;
    }
  });

  test("a business date already 'in the past' relative to the new current business date (2026-09-18) is still preserved exactly, never shifted forward", () => {
    const instant = new Date("2026-09-18T12:00:00.000Z"); // safely mid-day CAT on the new 'today'
    const currentBusinessDate = withFixedNow(instant, () => fmtDateInput(startOfToday(LUBUMBASHI)));
    assert.equal(currentBusinessDate, "2026-09-18");
    for (const saved of ["2026-09-15", "2026-09-16", "2026-09-17"]) {
      assert.equal(fmtDateInput(parseBusinessDate(saved)), saved, `${saved} must remain exactly ${saved}, never rewritten to match today's ${currentBusinessDate}`);
    }
  });
});
