// Permanent date/time regression tests (2026-09-16 "Permanent Date/Time Protection").
// See docs/DATE_TIME_ARCHITECTURE.md for the policy these tests exist to enforce:
// BUSINESS DATE (calendar day, never timezone-converted) vs EVENT TIMESTAMP (a real instant,
// always converted through the configured business timezone). Every test here is a pure unit
// test of lib/format.ts / lib/timezone.ts — no database, no server-only import, so this file
// runs anywhere `tsx --test` runs (locally, in CI, regardless of the machine's own timezone).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { fmtDate, fmtDateInput } from "../lib/format";
import { formatLocalDate, formatLocalTime, formatLocalDateTime } from "../lib/timezone";

const LUBUMBASHI = "Africa/Lubumbashi"; // CAT, UTC+2 — this app's default business timezone.

describe("A. Business Date Preservation — a calendar day must never shift with timezone", () => {
  test("a bare YYYY-MM-DD string formats to the exact same calendar day", () => {
    assert.equal(fmtDate("2026-09-13"), "13 Sep 2026");
  });

  test("never drifts to the day before or after regardless of which TZ the process runs in", () => {
    // The whole point of fmtDate's string path: it never constructs a Date or looks at any
    // timezone at all for a "YYYY-MM-DD" input, so this is invariant no matter what.
    const expected: Record<string, string> = {
      "2026-09-11": "11 Sep 2026", "2026-09-12": "12 Sep 2026", "2026-09-13": "13 Sep 2026",
      "2026-09-14": "14 Sep 2026", "2026-09-15": "15 Sep 2026",
    };
    for (const [day, want] of Object.entries(expected)) assert.equal(fmtDate(day), want);
  });

  test("a year boundary (31 Dec / 1 Jan) is preserved, not shifted across the year", () => {
    assert.equal(fmtDate("2025-12-31"), "31 Dec 2025");
    assert.equal(fmtDate("2026-01-01"), "01 Jan 2026");
  });

  test("fmtDateInput -> fmtDate round-trips a Date built the safe way (local midnight, same process)", () => {
    const businessDate = new Date("2026-09-13T00:00:00");
    const iso = fmtDateInput(businessDate);
    assert.equal(iso, "2026-09-13");
    assert.equal(fmtDate(iso), "13 Sep 2026");
  });
});

describe("B. Event Timestamp Conversion — a real UTC instant must display in the business timezone", () => {
  // 2026-09-15T13:44:00Z is exactly 15:44 in Africa/Lubumbashi (CAT = UTC+2, no DST) — the
  // audit's own worked example ("15 Sept 2026, 3:44 PM CAT").
  const approvalInstant = new Date("2026-09-15T13:44:00.000Z");

  test("formatLocalDate shows the CAT calendar day, not the UTC one", () => {
    assert.equal(formatLocalDate(approvalInstant, LUBUMBASHI), "15 Sept 2026");
  });

  test("formatLocalTime shows the CAT wall-clock time (13:44 UTC -> 3:44 PM CAT)", () => {
    assert.equal(formatLocalTime(approvalInstant, LUBUMBASHI), "3:44 PM");
    assert.equal(formatLocalTime(approvalInstant, LUBUMBASHI, { withZone: true }), "3:44 PM CAT");
  });

  test("a UTC-near-midnight instant can land on a DIFFERENT calendar day in CAT — this is correct, not a bug", () => {
    // 2026-09-15T22:30:00Z is 00:30 on 2026-09-16 in Lubumbashi (UTC+2) — a real day-boundary
    // case a naive server-local (UTC) formatter would get wrong by showing the 15th.
    const lateInstant = new Date("2026-09-15T22:30:00.000Z");
    assert.equal(formatLocalDate(lateInstant, LUBUMBASHI), "16 Sept 2026");
    assert.equal(formatLocalTime(lateInstant, LUBUMBASHI), "12:30 AM");
  });
});

describe("C. Business Date and Event Timestamp for the SAME record must be allowed to differ", () => {
  test("a dispatch dated 13 Sep, approved 15 Sep — both values are independently correct", () => {
    const dispatchBusinessDate = "2026-09-13"; // what the user selected on the form
    const approvalTimestamp = new Date("2026-09-15T13:44:00.000Z"); // real approve() instant

    const shownDispatchDate = fmtDate(dispatchBusinessDate);
    const shownApproval = `${formatLocalDate(approvalTimestamp, LUBUMBASHI)}, ${formatLocalTime(approvalTimestamp, LUBUMBASHI, { withZone: true })}`;

    assert.equal(shownDispatchDate, "13 Sep 2026");
    assert.equal(shownApproval, "15 Sept 2026, 3:44 PM CAT");
    // The whole point: these must NOT be forced to match. A test that asserted equality here
    // would itself be reintroducing the bug this file exists to prevent.
    assert.notEqual(shownDispatchDate, formatLocalDate(approvalTimestamp, LUBUMBASHI));
  });
});

describe("D. Browser vs Server — the SAME instant must display identically regardless of the executing process's own timezone", () => {
  const instant = new Date("2026-09-15T13:44:00.000Z");
  const originalTz = process.env.TZ;

  test("formatLocalDate/formatLocalTime never change output when process.env.TZ changes", () => {
    const results: string[] = [];
    for (const fakeProcessTz of ["UTC", "America/New_York", "Asia/Tokyo", "Africa/Lubumbashi"]) {
      process.env.TZ = fakeProcessTz;
      results.push(`${formatLocalDate(instant, LUBUMBASHI)} ${formatLocalTime(instant, LUBUMBASHI, { withZone: true })}`);
    }
    process.env.TZ = originalTz;
    // Every run must be byte-identical — the function's OWN explicit `timeZone: tz` argument is
    // what controls the result, never the ambient process timezone (this is exactly what a bare
    // `toLocaleTimeString()`/`toLocaleDateString()` with no explicit timeZone would fail at).
    for (const r of results) assert.equal(r, results[0]);
    assert.equal(results[0], "15 Sept 2026 3:44 PM CAT");
  });

  test("formatLocalDateTime is also process-timezone-independent", () => {
    const results: string[] = [];
    for (const fakeProcessTz of ["UTC", "Pacific/Auckland"]) {
      process.env.TZ = fakeProcessTz;
      results.push(formatLocalDateTime(instant, LUBUMBASHI, { withZone: true }));
    }
    process.env.TZ = originalTz;
    assert.equal(results[0], results[1]);
  });
});
