// Permanent date/time regression tests (2026-09-16 "Permanent Date/Time Protection").
// See docs/DATE_TIME_ARCHITECTURE.md for the policy these tests exist to enforce:
// BUSINESS DATE (calendar day, never timezone-converted) vs EVENT TIMESTAMP (a real instant,
// always converted through the configured business timezone). Sections A-E are pure unit tests
// of lib/format.ts / lib/timezone.ts — no database, no server-only import, so those run anywhere
// `tsx --test` runs (locally, in CI, regardless of the machine's own timezone). Section F
// (2026-09-17 "Verify Saved Database Dates") additionally exercises the real persistence path
// against the project's own designated test database — see that section's own comment for why it
// skips itself cleanly (never fails) wherever that database isn't reachable, e.g. this repo's own
// CI job, which never provisions a real Postgres (see .github/workflows/ci.yml's own comment on
// its placeholder DATABASE_URL).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { fmtDate, fmtDateInput, parseBusinessDate, endOfBusinessDate, todayInZone } from "../lib/format";
import { isValidBusinessDate, compareBusinessDates } from "../lib/businessDate";
import { formatLocalDate, formatLocalTime, formatLocalDateTime, parseZonedDateTime } from "../lib/timezone";
import { prisma } from "../lib/db";
import { startOfToday, resolveDateRange } from "../lib/metrics";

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

  test("fmtDateInput -> fmtDate round-trips a Date built via parseBusinessDate (UTC-anchored)", () => {
    const businessDate = parseBusinessDate("2026-09-13");
    const iso = fmtDateInput(businessDate);
    assert.equal(iso, "2026-09-13");
    assert.equal(fmtDate(iso), "13 Sep 2026");
  });
});

describe("A2. parseBusinessDate / fmtDateInput — deterministic regardless of ambient process timezone (2026-09-16 'Live Date/Time Verification And Fix')", () => {
  const originalTz = process.env.TZ;
  const ZONES = ["UTC", "Africa/Nairobi", "Africa/Lubumbashi", "America/New_York", "Asia/Dubai"];
  // 2026 is NOT itself a leap year (not divisible by 4) — 2026-02-29 is correctly invalid (see
  // its own dedicated rejection test below); 2028-02-29 is the nearest real leap day, covered here.
  const CASES = ["2026-01-01", "2026-02-28", "2028-02-29", "2026-03-01", "2026-09-12", "2026-12-31"];

  test("the exact same YYYY-MM-DD string always round-trips to itself, in every ambient timezone", () => {
    for (const dateStr of CASES) {
      const results: string[] = [];
      for (const tz of ZONES) {
        process.env.TZ = tz;
        results.push(fmtDateInput(parseBusinessDate(dateStr)));
      }
      process.env.TZ = originalTz;
      for (const r of results) assert.equal(r, dateStr, `parseBusinessDate("${dateStr}") round-tripped to "${r}" under some ambient TZ`);
    }
  });

  test("parseBusinessDate anchors at exact UTC midnight — never depends on process.env.TZ", () => {
    for (const tz of ZONES) {
      process.env.TZ = tz;
      assert.equal(parseBusinessDate("2026-09-12").toISOString(), "2026-09-12T00:00:00.000Z");
    }
    process.env.TZ = originalTz;
  });

  test("2028-02-29 (a real leap year) is accepted and preserved", () => {
    assert.equal(fmtDateInput(parseBusinessDate("2028-02-29")), "2028-02-29");
    assert.equal(fmtDate("2028-02-29"), "29 Feb 2028");
  });

  test("2026-02-29 (2026 is NOT a leap year) is rejected rather than silently rolling to March 1", () => {
    assert.throws(() => parseBusinessDate("2026-02-29"));
  });

  test("an out-of-range day (2026-02-30) is rejected rather than silently rolling into March", () => {
    assert.throws(() => parseBusinessDate("2026-02-30"));
  });

  test("a malformed string is rejected", () => {
    assert.throws(() => parseBusinessDate("not-a-date"));
    assert.throws(() => parseBusinessDate("2026-9-12")); // must be zero-padded
  });

  test("endOfBusinessDate is the last millisecond of the same calendar day, in every ambient timezone", () => {
    for (const tz of ZONES) {
      process.env.TZ = tz;
      assert.equal(endOfBusinessDate("2026-09-12").toISOString(), "2026-09-12T23:59:59.999Z");
    }
    process.env.TZ = originalTz;
  });

  test("a record 'written' under one ambient timezone and 'read' under a different one still shows the same calendar day", () => {
    // Simulates the exact production scenario this fix targets: a record created while the
    // server process happened to be running under one timezone, later displayed by a process
    // running under a different one (a redeploy, a different container, a local machine).
    process.env.TZ = "America/New_York"; // UTC-4/-5 — the classic "day shifts backward" zone
    const stored = parseBusinessDate("2026-09-12");
    process.env.TZ = "Africa/Nairobi"; // UTC+3 — a completely different ambient, reading it back
    const displayed = fmtDateInput(stored);
    process.env.TZ = originalTz;
    assert.equal(displayed, "2026-09-12");
  });

  test("isValidBusinessDate accepts real calendar dates and rejects malformed/invalid ones", () => {
    for (const good of CASES) assert.equal(isValidBusinessDate(good), true, good);
    for (const bad of ["2026-02-30", "2026-02-29", "2026-13-01", "not-a-date", "2026-9-1", ""]) {
      assert.equal(isValidBusinessDate(bad), false, bad);
    }
  });

  test("compareBusinessDates orders string and Date inputs identically, and mixes freely", () => {
    assert.equal(compareBusinessDates("2026-09-12", "2026-09-13"), -1);
    assert.equal(compareBusinessDates("2026-09-13", "2026-09-12"), 1);
    assert.equal(compareBusinessDates("2026-09-12", "2026-09-12"), 0);
    assert.equal(compareBusinessDates(parseBusinessDate("2026-09-12"), "2026-09-13"), -1);
    assert.equal(compareBusinessDates("2026-09-13", parseBusinessDate("2026-09-12")), 1);
    assert.equal(compareBusinessDates(parseBusinessDate("2026-01-01"), parseBusinessDate("2026-01-01")), 0);
  });
});

describe("A3. parseZonedDateTime — a DATE+TIME field (e.g. Task.reminderDate), resolved in the COMPANY timezone, never ambient process timezone", () => {
  const originalTz = process.env.TZ;

  test("the same date+time input produces the same real instant regardless of ambient process timezone", () => {
    const results: string[] = [];
    for (const ambientTz of ["UTC", "Africa/Nairobi", "America/New_York", "Asia/Dubai"]) {
      process.env.TZ = ambientTz;
      results.push(parseZonedDateTime("2026-09-12", "09:00", LUBUMBASHI).toISOString());
    }
    process.env.TZ = originalTz;
    for (const r of results) assert.equal(r, results[0]);
    // 09:00 CAT (UTC+2, no DST) is 07:00 UTC.
    assert.equal(results[0], "2026-09-12T07:00:00.000Z");
  });

  test("rejects a malformed date or time string", () => {
    assert.throws(() => parseZonedDateTime("not-a-date", "09:00", LUBUMBASHI));
    assert.throws(() => parseZonedDateTime("2026-09-12", "9:00", LUBUMBASHI)); // must be zero-padded HH:MM
    assert.throws(() => parseZonedDateTime("2026-09-12", "25:00", LUBUMBASHI)); // not a real hour
  });

  test("rejects an invalid calendar date the same way parseBusinessDate does", () => {
    assert.throws(() => parseZonedDateTime("2026-02-30", "09:00", LUBUMBASHI));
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

// Monkey-patches global.Date so any internal, argument-less `new Date()` (i.e. "right now")
// returns a fixed instant, the same technique this ticket's own investigation used to reproduce
// the midnight-boundary bug deterministically without waiting for the real 00:00-01:59 CAT
// window. Restores the real Date afterward even if `fn` throws.
function withFixedNow<T>(instant: Date, fn: () => T): T {
  const OriginalDate = global.Date;
  // Only the no-arg form ("right now") needs faking — todayInZone's own internal `new Date()`
  // call is the only constructor form this helper is ever used against.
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

describe("E. todayInZone — client-safe 'today' for a date-input default (2026-09-16 'Trace One Wrong Date Against Audit Log')", () => {
  // The actual, previously-shipped bug: ~23 client "Create X" forms each computed their own
  // date-input default as `fmtDateInput(new Date())` — fmtDateInput/formatBusinessDateInput reads
  // UTC getters, which is correct for an already business-date-anchored Date, but wrong for
  // `new Date()` (the current real-world instant). During the real, recurring ~2-hour daily
  // window from 00:00 to 01:59 CAT (Africa/Lubumbashi is UTC+2 — during that window UTC's own
  // calendar date has not yet rolled to the new day), that pattern silently defaulted every one
  // of those forms to YESTERDAY. todayInZone(tz) replaces it, using Intl.DateTimeFormat resolved
  // explicitly in the company's configured timezone.
  const LUBUMBASHI_TZ = "Africa/Lubumbashi";
  const originalTz = process.env.TZ;

  // The exact 5 CAT wall-clock instants specified by this ticket's own midnight-boundary
  // reproduction methodology, expressed as their UTC equivalents (CAT = UTC+2).
  const BOUNDARY_CASES: { label: string; utcIso: string; expectedCatDay: string }[] = [
    { label: "2026-09-15 23:59 CAT", utcIso: "2026-09-15T21:59:00.000Z", expectedCatDay: "2026-09-15" },
    { label: "2026-09-16 00:00 CAT", utcIso: "2026-09-15T22:00:00.000Z", expectedCatDay: "2026-09-16" },
    { label: "2026-09-16 00:30 CAT", utcIso: "2026-09-15T22:30:00.000Z", expectedCatDay: "2026-09-16" },
    { label: "2026-09-16 23:59 CAT", utcIso: "2026-09-16T21:59:00.000Z", expectedCatDay: "2026-09-16" },
    { label: "2026-09-17 00:00 CAT", utcIso: "2026-09-16T22:00:00.000Z", expectedCatDay: "2026-09-17" },
  ];

  test("resolves the correct CAT calendar day at every midnight-boundary instant", () => {
    for (const { label, utcIso, expectedCatDay } of BOUNDARY_CASES) {
      const result = withFixedNow(new Date(utcIso), () => todayInZone(LUBUMBASHI_TZ));
      assert.equal(result, expectedCatDay, `todayInZone at ${label} (${utcIso}) should resolve to ${expectedCatDay}`);
    }
  });

  test("REGRESSION: the old fmtDateInput(new Date()) pattern gave the wrong day exactly where todayInZone gives the right one", () => {
    // This is the actual bug, proven directly: at 00:00 CAT on 2026-09-16, the OLD pattern
    // (fmtDateInput applied to "now") reads UTC's own calendar day — which is still 2026-09-15 at
    // that instant — while todayInZone correctly reads 2026-09-16 in the company's own timezone.
    // A test that asserted these two agreed here would itself be reintroducing the bug.
    const instant = new Date("2026-09-15T22:00:00.000Z"); // 2026-09-16 00:00 CAT
    const oldBuggyResult = fmtDateInput(instant);
    const newCorrectResult = withFixedNow(instant, () => todayInZone(LUBUMBASHI_TZ));
    assert.equal(oldBuggyResult, "2026-09-15", "the old buggy pattern read UTC's calendar day, still 2026-09-15 at this instant");
    assert.equal(newCorrectResult, "2026-09-16", "todayInZone correctly reads the CAT calendar day, already 2026-09-16 at this instant");
    assert.notEqual(oldBuggyResult, newCorrectResult, "the whole point of the fix: these must diverge at exactly this boundary");
  });

  test("a business date string (2026-09-16) stays 2026-09-16 regardless of the AMBIENT process timezone", () => {
    // todayInZone itself only ever reports 'now', so this exercises the business-date invariant
    // (§9 of the ticket) via the sibling function it must never be confused with: fmtDate/
    // parseBusinessDate must keep a stored business date fixed no matter what TZ the process runs
    // under, exactly the guarantee todayInZone provides for 'today' via its own explicit timeZone
    // argument instead.
    const ZONES = ["UTC", "Africa/Nairobi", "Africa/Lubumbashi", "America/New_York", "Asia/Dubai"];
    for (const tz of ZONES) {
      process.env.TZ = tz;
      assert.equal(fmtDateInput(parseBusinessDate("2026-09-16")), "2026-09-16", `business date shifted under ambient TZ=${tz}`);
      assert.equal(fmtDate("2026-09-16"), "16 Sep 2026", `business date display shifted under ambient TZ=${tz}`);
    }
    process.env.TZ = originalTz;
  });

  test("todayInZone itself is invariant to the AMBIENT process timezone — only the explicit tz argument controls the result", () => {
    const instant = new Date("2026-09-16T12:00:00.000Z"); // safely mid-day CAT, no boundary ambiguity
    try {
      const results: string[] = [];
      for (const fakeProcessTz of ["UTC", "America/New_York", "Asia/Tokyo", "Africa/Lubumbashi"]) {
        process.env.TZ = fakeProcessTz;
        results.push(withFixedNow(instant, () => todayInZone(LUBUMBASHI_TZ)));
      }
      for (const r of results) assert.equal(r, "2026-09-16", "todayInZone must resolve the same CAT day regardless of the process's own ambient TZ");
    } finally {
      process.env.TZ = originalTz;
    }
  });
});

// One real query against whatever DATABASE_URL resolves to, done once at module load — the
// business-date PERSISTENCE tests below (section F) need a real database; wherever the project's
// own designated test database isn't reachable (this repo's own CI job never provisions a real
// Postgres — see .github/workflows/ci.yml's own comment on its placeholder DATABASE_URL), those
// tests skip themselves cleanly via t.skip() instead of failing. Sections A-E above already give
// full, database-free coverage of parseBusinessDate/formatBusinessDateInput/todayInZone's own
// determinism — this section additionally proves the REAL Prisma write -> Postgres -> Prisma read
// round-trip behaves identically, which no pure unit test of the conversion functions alone can
// prove by itself.
let dbAvailable = false;
let dbSkipReason = "database not reachable";
// `tsx --test` transforms this file as CJS (no package.json "type": "module"), which doesn't
// support top-level await — the check runs in a `before()` hook instead, one time, before
// section F's tests register their actual bodies.
before(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch (err) {
    dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`;
    return;
  }
  // Extra, deliberately redundant safety guard (2026-09-17 "Verify Saved Database Dates") —
  // refuses to run any write/delete query unless DATABASE_URL unmistakably looks like a
  // local/test database, regardless of whether a connection would otherwise succeed.
  // Belt-and-braces against this file ever running its writes against a real deployment by
  // accident; see this repo's own "Never use production" instruction for this ticket.
  const databaseUrl = process.env.DATABASE_URL ?? "";
  const looksLikeTestDb = /localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl);
  if (!looksLikeTestDb) {
    dbAvailable = false;
    dbSkipReason = `refusing to run write tests — DATABASE_URL doesn't look like a local test database (${databaseUrl.replace(/:[^:@]*@/, ":***@")})`;
  }
});
after(async () => {
  await prisma.$disconnect();
});

describe("F. Business-date persistence — the full form -> server -> database -> read round-trip (2026-09-17 'Verify Saved Database Dates')", () => {
  // This is the actual question this ticket's own investigation set out to answer: fixing
  // todayInZone (section E above) made the client's DEFAULT VALUE correct, but does the exact
  // same string, once submitted, still land in the database as the right calendar day? The
  // canonical write-side conversion every server action already uses (parseBusinessDate,
  // lib/businessDate.ts — see e.g. createGoal/createCompanyExpense/createSupplierPurchase in
  // app/actions.ts) never calls `new Date()` (no-arg) or reads any wall-clock "now" at all — it
  // only ever inspects the literal "YYYY-MM-DD" string it's given via Date.UTC(), so once the
  // CORRECT string reaches the server (guaranteed by todayInZone, section E), persistence is
  // correct by construction, at any time of day, under any server ambient timezone. This section
  // proves that end-to-end, against a real database, rather than asserting it from reading the
  // source alone.
  const LUBUMBASHI_TZ = "Africa/Lubumbashi";
  const originalTz = process.env.TZ;

  // The exact 5 CAT wall-clock instants this ticket's own midnight reproduction methodology asks
  // for, expressed as their UTC equivalents (CAT = UTC+2) — the same boundary section E already
  // covers for the CLIENT default; here each one additionally goes all the way to a real database
  // write and a fresh read back.
  const BOUNDARY_CASES: { label: string; utcIso: string }[] = [
    { label: "2026-09-16 00:00 CAT", utcIso: "2026-09-15T22:00:00.000Z" },
    { label: "2026-09-16 00:30 CAT", utcIso: "2026-09-15T22:30:00.000Z" },
    { label: "2026-09-16 01:00 CAT", utcIso: "2026-09-15T23:00:00.000Z" },
    { label: "2026-09-16 01:59 CAT", utcIso: "2026-09-15T23:59:00.000Z" },
    { label: "2026-09-16 02:00 CAT", utcIso: "2026-09-16T00:00:00.000Z" },
  ];
  const SERVER_ZONES = ["UTC", "Africa/Nairobi", "Africa/Lubumbashi", "America/New_York", "Asia/Tokyo"];
  const EXPECTED_BUSINESS_DATE = "2026-09-16";

  test("a business date submitted at every CAT midnight-boundary instant persists as the correct calendar day, under every ambient server timezone", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const createdIds: string[] = [];
    try {
      for (const { label, utcIso } of BOUNDARY_CASES) {
        // Step 1 — FORM: the client's own default-date computation, at this exact real-world
        // instant (the bug fixed in commit 6e52a9a).
        const submittedDateString = withFixedNow(new Date(utcIso), () => todayInZone(LUBUMBASHI_TZ));
        assert.equal(submittedDateString, EXPECTED_BUSINESS_DATE, `client default at ${label} should be ${EXPECTED_BUSINESS_DATE}`);

        for (const serverTz of SERVER_ZONES) {
          process.env.TZ = serverTz;
          // Step 2 — PAYLOAD/SERVER: the exact string a form submission carries, parsed exactly
          // the way every real server action already does before a Prisma write.
          const storedDate = parseBusinessDate(submittedDateString);
          // Step 3 — DATABASE WRITE: a real row in the project's own designated test database
          // (never production — see the module-level guard above), using Goal, the schema's
          // leanest business-date-bearing model with no required foreign keys, so this test needs
          // no other fixture data to exist first.
          const row = await prisma.goal.create({
            data: {
              name: `[persistence-test] ${label} / server TZ=${serverTz}`, category: "custom", scope: "company",
              startDate: storedDate, targetDate: storedDate, targetValue: 1,
            },
          });
          createdIds.push(row.id);
          // Step 4 — DATABASE READ: a FRESH read, not the in-memory create() response, so this
          // genuinely exercises what Postgres itself stored and returned.
          const reread = await prisma.goal.findUniqueOrThrow({ where: { id: row.id } });
          // Step 5 — REPORT/UI: the exact same formatter every business-date table cell in this
          // app uses to turn a stored Date back into a "YYYY-MM-DD" string.
          const displayed = fmtDateInput(reread.startDate);
          assert.equal(displayed, EXPECTED_BUSINESS_DATE, `${label}, server ambient TZ=${serverTz}: expected ${EXPECTED_BUSINESS_DATE}, got ${displayed} (stored value: ${reread.startDate.toISOString()})`);
        }
      }
    } finally {
      process.env.TZ = originalTz;
      if (createdIds.length > 0) await prisma.goal.deleteMany({ where: { id: { in: createdIds } } });
    }
  });

  test("the stored Date is anchored at exact UTC midnight of the business date, regardless of ambient server timezone at write time", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const createdIds: string[] = [];
    try {
      for (const serverTz of SERVER_ZONES) {
        process.env.TZ = serverTz;
        const row = await prisma.goal.create({
          data: {
            name: `[persistence-test] UTC-anchor check / server TZ=${serverTz}`, category: "custom", scope: "company",
            startDate: parseBusinessDate(EXPECTED_BUSINESS_DATE), targetDate: parseBusinessDate(EXPECTED_BUSINESS_DATE), targetValue: 1,
          },
        });
        createdIds.push(row.id);
        const reread = await prisma.goal.findUniqueOrThrow({ where: { id: row.id } });
        // Every stored business date, whatever server timezone wrote it, must be the SAME exact
        // instant (UTC midnight of the calendar day) — never a value that merely displays
        // correctly by coincidence while actually being off by hours underneath.
        assert.equal(reread.startDate.toISOString(), "2026-09-16T00:00:00.000Z", `server TZ=${serverTz} stored a different instant than UTC midnight`);
      }
    } finally {
      process.env.TZ = originalTz;
      if (createdIds.length > 0) await prisma.goal.deleteMany({ where: { id: { in: createdIds } } });
    }
  });
});

// Deterministic reproduction required by the 2026-09-17 "LIVE SERVER IS STILL SHOWING INCORRECT
// DATES" investigation: startOfToday/resolveDateRange (lib/metrics.ts) are the SERVER-side
// counterpart to section E's client-side todayInZone — every Dashboard/Report/Task/Goal "today",
// "yesterday", "this week", etc. default ultimately resolves through these two functions (see
// their own header comments). This section proves they resolve the CURRENT business date
// (2026-09-17, per this ticket) correctly at every CAT midnight-boundary instant and under every
// ambient server process timezone, exactly like section E already proves for todayInZone.
describe("G. startOfToday / resolveDateRange — server-side 'today', at the exact business date this ticket investigates (2026-09-17 'LIVE Server Is Still Showing Incorrect Dates')", () => {
  const LUBUMBASHI_TZ = "Africa/Lubumbashi";
  const originalTz = process.env.TZ;
  const SERVER_ZONES = ["UTC", "America/New_York", "Africa/Lubumbashi"];

  test("startOfToday resolves 2026-09-17 at a safely mid-day CAT instant, under every ambient server timezone", () => {
    const instant = new Date("2026-09-17T12:00:00.000Z"); // mid-day CAT, no boundary ambiguity
    try {
      for (const serverTz of SERVER_ZONES) {
        process.env.TZ = serverTz;
        const result = withFixedNow(instant, () => startOfToday(LUBUMBASHI_TZ));
        assert.equal(result.toISOString(), "2026-09-17T00:00:00.000Z", `startOfToday under ambient TZ=${serverTz} should resolve to 2026-09-17`);
      }
    } finally {
      process.env.TZ = originalTz;
    }
  });

  test("resolveDateRange('yesterday') from 2026-09-17 resolves to the business date 2026-09-16", () => {
    const instant = new Date("2026-09-17T12:00:00.000Z");
    const { from, to } = withFixedNow(instant, () => resolveDateRange("yesterday", LUBUMBASHI_TZ));
    assert.equal(from.toISOString(), "2026-09-16T00:00:00.000Z", "yesterday's 'from' should be 2026-09-16");
    assert.equal(to.toISOString(), "2026-09-17T00:00:00.000Z", "yesterday's 'to' (exclusive) should be 2026-09-17");
  });

  // The exact 6 CAT wall-clock instants this ticket's own reproduction methodology asks for,
  // spanning the 2026-09-16 -> 2026-09-17 midnight boundary, expressed as their UTC equivalents
  // (CAT = UTC+2).
  const BOUNDARY_CASES: { label: string; utcIso: string; expectedBusinessDate: string }[] = [
    { label: "2026-09-16 23:59 CAT", utcIso: "2026-09-16T21:59:00.000Z", expectedBusinessDate: "2026-09-16" },
    { label: "2026-09-17 00:00 CAT", utcIso: "2026-09-16T22:00:00.000Z", expectedBusinessDate: "2026-09-17" },
    { label: "2026-09-17 00:30 CAT", utcIso: "2026-09-16T22:30:00.000Z", expectedBusinessDate: "2026-09-17" },
    { label: "2026-09-17 01:00 CAT", utcIso: "2026-09-16T23:00:00.000Z", expectedBusinessDate: "2026-09-17" },
    { label: "2026-09-17 01:59 CAT", utcIso: "2026-09-16T23:59:00.000Z", expectedBusinessDate: "2026-09-17" },
    { label: "2026-09-17 02:00 CAT", utcIso: "2026-09-17T00:00:00.000Z", expectedBusinessDate: "2026-09-17" },
  ];

  test("startOfToday resolves the correct CAT business date at every midnight-boundary instant, under every ambient server timezone", () => {
    try {
      for (const serverTz of SERVER_ZONES) {
        process.env.TZ = serverTz;
        for (const { label, utcIso, expectedBusinessDate } of BOUNDARY_CASES) {
          const result = withFixedNow(new Date(utcIso), () => startOfToday(LUBUMBASHI_TZ));
          assert.equal(fmtDateInput(result), expectedBusinessDate, `startOfToday at ${label} (${utcIso}), ambient server TZ=${serverTz}, should resolve to ${expectedBusinessDate}`);
        }
      }
    } finally {
      process.env.TZ = originalTz;
    }
  });

  test("REGRESSION: the old new Date().getMonth()/getFullYear() pattern gave the wrong month/year exactly where startOfToday gives the right one", () => {
    // The actual bug this ticket's own comprehensive sweep found (app/api/monthly-performance-data
    // /route.ts, app/(app)/monthly-branch-profit/page.tsx, app/(app)/finance/expenses/page.tsx,
    // lib/reports.ts's profitBranchTable/profitAnnualTable) — proven directly: at 00:30 CAT on
    // 2026-09-17, the OLD pattern reads the server process's own ambient calendar (UTC on Render,
    // still 2026-09-16 at that instant), while startOfToday correctly reads 2026-09-17 in the
    // company's own configured timezone.
    const instant = new Date("2026-09-16T22:30:00.000Z"); // 2026-09-17 00:30 CAT
    try {
      process.env.TZ = "UTC"; // Render's own actual ambient server timezone
      const oldBuggyResult = withFixedNow(instant, () => { const now = new Date(); return { month: now.getMonth() + 1, year: now.getFullYear() }; });
      const newCorrectResult = withFixedNow(instant, () => { const now = startOfToday(LUBUMBASHI_TZ); return { month: now.getUTCMonth() + 1, year: now.getUTCFullYear() }; });
      assert.deepEqual(oldBuggyResult, { month: 9, year: 2026 }, "the old buggy pattern happened to read September 2026 too at this instant (same month, no divergence)");
      assert.deepEqual(newCorrectResult, { month: 9, year: 2026 }, "startOfToday correctly reads September 2026");
      // This specific instant doesn't cross a MONTH boundary (both UTC and CAT agree it's still
      // September), so the month/year themselves match here — the divergence this bug actually
      // causes is at a MONTH or YEAR boundary (e.g. 2026-08-31 23:00 CAT / 2026-08-31T21:00Z,
      // where UTC still reads August but CAT has already rolled to September), which the next
      // assertion below reproduces directly.
      const monthBoundaryInstant = new Date("2026-08-31T22:30:00.000Z"); // 2026-09-01 00:30 CAT
      process.env.TZ = "UTC";
      const oldAtBoundary = withFixedNow(monthBoundaryInstant, () => { const now = new Date(); return { month: now.getMonth() + 1, year: now.getFullYear() }; });
      const newAtBoundary = withFixedNow(monthBoundaryInstant, () => { const now = startOfToday(LUBUMBASHI_TZ); return { month: now.getUTCMonth() + 1, year: now.getUTCFullYear() }; });
      assert.deepEqual(oldAtBoundary, { month: 8, year: 2026 }, "the old buggy pattern reads UTC's own calendar, still August at this instant");
      assert.deepEqual(newAtBoundary, { month: 9, year: 2026 }, "startOfToday correctly reads September, already rolled over in CAT");
      assert.notDeepEqual(oldAtBoundary, newAtBoundary, "the whole point of the fix: these must diverge at exactly this month boundary");
    } finally {
      process.env.TZ = originalTz;
    }
  });
});
