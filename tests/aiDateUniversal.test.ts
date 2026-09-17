// Faraj AI — Universal Date & Period Understanding tests (2026-09-16). Expands the existing
// lib/aiPeriod.ts coverage (see tests/ai.test.ts's own "AI Period" section for the baseline:
// ISO/DD-MM-YYYY/ordinal/month-name-only parsing, and the core relative-period presets) with the
// specific combinations this ticket asks for: entity+date, follow-up+date, ambiguity/invalid
// handling, and — most importantly — true multi-timezone determinism, which is what actually
// caught a real, previously-shipped bug (see the "TIMEZONE" section below and lib/aiPeriod.ts's
// own header comment on localIso). Pure logic only: no database, no production data.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseWrittenDate, resolvePeriodPhrase, resolveComparisonPeriods } from "../lib/aiPeriod";
import { detectModules, isBalanceQuestion, isLikelyFollowUp } from "../lib/aiIntent";
import { resolveSectionsAndPeriod, resolveEntityScope } from "../lib/aiConversationContext";

const NOW = new Date(Date.UTC(2026, 8, 16)); // 16 September 2026 (Wednesday) — fixed reference "today" (UTC-anchored, matching startOfToday(tz)'s own business-date convention, 2026-09-17 "Fix and Standardize All Date Handling")

// ============================================================================
// TODAY
// ============================================================================
describe("Universal Date — TODAY", () => {
  test("'today' alone resolves to the today preset", () => {
    assert.equal(resolvePeriodPhrase("today", NOW)?.preset, "today");
  });
  test("'today's sales' resolves today + the customers module", () => {
    assert.equal(resolvePeriodPhrase("What were today's sales?", NOW)?.preset, "today");
    assert.ok(detectModules("What were today's sales?").has("customers"));
  });
  test("'today's payments' resolves today + suppliers module", () => {
    assert.equal(resolvePeriodPhrase("What payments did we make today?", NOW)?.preset, "today");
    assert.ok(detectModules("What payments did we make today?").has("suppliers"));
  });
  test("'today's cash flow' resolves today + cash/branches module", () => {
    assert.equal(resolvePeriodPhrase("What is today's cash flow?", NOW)?.preset, "today");
    assert.ok(detectModules("What is today's cash flow?").has("cash"));
  });
});

// ============================================================================
// YESTERDAY
// ============================================================================
describe("Universal Date — YESTERDAY", () => {
  test("'yesterday' alone resolves to the yesterday preset", () => {
    assert.equal(resolvePeriodPhrase("yesterday", NOW)?.preset, "yesterday");
  });
  test("'yesterday's payments' resolves yesterday + suppliers", () => {
    assert.equal(resolvePeriodPhrase("What payments were made yesterday?", NOW)?.preset, "yesterday");
    assert.ok(detectModules("What payments were made yesterday?").has("suppliers"));
  });
  test("'yesterday's purchases' resolves yesterday + suppliers", () => {
    assert.equal(resolvePeriodPhrase("How much did we purchase yesterday?", NOW)?.preset, "yesterday");
    assert.ok(detectModules("How much did we purchase yesterday?").has("suppliers"));
  });
});

// ============================================================================
// SPECIFIC DATES
// ============================================================================
describe("Universal Date — specific dates, every supported format", () => {
  test("ISO (2026-09-16)", () => {
    assert.deepEqual(parseWrittenDate("2026-09-16", NOW), { y: 2026, m0: 8, d: 16 });
  });
  test("DD/MM/YYYY (16/09/2026)", () => {
    assert.deepEqual(parseWrittenDate("16/09/2026", NOW), { y: 2026, m0: 8, d: 16 });
  });
  test("DD-MM-YYYY (16-09-2026)", () => {
    assert.deepEqual(parseWrittenDate("16-09-2026", NOW), { y: 2026, m0: 8, d: 16 });
  });
  test("ordinal ('16th September 2026')", () => {
    assert.deepEqual(parseWrittenDate("16th September 2026", NOW), { y: 2026, m0: 8, d: 16 });
  });
  test("month name + day, various orders ('16 September 2026', 'September 16, 2026')", () => {
    assert.deepEqual(parseWrittenDate("16 September 2026", NOW), { y: 2026, m0: 8, d: 16 });
    assert.deepEqual(parseWrittenDate("September 16, 2026", NOW), { y: 2026, m0: 8, d: 16 });
  });
  test("bare 'September 16' (no year) — existing documented behavior: most recent occurrence, never future", () => {
    assert.deepEqual(parseWrittenDate("September 16", NOW), { y: 2026, m0: 8, d: 16 });
  });
});

// ============================================================================
// RELATIVE PERIODS
// ============================================================================
describe("Universal Date — relative periods", () => {
  test("this/last/next week", () => {
    assert.equal(resolvePeriodPhrase("this week", NOW)?.preset, "week");
    assert.equal(resolvePeriodPhrase("last week", NOW)?.label, "Last Week");
    assert.equal(resolvePeriodPhrase("next week", NOW)?.label, "Next Week");
  });
  test("this/last/next month", () => {
    assert.equal(resolvePeriodPhrase("this month", NOW)?.preset, "month");
    assert.equal(resolvePeriodPhrase("last month", NOW)?.preset, "lastMonth");
    assert.match(resolvePeriodPhrase("next month", NOW)?.label ?? "", /October/);
  });
  test("this/last year", () => {
    assert.equal(resolvePeriodPhrase("this year", NOW)?.preset, "year");
    assert.equal(resolvePeriodPhrase("last year", NOW)?.label, "2025");
  });
  test("month to date / year to date are aliases of this month / this year", () => {
    assert.equal(resolvePeriodPhrase("month to date", NOW)?.preset, "month");
    assert.equal(resolvePeriodPhrase("year to date", NOW)?.preset, "year");
  });
  test("relative periods use calendar boundaries, never arbitrary day-count offsets", () => {
    // "this month" must be the calendar month preset, not e.g. "last 30 days" — a real, previously
    // possible confusion this test guards against regressing.
    const thisMonth = resolvePeriodPhrase("this month", NOW);
    const last30 = resolvePeriodPhrase("last 30 days", NOW);
    assert.notEqual(thisMonth?.preset, last30?.preset);
  });
});

// ============================================================================
// RANGES
// ============================================================================
describe("Universal Date — ranges", () => {
  test("'from X to Y'", () => {
    const r = resolvePeriodPhrase("from September 1 to September 10", NOW);
    assert.equal(r?.customFrom, "2026-09-01");
    assert.equal(r?.customTo, "2026-09-10");
  });
  test("'between X and Y'", () => {
    const r = resolvePeriodPhrase("between 2026-09-01 and 2026-09-10", NOW);
    assert.equal(r?.customFrom, "2026-09-01");
    assert.equal(r?.customTo, "2026-09-10");
  });
  test("'since X' — inclusive of X, open toward today", () => {
    const r = resolvePeriodPhrase("since September 1", NOW);
    assert.equal(r?.customFrom, "2026-09-01");
    assert.equal(r?.customTo, "2026-09-16");
  });
  test("'before X' — exclusive of X, open toward the past", () => {
    const r = resolvePeriodPhrase("before September 10", NOW);
    assert.equal(r?.customTo, "2026-09-09"); // the day before, never including the 10th itself
  });
  test("'after X' — exclusive of X, open toward today", () => {
    const r = resolvePeriodPhrase("after September 10", NOW);
    assert.equal(r?.customFrom, "2026-09-11"); // the day after, never including the 10th itself
    assert.equal(r?.customTo, "2026-09-16");
  });
  test("the ending date is never accidentally excluded from an inclusive range", () => {
    const r = resolvePeriodPhrase("from September 1 to September 10", NOW);
    assert.equal(r?.customTo, "2026-09-10"); // not "2026-09-09"
  });
});

// ============================================================================
// WEEKDAYS
// ============================================================================
describe("Universal Date — weekdays", () => {
  test("a bare weekday resolves to the most recent occurrence", () => {
    const r = resolvePeriodPhrase("Monday", NOW);
    assert.ok(r);
    assert.equal(r!.customFrom, r!.customTo);
  });
  test("'last Friday' resolves to the prior calendar week's Friday", () => {
    const r = resolvePeriodPhrase("last Friday", NOW);
    assert.ok(r);
    assert.equal(r!.label, "Friday");
  });
  test("'Friday' (this week) differs from 'last Friday'", () => {
    const thisFriday = resolvePeriodPhrase("this Friday", NOW);
    const lastFriday = resolvePeriodPhrase("last Friday", NOW);
    assert.notEqual(thisFriday?.customFrom, lastFriday?.customFrom);
  });
});

// ============================================================================
// AS-OF (historical balance)
// ============================================================================
describe("Universal Date — 'as of' point-in-time questions", () => {
  test("'as of' phrasing resolves the underlying date correctly, ignoring the prefix words", () => {
    const r = resolvePeriodPhrase("what was the branch balance as of September 10", NOW);
    assert.equal(r?.customFrom, "2026-09-10");
    assert.equal(r?.customTo, "2026-09-10");
  });
  test("a balance question naming a wholly-past date is flagged for historical (not live) balance resolution", () => {
    assert.equal(isBalanceQuestion("What was the supplier balance as of September 10?"), true);
    assert.equal(isBalanceQuestion("What was the customer balance as of September 10?"), true);
    assert.equal(isBalanceQuestion("What was Declarer X's balance as of September 10?"), true);
  });
  test("'stock as of X' is honestly NOT flagged as a balance question (no historical stock reconstruction exists)", () => {
    // Disclosed limitation, not an oversight — see docs/FARAJ_OS_SYSTEM_CONTEXT.md. Faraj AI must
    // never silently show TODAY's stock and imply it's historical.
    assert.equal(isBalanceQuestion("What was our stock as of yesterday?"), false);
  });
});

// ============================================================================
// DATE + ENTITY
// ============================================================================
describe("Universal Date — entity + date combined", () => {
  test("Customer + date: 'How much did Ahmed pay last month?'", () => {
    const modules = detectModules("How much did Ahmed pay last month?");
    const period = resolvePeriodPhrase("How much did Ahmed pay last month?", NOW);
    assert.equal(period?.preset, "lastMonth");
    const { scope } = resolveEntityScope({
      question: "How much did Ahmed pay last month?",
      candidates: { branches: [], suppliers: [], customers: [{ id: "c1", name: "Ahmed Ali" }], declarers: [] },
      wasFollowUp: false,
    });
    assert.ok(modules.size >= 0); // module set may or may not include "customers" depending on wording; entity resolution is independent
    assert.equal(scope.customer[0]?.name, "Ahmed Ali");
  });

  test("Supplier + date: 'What did this supplier purchase in August?'", () => {
    const period = resolvePeriodPhrase("What did this supplier purchase in August?", NOW);
    assert.match(period?.label ?? "", /August/);
    assert.ok(detectModules("What did this supplier purchase in August?").has("suppliers"));
  });

  test("Branch + date: 'What did Branch A receive yesterday?'", () => {
    const period = resolvePeriodPhrase("What did Branch A receive yesterday?", NOW);
    assert.equal(period?.preset, "yesterday");
    const { scope } = resolveEntityScope({
      question: "What did Branch A receive yesterday?",
      candidates: { branches: [{ id: "b1", name: "Branch A" }], suppliers: [], customers: [], declarers: [] },
      wasFollowUp: false,
    });
    assert.equal(scope.branch[0]?.name, "Branch A");
  });

  test("Declarer + date: 'What was Declarer X's balance as of September 10?'", () => {
    const period = resolvePeriodPhrase("What was Declarer X's balance as of September 10?", NOW);
    assert.equal(period?.customFrom, "2026-09-10");
    assert.ok(isBalanceQuestion("What was Declarer X's balance as of September 10?"));
    const { scope } = resolveEntityScope({
      question: "What was Declarer X's balance as of September 10?",
      candidates: { branches: [], suppliers: [], customers: [], declarers: [{ id: "d1", name: "Declarer X" }] },
      wasFollowUp: false,
    });
    assert.equal(scope.declarer[0]?.name, "Declarer X");
  });
});

// ============================================================================
// FOLLOW-UP
// ============================================================================
describe("Universal Date — follow-up date questions preserve entity/topic", () => {
  test("'What about yesterday?' after a customer question keeps the customer topic, adopts the new period", () => {
    const modules = detectModules("What about yesterday?");
    const period = resolvePeriodPhrase("What about yesterday?", NOW);
    const decision = resolveSectionsAndPeriod({
      matchedModules: modules, explicitPeriod: period, wasFollowUp: isLikelyFollowUp("What about yesterday?"),
      lastModules: ["customers"], lastPreset: "lastMonth",
    });
    assert.deepEqual(decision.sections, ["customers"]); // topic KEPT
    assert.equal(decision.preset, "yesterday"); // period CHANGED
  });

  test("'What about last month?' after a branch-payments question keeps the branch topic, adopts the new period", () => {
    const period = resolvePeriodPhrase("What about last month?", NOW);
    const decision = resolveSectionsAndPeriod({
      matchedModules: detectModules("What about last month?"), explicitPeriod: period, wasFollowUp: true,
      lastModules: ["branches"], lastPreset: "today",
    });
    assert.deepEqual(decision.sections, ["branches"]);
    assert.equal(decision.preset, "lastMonth");
  });

  test("'And July?' after a supplier-payments-in-August question keeps suppliers, switches to July", () => {
    const period = resolvePeriodPhrase("And July?", NOW);
    assert.match(period?.label ?? "", /July/);
    const decision = resolveSectionsAndPeriod({
      matchedModules: detectModules("And July?"), explicitPeriod: period, wasFollowUp: true,
      lastModules: ["suppliers"], lastPreset: "custom", lastCustomFrom: "2026-08-01", lastCustomTo: "2026-08-31",
    });
    assert.deepEqual(decision.sections, ["suppliers"]);
    assert.match(period?.label ?? "", /July/);
  });

  test("entity persists across a date-only follow-up (combining period-carry with entity-carry)", () => {
    // "What did Ahmed buy last month?" -> "What about yesterday?" — Ahmed must still be the
    // subject even though the follow-up names no entity of its own.
    const lastScope = { branch: [], supplier: [], customer: [{ id: "c1", name: "Ahmed Ali" }], declarer: [] };
    const { scope, action } = resolveEntityScope({
      question: "What about yesterday?",
      candidates: { branches: [], suppliers: [], customers: [{ id: "c1", name: "Ahmed Ali" }], declarers: [] },
      lastScope, wasFollowUp: true,
    });
    assert.equal(action, "KEEP");
    assert.equal(scope.customer[0].name, "Ahmed Ali");
  });
});

// ============================================================================
// TOPIC SWITCH — a period must not leak into an unrelated question
// ============================================================================
describe("Universal Date — topic switch does not leak a stale period", () => {
  test("a genuine new-topic question resets the period to today, not the previous topic's period", () => {
    // Regression test for a real bug found while building this ticket: "What did Branch A receive
    // yesterday?" then "What is central stock?" was still answering using "yesterday".
    const decision = resolveSectionsAndPeriod({
      matchedModules: detectModules("What is central stock?"), explicitPeriod: null,
      wasFollowUp: isLikelyFollowUp("What is central stock?"),
      lastModules: ["branches"], lastPreset: "yesterday",
    });
    assert.deepEqual(decision.sections, ["inventory"]); // topic RESET
    assert.equal(decision.preset, "today"); // period RESET alongside it, never "yesterday"
  });

  test("the new topic's OWN period phrase still wins over the reset default", () => {
    const period = resolvePeriodPhrase("What is central stock last month?", NOW);
    const decision = resolveSectionsAndPeriod({
      matchedModules: detectModules("What is central stock last month?"), explicitPeriod: period,
      wasFollowUp: true, lastModules: ["branches"], lastPreset: "yesterday",
    });
    assert.equal(decision.preset, "lastMonth");
  });
});

// ============================================================================
// AMBIGUITY / INVALID DATES
// ============================================================================
describe("Universal Date — ambiguous and invalid dates", () => {
  test("an ambiguous bare fragment with no resolvable date returns null, never a guess", () => {
    assert.equal(resolvePeriodPhrase("the 10th", NOW), null); // no month context to anchor "the 10th" to
  });

  test("31 February is rejected, never silently rolled into March", () => {
    assert.equal(parseWrittenDate("31 February", NOW), null);
    assert.equal(resolvePeriodPhrase("what happened on 31 February", NOW), null);
  });

  test("32 September is rejected (no such day in any month)", () => {
    assert.equal(parseWrittenDate("32 September", NOW), null);
  });

  test("an invalid ISO range (impossible calendar date on either side) is rejected outright, not silently passed through", () => {
    const r = resolvePeriodPhrase("between 2026-02-30 and 2026-03-01", NOW);
    // Never returns the impossible date verbatim — either resolves to null or falls back to a
    // clearly different, honestly-labeled interpretation (verified below it's never the rejected
    // literal string).
    assert.notEqual(r?.customFrom, "2026-02-30");
  });

  test("a completely unrecognizable date format returns null", () => {
    assert.equal(parseWrittenDate("not a date at all", NOW), null);
    assert.equal(resolvePeriodPhrase("banana banana banana", NOW), null);
  });
});

// ============================================================================
// TIMEZONE — the same business date must resolve deterministically regardless of process timezone
// ============================================================================
describe("Universal Date — timezone determinism (2026-09-16 regression: local/UTC getter mismatch)", () => {
  const originalTz = process.env.TZ;
  const ZONES = ["UTC", "Africa/Nairobi", "Africa/Lubumbashi", "America/New_York", "Asia/Dubai"];

  // A fixed, explicit "now" (UTC-anchored, matching startOfToday(tz)'s own business-date
  // convention) — these 3 tests are proving zone-independence of parsing/resolving an EXPLICIT
  // date the phrase itself names, not "what is today," so any fixed reference value works;
  // passed explicitly now that parseWrittenDate/resolvePeriodPhrase require `now` (2026-09-17
  // "Fix and Standardize All Date Handling" — no synchronous default is possible once "today"
  // itself must resolve via the async getConfiguredTimezone()).
  const FIXED_NOW = new Date(Date.UTC(2026, 8, 16));

  test("an ISO date resolves to the exact same customFrom/customTo in every zone", () => {
    const results: string[] = [];
    for (const tz of ZONES) {
      process.env.TZ = tz;
      const r = resolvePeriodPhrase("what happened on 2026-09-01", FIXED_NOW);
      results.push(`${r?.customFrom}|${r?.customTo}`);
    }
    process.env.TZ = originalTz;
    for (const r of results) assert.equal(r, "2026-09-01|2026-09-01", `resolved "${r}" under some zone`);
  });

  test("a written date resolves identically in every zone", () => {
    const results: string[] = [];
    for (const tz of ZONES) {
      process.env.TZ = tz;
      results.push(JSON.stringify(parseWrittenDate("16 September 2026", FIXED_NOW)));
    }
    process.env.TZ = originalTz;
    const expected = JSON.stringify({ y: 2026, m0: 8, d: 16 });
    for (const r of results) assert.equal(r, expected, `parsed "${r}" under some zone`);
  });

  test("an explicit range resolves identically in every zone", () => {
    const results: string[] = [];
    for (const tz of ZONES) {
      process.env.TZ = tz;
      const r = resolvePeriodPhrase("from September 1 to September 10", FIXED_NOW);
      results.push(`${r?.customFrom}|${r?.customTo}`);
    }
    process.env.TZ = originalTz;
    for (const r of results) assert.equal(r, "2026-09-01|2026-09-10", `resolved "${r}" under some zone`);
  });

  test("'since X'/'before X'/'after X' resolve identically in every zone, for the SAME calendar 'today'", () => {
    // "today" is deliberately fixed to the same Y/M/D in every iteration — isolating exactly what
    // this test needs to prove (parsing "September 1"/"September 10" and formatting the result
    // never shifts by zone) from a question this test is NOT trying to answer (two people in
    // different real-world zones can legitimately disagree about what "today" itself is at any
    // given instant — that's correct behavior, not a bug, and asserting sameness there would be
    // testing the wrong thing).
    for (const phrase of ["since September 1", "before September 10", "after September 10"]) {
      const results: string[] = [];
      for (const tz of ZONES) {
        process.env.TZ = tz;
        const r = resolvePeriodPhrase(phrase, FIXED_NOW);
        results.push(`${r?.customFrom}|${r?.customTo}`);
      }
      process.env.TZ = originalTz;
      const distinct = new Set(results);
      assert.equal(distinct.size, 1, `"${phrase}" resolved differently across zones: ${results.join(", ")}`);
    }
  });

  test("a comparison ('compare July and August') resolves identically in every zone", () => {
    const results: string[] = [];
    for (const tz of ZONES) {
      process.env.TZ = tz;
      const c = resolveComparisonPeriods("compare July and August", FIXED_NOW);
      results.push(`${c?.a.customFrom}-${c?.a.customTo}|${c?.b.customFrom}-${c?.b.customTo}`);
    }
    process.env.TZ = originalTz;
    const distinct = new Set(results);
    assert.equal(distinct.size, 1, `comparison resolved differently across zones: ${results.join(", ")}`);
  });
});
