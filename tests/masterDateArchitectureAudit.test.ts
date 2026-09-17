// Regression tests for the 2026-09-17 "Master Date Architecture" system-wide audit. Each test
// targets one specific fix found during that audit — a business-date value (already UTC-midnight-
// anchored, per parseBusinessDate's own convention) being read via LOCAL getters, or compared
// against a raw `new Date()` instant, instead of the canonical UTC-getter / startOfToday(tz)
// pattern this app uses everywhere else. See lib/reports.ts, lib/metrics.ts, lib/aiContext.ts,
// lib/ai.ts's own updated comments for the full explanation of each.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { startOfToday, getBranchTotalPosition } from "../lib/metrics";
import { getReportTable } from "../lib/reports";
import { fmtDate, fmtDateInput, todayInZone } from "../lib/format";
import { checkPeriodQuality } from "../lib/aiDataQuality";

// Same fixed-Date monkeypatch technique tests/dateTime.test.ts's section E already established.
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

const LUBUMBASHI = "Africa/Lubumbashi";
const AMBIENT_ZONES = ["UTC", "America/New_York", "Africa/Lubumbashi"];

describe("checkPeriodQuality (lib/aiDataQuality.ts) — REGRESSION: 'today' must not look entirely in the future at the CAT midnight boundary", () => {
  const originalTz = process.env.TZ;
  // "Today" business date is 2026-09-17: from = 2026-09-17T00:00:00Z (a UTC-midnight-anchored
  // business date, per resolveDateRange's own convention), to = 2026-09-18T00:00:00Z (exclusive).
  const context = { periodLabel: "Today", from: "2026-09-17T00:00:00.000Z", to: "2026-09-18T00:00:00.000Z" };

  test("REGRESSION: the old default `now = new Date()` incorrectly flags 'today' as entirely in the future during the 00:00-01:59 CAT window", () => {
    // 2026-09-17 00:30 CAT = 2026-09-16T22:30:00Z — genuinely already "today" in the business
    // calendar, but the raw UTC instant is still technically the day before.
    const instant = new Date("2026-09-16T22:30:00.000Z");
    for (const zone of AMBIENT_ZONES) {
      process.env.TZ = zone;
      const oldBehavior = withFixedNow(instant, () => checkPeriodQuality(context)); // no `now` passed — uses the buggy default
      assert.ok(
        oldBehavior.some((i) => i.message.includes("entirely in the future")),
        `ambient TZ=${zone}: the old unanchored default should reproduce the bug (today looking like it's in the future)`,
      );
    }
    process.env.TZ = originalTz;
  });

  test("the fix: passing businessTodayInZone(tz)-equivalent `now` correctly resolves 'today' as in-progress, never entirely-future, at the exact same instant", () => {
    const instant = new Date("2026-09-16T22:30:00.000Z"); // 2026-09-17 00:30 CAT
    for (const zone of AMBIENT_ZONES) {
      process.env.TZ = zone;
      const anchoredNow = withFixedNow(instant, () => startOfToday(LUBUMBASHI));
      const fixed = checkPeriodQuality(context, anchoredNow);
      assert.ok(!fixed.some((i) => i.message.includes("entirely in the future")), `ambient TZ=${zone}: must not claim today is in the future`);
      assert.ok(fixed.some((i) => i.message.includes("still in progress")), `ambient TZ=${zone}: today should correctly read as still in progress`);
    }
    process.env.TZ = originalTz;
  });
});

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch (err) {
    dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`;
    return;
  }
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

describe("getBranchTotalPosition (lib/metrics.ts) — REGRESSION: opening balance's effectiveDate month/year must resolve via UTC getters", () => {
  const originalTz = process.env.TZ;
  test("an opening balance effective the 1st of a month is correctly included in that same month's position, under every ambient server timezone", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const branch = await prisma.branch.create({ data: { name: "[test] getBranchTotalPosition UTC getters", type: "branch" } });
    const opening = await prisma.branchOpeningBalance.create({
      data: { branchId: branch.id, amountCdf: 100_000, amountUsd: 0, effectiveDate: new Date(Date.UTC(2026, 8, 1)) }, // 2026-09-01
    });
    const profit = await prisma.monthlyBranchProfit.create({
      data: { branchId: branch.id, month: 9, year: 2026, amount: 50_000, currency: "CDF" },
    });
    try {
      for (const zone of AMBIENT_ZONES) {
        process.env.TZ = zone;
        const result = await getBranchTotalPosition(branch.id, 9, 2026);
        // opening (100,000) + September's own profit (50,000) — the opening month must be
        // correctly recognized as September under every ambient timezone, not shifted to August
        // by a local-getter misread of a UTC-midnight-anchored effectiveDate.
        assert.equal(result.cdf, 150_000, `ambient TZ=${zone}: opening balance's own month must resolve as September`);
      }
    } finally {
      process.env.TZ = originalTz;
      await prisma.monthlyBranchProfit.delete({ where: { id: profit.id } });
      await prisma.branchOpeningBalance.delete({ where: { id: opening.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });
});

describe("generalTable subtitle (lib/reports.ts) — REGRESSION: 'as of today' must resolve via the business timezone, never a raw instant", () => {
  test("the General Report's 'as of' label is always today's business date, exercised through the real getReportTable dispatcher", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const table = await getReportTable("general", {});
    const expected = fmtDate(startOfToday(LUBUMBASHI));
    assert.ok(table.subtitle.includes(expected), `subtitle "${table.subtitle}" must contain today's business date (${expected})`);
  });
});

// SupplierDetailModal.tsx's isOverdue() — the one known exception the 2026-09-17 "Master Date
// Architecture" audit deliberately left open — is now closed: it compared a business due date
// against Date.now() instead of todayInZone(tz). Two checks: (1) a static source trip-wire
// confirming the banned pattern is gone and the correct helper is imported (same style
// tests/dateTimeRegression.test.ts already uses for every other module this effort has fixed),
// and (2) a behavioral test reconstructing the exact fixed comparison
// (fmtDateInput(dueDate) < todayInZone(tz), verbatim from the component) at the CAT midnight
// boundary, under every ambient server timezone.
describe("SupplierDetailModal.tsx isOverdue() — REGRESSION: must use todayInZone(tz), never Date.now()", () => {
  const ROOT = path.resolve(import.meta.dirname, "..");
  const REL_PATH = "components/suppliers/SupplierDetailModal.tsx";

  test("static source check: the old dueDate-vs-Date.now() comparison is gone, todayInZone/fmtDateInput are imported", () => {
    const src = fs.readFileSync(path.join(ROOT, REL_PATH), "utf8");
    // Checks the specific old CODE pattern, not a bare "Date.now()" substring — this file's own
    // header comment explaining the fix legitimately mentions "Date.now()" in prose.
    assert.ok(!/\.getTime\(\)\s*[<>]\s*Date\.now\(\)/.test(src), `${REL_PATH}: must not compare a business date's .getTime() against Date.now()`);
    assert.ok(/todayInZone/.test(src) && /fmtDateInput/.test(src), `${REL_PATH}: must use todayInZone(tz)/fmtDateInput, the same pattern PurchasesTable.tsx already uses`);
  });

  const originalTz = process.env.TZ;
  // Reconstructs isOverdue()'s exact fixed logic verbatim: `fmtDateInput(dueDate) < todayInZone(tz)`.
  function isOverdueFixed(dueDate: Date, tz: string): boolean {
    return fmtDateInput(dueDate) < todayInZone(tz);
  }
  function isOverdueOldBuggy(dueDate: Date): boolean {
    return dueDate.getTime() < Date.now();
  }

  test("REGRESSION: a due date of 2026-09-17 (today, business-date-anchored) must never read as overdue while it's still the 17th in CAT, under every ambient server timezone", () => {
    // The actual old bug, more severe than a narrow midnight window: dueDate's UTC-midnight anchor
    // (2026-09-17T00:00:00Z) equals 02:00 CAT on the 17th itself — so the OLD `dueDate.getTime() <
    // Date.now()` comparison marked a purchase "Overdue" from 2 AM CAT onward on its OWN due day,
    // hours before the day it was due on had even ended.
    const dueDate = new Date(Date.UTC(2026, 8, 17)); // business date 2026-09-17, UTC-midnight-anchored
    const instant = new Date("2026-09-17T05:00:00.000Z"); // 2026-09-17 07:00 CAT — still due "today"
    for (const zone of ["UTC", "America/New_York", "Africa/Lubumbashi"]) {
      process.env.TZ = zone;
      const buggyResult = withFixedNow(instant, () => isOverdueOldBuggy(dueDate));
      const fixedResult = withFixedNow(instant, () => isOverdueFixed(dueDate, LUBUMBASHI));
      assert.equal(fixedResult, false, `ambient TZ=${zone}: a due date of today must never be overdue while today hasn't ended`);
      assert.equal(buggyResult, true, `ambient TZ=${zone}: the old Date.now() comparison incorrectly marked today's own due date as already overdue at this instant — proving the bug this fix closes`);
    }
    process.env.TZ = originalTz;
  });

  test("a genuinely overdue due date (yesterday) still reads as overdue under every ambient server timezone", () => {
    const dueDate = new Date(Date.UTC(2026, 8, 16)); // business date 2026-09-16
    const instant = new Date("2026-09-17T17:35:00.000Z"); // 2026-09-17 19:35 CAT, an ordinary time of day
    for (const zone of ["UTC", "America/New_York", "Africa/Lubumbashi"]) {
      process.env.TZ = zone;
      const fixedResult = withFixedNow(instant, () => isOverdueFixed(dueDate, LUBUMBASHI));
      assert.equal(fixedResult, true, `ambient TZ=${zone}: yesterday's due date must read as overdue today`);
    }
    process.env.TZ = originalTz;
  });
});
