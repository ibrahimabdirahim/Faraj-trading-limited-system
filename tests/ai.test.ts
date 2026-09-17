// Faraj AI — automated tests for the existing PURE logic layers (2026-09-16 "Continue Faraj AI —
// Step 1 + Step 2"). No Anthropic/Gemini calls, no database, no production data — every function
// under test here is deterministic and was already documented as "pure" by its own file-header
// comment (see lib/aiIntent.ts / lib/aiConversationContext.ts / lib/aiDataQuality.ts /
// lib/aiKnowledge.ts). lib/aiPeriod.ts carries an `import "server-only"` marker despite being
// equally pure (no Prisma, no Next-only API) — resolvable here via the `pretest` stub (see
// scripts/ensureServerOnlyStub.ts), not by weakening or duplicating its logic.
//
// These tests exercise the ACTUAL exported functions, not reimplementations — a change to real
// behavior here should fail a real assertion, the same protection tests/dateTime.test.ts already
// gives lib/businessDate.ts/lib/timezone.ts.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  detectLocalGreeting, localGreetingReply, firstNameOf,
  detectIncompleteMessage, incompleteMessageReply,
  isGeneralConversationFiller, isSystemHelpQuestion, isExplicitSummaryRequest, isTodaySummaryRequest,
  detectModules, isBalanceQuestion, isLikelyFollowUp, hasReferentialContinuation, hasTrailingReferentialPronoun,
  classifyIntentForAnalytics, summaryResultToAnswerText,
} from "../lib/aiIntent";
import { parseWrittenDate, resolvePeriodPhrase, resolveComparisonPeriods } from "../lib/aiPeriod";
import {
  resolveSectionsAndPeriod, resolveEntityScope, entityScopeHint, isSectionKey, EMPTY_ENTITY_SCOPE,
} from "../lib/aiConversationContext";
import { assessDataQuality, checkPeriodQuality, dataQualityPromptSection, type DataQualityIssue } from "../lib/aiDataQuality";
import { findModuleKnowledge, searchModuleKnowledge, renderKnowledgeForPrompt, SECTION_TO_KNOWLEDGE_KEYS, MODULE_KNOWLEDGE } from "../lib/aiKnowledge";
import type { BusinessContext } from "../lib/aiContext";

// ============================================================================
// AI INTENT
// ============================================================================
describe("AI Intent — greetings", () => {
  test("obvious greetings are detected with the right kind", () => {
    assert.equal(detectLocalGreeting("Good morning"), "morning");
    assert.equal(detectLocalGreeting("good afternoon!"), "afternoon");
    assert.equal(detectLocalGreeting("Good evening."), "evening");
    assert.equal(detectLocalGreeting("Hi"), "plain");
    assert.equal(detectLocalGreeting("hello Faraj AI"), "plain");
  });

  test("a real business question is never misread as a greeting", () => {
    assert.equal(detectLocalGreeting("How much cash do we have?"), null);
    assert.equal(detectLocalGreeting("Hi, how much did Luilu collect?"), null); // greeting + real content -> not pure greeting
  });

  test("localGreetingReply/firstNameOf produce a name-personalized reply", () => {
    assert.equal(firstNameOf("Jean-Paul Mukendi"), "Jean-Paul");
    assert.match(localGreetingReply("morning", "Jean-Paul"), /Jean-Paul/);
  });
});

describe("AI Intent — incomplete messages", () => {
  test("a waiting phrase is detected", () => {
    assert.equal(detectIncompleteMessage("hold on"), "waiting");
    assert.equal(detectIncompleteMessage("I'm asking"), "waiting");
  });

  test("a dangling fragment ending on a bare preposition/article is detected", () => {
    assert.equal(detectIncompleteMessage("is there a supplier that was"), "dangling");
  });

  test("a complete question is never flagged as incomplete", () => {
    assert.equal(detectIncompleteMessage("What is our available cash?"), null);
    assert.equal(detectIncompleteMessage("How much did Luilu collect today?"), null);
  });

  test("incompleteMessageReply gives a topic-aware suggestion when the fragment hints at a module", () => {
    const reply = incompleteMessageReply("dangling", "is there a supplier that was");
    assert.match(reply, /paid|outstanding|overpaid/i);
  });
});

describe("AI Intent — general conversation filler vs. real questions", () => {
  test("filler phrases are detected", () => {
    assert.equal(isGeneralConversationFiller("thanks"), true);
    assert.equal(isGeneralConversationFiller("how are you?"), true);
    assert.equal(isGeneralConversationFiller("ok"), true);
  });

  test("a real business question is never classified as filler, even if short", () => {
    assert.equal(isGeneralConversationFiller("How much cash today?"), false);
    assert.equal(isGeneralConversationFiller("thanks, but how much cash today?"), false); // filler + content -> not pure filler
  });
});

describe("AI Intent — system-help detection", () => {
  test("how-do-I / where-can-I-find questions are detected", () => {
    assert.equal(isSystemHelpQuestion("How do I create a task?"), true);
    assert.equal(isSystemHelpQuestion("Where can I find the audit log?"), true);
    assert.equal(isSystemHelpQuestion("What does the Dashboard do?"), true);
  });

  test("an ordinary data question is never misread as system-help", () => {
    assert.equal(isSystemHelpQuestion("What is our available cash?"), false);
    assert.equal(isSystemHelpQuestion("How much did Ahmed pay?"), false);
  });
});

describe("AI Intent — explicit summary / today-summary triggers", () => {
  test("explicit summary requests are detected", () => {
    assert.equal(isExplicitSummaryRequest("Give me a business summary"), true);
    assert.equal(isExplicitSummaryRequest("How is my business doing?"), true);
    assert.equal(isExplicitSummaryRequest("give me an overview"), true);
  });

  test("today-summary is a narrower, distinct trigger", () => {
    assert.equal(isTodaySummaryRequest("today's summary"), true);
    assert.equal(isTodaySummaryRequest("what happened today"), true);
    assert.equal(isTodaySummaryRequest("Give me a business summary"), false); // handled by the other trigger, not this one
  });

  test("an unrelated question matches neither summary trigger", () => {
    assert.equal(isExplicitSummaryRequest("How much did Luilu collect?"), false);
    assert.equal(isTodaySummaryRequest("How much did Luilu collect?"), false);
  });
});

describe("AI Intent — module keyword detection", () => {
  test("a cash question also pulls in branches (documented coupling)", () => {
    const modules = detectModules("How much cash did we collect today?");
    assert.ok(modules.has("cash"));
    assert.ok(modules.has("branches"));
  });

  test("a supplier question matches suppliers", () => {
    assert.ok(detectModules("Which suppliers are unpaid?").has("suppliers"));
  });

  test("a plain plural noun with nothing else in the message still matches (regression: bare-plural bug)", () => {
    assert.ok(detectModules("What about expenses?").has("expenses"));
    assert.ok(detectModules("Which goals are overdue?").has("goals"));
  });

  test("an unrelated / unrecognized question matches nothing", () => {
    const modules = detectModules("What is the meaning of life?");
    assert.equal(modules.size, 0);
  });

  test("isBalanceQuestion flags balance/owe/outstanding/debt phrasing", () => {
    assert.equal(isBalanceQuestion("What is the outstanding balance?"), true);
    assert.equal(isBalanceQuestion("How much did we collect?"), false);
  });
});

describe("AI Intent — follow-up / referential continuation detection", () => {
  test("canned short follow-ups are detected", () => {
    assert.equal(isLikelyFollowUp("Why?"), true);
    assert.equal(isLikelyFollowUp("And Luilu?"), true);
  });

  test("a fresh, self-contained question is not a follow-up", () => {
    assert.equal(isLikelyFollowUp("How much cash did we collect across every branch this month?"), false);
  });

  test("referential continuation words are detected", () => {
    assert.equal(hasReferentialContinuation("What about their opening balance?"), true);
    assert.equal(hasReferentialContinuation("and their goods dispatched"), true);
    assert.equal(hasReferentialContinuation("How much cash today?"), false);
  });

  test("a trailing bare referential pronoun is detected", () => {
    assert.equal(hasTrailingReferentialPronoun("Where can I see that?"), true);
    assert.equal(hasTrailingReferentialPronoun("How much cash today?"), false);
  });
});

describe("AI Intent — analytics classification", () => {
  test("classifies each local branch correctly", () => {
    assert.equal(classifyIntentForAnalytics("Good morning", new Set(), false), "GREETING");
    assert.equal(classifyIntentForAnalytics("thanks", new Set(), false), "GENERAL_CONVERSATION");
    assert.equal(classifyIntentForAnalytics("How do I create a task?", new Set(), false), "SYSTEM_HELP");
    assert.equal(classifyIntentForAnalytics("Give me a business summary", new Set(), false), "BUSINESS_SUMMARY");
  });

  test("a follow-up with no fresh local match classifies as FOLLOW_UP", () => {
    assert.equal(classifyIntentForAnalytics("Why?", new Set(), true), "FOLLOW_UP");
  });

  test("a matched module maps to its module-specific intent", () => {
    assert.equal(classifyIntentForAnalytics("How much cash?", new Set(["cash"]), false), "FINANCIAL_QUESTION");
    assert.equal(classifyIntentForAnalytics("Supplier balance?", new Set(["suppliers"]), false), "SUPPLIER_QUESTION");
  });

  test("no local match and no module match classifies as UNKNOWN", () => {
    assert.equal(classifyIntentForAnalytics("What is the meaning of life?", new Set(), false), "UNKNOWN");
  });
});

describe("AI Intent — summaryResultToAnswerText", () => {
  test("flattens a successful summary into headed, bulleted text", () => {
    const text = summaryResultToAnswerText({
      ok: true, healthLine: "Business is healthy.",
      sections: [{ heading: "Financial Overview", bullets: ["Cash is strong."] }],
      managementAttention: [], recommendedActions: [],
    }, "Today");
    assert.match(text, /Business Summary — Today/);
    assert.match(text, /Financial Overview/);
    assert.match(text, /Cash is strong\./);
  });

  test("an error result passes the error straight through", () => {
    assert.equal(summaryResultToAnswerText({ ok: false, error: "no data" }), "no data");
  });
});

// ============================================================================
// AI PERIOD
// ============================================================================
const NOW = new Date(Date.UTC(2026, 8, 16)); // 16 September 2026 — fixed reference "today" for determinism (UTC-anchored, matching startOfToday(tz)'s own business-date convention)

describe("AI Period — parseWrittenDate", () => {
  test("ISO date", () => {
    assert.deepEqual(parseWrittenDate("2026-09-01", NOW), { y: 2026, m0: 8, d: 1 });
  });

  test("DD/MM/YYYY (this app's own convention, never MM/DD)", () => {
    // 01/09/2026 must mean 1 September, not 9 January — the ambiguous case this convention exists to resolve.
    assert.deepEqual(parseWrittenDate("01/09/2026", NOW), { y: 2026, m0: 8, d: 1 });
  });

  test("'1st September 2026' / 'September 1, 2026'", () => {
    assert.deepEqual(parseWrittenDate("1st September 2026", NOW), { y: 2026, m0: 8, d: 1 });
    assert.deepEqual(parseWrittenDate("September 1, 2026", NOW), { y: 2026, m0: 8, d: 1 });
  });

  test("bare '1 September' (no year) infers the most recent occurrence, never a future date", () => {
    const r = parseWrittenDate("1 September", NOW);
    assert.equal(r?.m0, 8);
    assert.equal(r?.d, 1);
    assert.equal(r?.y, 2026); // 1 Sept 2026 is today-or-earlier relative to NOW (16 Sept 2026)
  });

  test("bare month/day where the month hasn't happened yet this year rolls back a year", () => {
    const r = parseWrittenDate("25 December", NOW); // Dec 2026 is still in the future relative to 16 Sept 2026
    assert.equal(r?.y, 2025);
  });

  test("unrecognizable/invalid text returns null, never a guess", () => {
    assert.equal(parseWrittenDate("not a date at all", NOW), null);
    assert.equal(parseWrittenDate("", NOW), null);
  });
});

describe("AI Period — resolvePeriodPhrase", () => {
  test("relative day words", () => {
    assert.equal(resolvePeriodPhrase("yesterday", NOW)?.preset, "yesterday");
    assert.equal(resolvePeriodPhrase("today", NOW)?.preset, "today");
  });

  test("relative week/month/year phrases", () => {
    assert.equal(resolvePeriodPhrase("last week", NOW)?.label, "Last Week");
    assert.equal(resolvePeriodPhrase("this week", NOW)?.preset, "week");
    assert.equal(resolvePeriodPhrase("last month", NOW)?.preset, "lastMonth");
    assert.equal(resolvePeriodPhrase("this month", NOW)?.preset, "month");
    assert.equal(resolvePeriodPhrase("this year", NOW)?.preset, "year");
  });

  test("a bare month name resolves to that whole calendar month", () => {
    const r = resolvePeriodPhrase("show me August", NOW);
    assert.equal(r?.label, "August 2026");
  });

  test("a weekday name resolves to a single day", () => {
    const r = resolvePeriodPhrase("Monday", NOW);
    assert.ok(r);
    assert.equal(r!.customFrom, r!.customTo); // a single day range
  });

  test("an explicit date range ('between X and Y')", () => {
    const r = resolvePeriodPhrase("between 2026-08-01 and 2026-08-10", NOW);
    assert.equal(r?.customFrom, "2026-08-01");
    assert.equal(r?.customTo, "2026-08-10");
  });

  test("text with no recognizable period phrase returns null (never a silent 'today')", () => {
    assert.equal(resolvePeriodPhrase("How is business going?", NOW), null);
  });

  test("an ambiguous/ungrounded fragment like a bare 'to' sentence does not misfire into a false range", () => {
    assert.equal(resolvePeriodPhrase("payment to congo trading", NOW), null);
  });
});

describe("AI Period — resolveComparisonPeriods", () => {
  test("'compare X and Y' resolves both sides", () => {
    const c = resolveComparisonPeriods("compare July and August", NOW);
    assert.ok(c);
    assert.equal(c!.a.label, "July 2026");
    assert.equal(c!.b.label, "August 2026");
  });

  test("'X vs Y' resolves both sides", () => {
    const c = resolveComparisonPeriods("this month vs last month", NOW);
    assert.ok(c);
    assert.equal(c!.a.preset, "month");
    assert.equal(c!.b.preset, "lastMonth");
  });

  test("an ordinary sentence with 'and' but no two resolvable periods returns null", () => {
    assert.equal(resolveComparisonPeriods("suppliers and branches", NOW), null);
  });
});

// ============================================================================
// AI CONVERSATION CONTEXT
// ============================================================================
describe("AI Conversation Context — resolveSectionsAndPeriod", () => {
  test("a fresh, self-contained question with a module match RESETs scope to just that module", () => {
    const d = resolveSectionsAndPeriod({ matchedModules: new Set(["suppliers"]), explicitPeriod: null, wasFollowUp: false });
    assert.deepEqual(d.sections, ["suppliers"]);
    assert.equal(d.sectionAction, "RESET");
  });

  test("no signal at all fetches everything authorized (sections undefined)", () => {
    const d = resolveSectionsAndPeriod({ matchedModules: new Set(), explicitPeriod: null, wasFollowUp: false });
    assert.equal(d.sections, undefined);
  });

  test("a follow-up that overlaps with the inherited topic ADDs/KEEPs, never resets", () => {
    const d = resolveSectionsAndPeriod({
      matchedModules: new Set(["branches"]), explicitPeriod: null, wasFollowUp: true, lastModules: ["branches", "cash"],
    });
    assert.equal(d.sectionAction, "KEEP");
    assert.deepEqual(new Set(d.sections), new Set(["branches", "cash"]));
  });

  test("a genuine topic switch on a follow-up (no overlap with inherited) RESETs", () => {
    const d = resolveSectionsAndPeriod({
      matchedModules: new Set(["expenses"]), explicitPeriod: null, wasFollowUp: true, lastModules: ["suppliers"],
    });
    assert.equal(d.sectionAction, "RESET");
    assert.deepEqual(d.sections, ["expenses"]);
  });

  test("no explicit period on a follow-up KEEPs the inherited (sticky) period", () => {
    const d = resolveSectionsAndPeriod({ matchedModules: new Set(), explicitPeriod: null, wasFollowUp: true, lastPreset: "lastMonth" });
    assert.equal(d.periodAction, "KEEP");
    assert.equal(d.preset, "lastMonth");
  });

  test("an explicit period phrase always CHANGEs the period", () => {
    const d = resolveSectionsAndPeriod({
      matchedModules: new Set(), explicitPeriod: { preset: "yesterday", label: "Yesterday" }, wasFollowUp: false,
    });
    assert.equal(d.periodAction, "CHANGE");
    assert.equal(d.preset, "yesterday");
  });

  test("isSectionKey correctly validates the real section-key set (including customers)", () => {
    assert.equal(isSectionKey("customers"), true);
    assert.equal(isSectionKey("suppliers"), true);
    assert.equal(isSectionKey("not-a-real-section"), false);
  });
});

describe("AI Conversation Context — resolveEntityScope (branch/supplier)", () => {
  const candidates = {
    branches: [{ id: "b1", name: "Luilu 1" }, { id: "b2", name: "Lupundu" }],
    suppliers: [{ name: "Congo Trading" }],
    customers: [] as { id?: string; name: string }[],
    declarers: [] as { id?: string; name: string }[],
  };

  test("a named branch matches and CHANGEs scope", () => {
    const { scope, action } = resolveEntityScope({ question: "How much did Luilu collect?", candidates, wasFollowUp: false });
    assert.equal(scope.branch.length, 1);
    assert.equal(scope.branch[0].name, "Luilu 1");
    assert.equal(action, "CHANGE");
  });

  test("a named supplier matches and CHANGEs scope", () => {
    const { scope, action } = resolveEntityScope({ question: "How much do we owe Congo Trading?", candidates, wasFollowUp: false });
    assert.equal(scope.supplier.length, 1);
    assert.equal(action, "CHANGE");
  });

  test("a follow-up with no new name inherits the last scope (KEEP)", () => {
    const lastScope = { branch: [{ id: "b1", name: "Luilu 1" }], supplier: [], customer: [], declarer: [] };
    const { scope, action } = resolveEntityScope({ question: "What about their opening balance?", candidates, lastScope, wasFollowUp: true });
    assert.equal(action, "KEEP");
    assert.deepEqual(scope, lastScope);
  });

  test("no name matched, not a follow-up, resets to empty scope", () => {
    const { scope, action } = resolveEntityScope({ question: "How are the branches performing?", candidates, wasFollowUp: false });
    assert.deepEqual(scope, EMPTY_ENTITY_SCOPE);
    assert.equal(action, "RESET");
  });
});

describe("AI Conversation Context — entityScopeHint", () => {
  test("an empty scope produces no hint", () => {
    assert.equal(entityScopeHint(EMPTY_ENTITY_SCOPE), null);
  });

  test("a single matched entity produces a plain, unambiguous hint", () => {
    const hint = entityScopeHint({ branch: [{ name: "Luilu 1" }], supplier: [], customer: [], declarer: [] });
    assert.match(hint!, /Luilu 1/);
    assert.doesNotMatch(hint!, /AMBIGUOUS/);
  });

  test("two matches of the same entity type produce an explicit ambiguity warning", () => {
    const hint = entityScopeHint({ branch: [], supplier: [], customer: [{ name: "Ahmed Ali" }, { name: "Ahmed Traders" }], declarer: [] });
    assert.match(hint!, /AMBIGUOUS/);
  });
});

// ============================================================================
// AI DATA QUALITY
// ============================================================================
function baseContext(overrides: Partial<BusinessContext> = {}): BusinessContext {
  return {
    periodLabel: "Today", from: new Date(2026, 8, 16).toISOString(), to: new Date(2026, 8, 17).toISOString(),
    scope: { allBranches: true, branchCount: 1 },
    cash: null, branches: null, suppliers: null, customers: null, declarers: null, goodsSettlements: null,
    inventory: null, expenses: null, tasks: null, goals: null,
    managementSuggestions: [], historicalBalance: null,
    ...overrides,
  };
}

describe("AI Data Quality — missing vs. zero", () => {
  test("a branch with an approved report and a genuine zero is not flagged (missing != zero, in reverse)", () => {
    const ctx = baseContext({
      branches: {
        rows: [{ name: "Kinshasa", branchId: "b1", revenueCdf: 0, revenueUsd: 0, performanceScore: 50, trendPct: 0, reportsSubmitted: 1, lastReportStatus: "approved", cashOpeningCdf: 0, cashOpeningUsd: 0, cashCurrentCdf: 0, cashCurrentUsd: 0, goodsOpeningCdf: 0, goodsOpeningUsd: 0, goodsDispatchedCdf: 0, goodsDispatchedUsd: 0, goodsPaidCdf: 0, goodsPaidUsd: 0, goodsOutstandingCdf: 0, goodsOutstandingUsd: 0, goodsOpeningRecordExists: false, badges: [] }],
        bestName: null, worstName: null, zeroActivityBranchNames: ["Kinshasa"], missingReportsCount: 0, totalBranches: 1, figuresNote: "",
      },
    });
    const result = assessDataQuality(ctx);
    assert.equal(result.issues.some((i) => i.category === "suspicious_zero"), false); // no opening balance recorded, so not "suspicious"
  });

  test("a branch with no report at all is flagged missing_report, never silently read as zero", () => {
    const ctx = baseContext({
      branches: {
        rows: [{ name: "Kolwezi", branchId: "b2", revenueCdf: 0, revenueUsd: 0, performanceScore: 0, trendPct: 0, reportsSubmitted: 0, lastReportStatus: "missing", cashOpeningCdf: 0, cashOpeningUsd: 0, cashCurrentCdf: 0, cashCurrentUsd: 0, goodsOpeningCdf: 0, goodsOpeningUsd: 0, goodsDispatchedCdf: 0, goodsDispatchedUsd: 0, goodsPaidCdf: 0, goodsPaidUsd: 0, goodsOutstandingCdf: 0, goodsOutstandingUsd: 0, goodsOpeningRecordExists: false, badges: [] }],
        bestName: null, worstName: null, zeroActivityBranchNames: [], missingReportsCount: 1, totalBranches: 1, figuresNote: "",
      },
    });
    const result = assessDataQuality(ctx);
    const missing = result.issues.find((i) => i.category === "missing_report");
    assert.ok(missing, "expected a missing_report issue");
    assert.match(missing!.message, /not confirmed zero/);
  });
});

describe("AI Data Quality — partial branch coverage", () => {
  test("some but not all authorized branches reporting yields a partial_data issue and overallStatus 'partial'", () => {
    const row = (name: string, status: string) => ({ name, branchId: name, revenueCdf: 0, revenueUsd: 0, performanceScore: 0, trendPct: 0, reportsSubmitted: status === "approved" ? 1 : 0, lastReportStatus: status, cashOpeningCdf: 0, cashOpeningUsd: 0, cashCurrentCdf: 0, cashCurrentUsd: 0, goodsOpeningCdf: 0, goodsOpeningUsd: 0, goodsDispatchedCdf: 0, goodsDispatchedUsd: 0, goodsPaidCdf: 0, goodsPaidUsd: 0, goodsOutstandingCdf: 0, goodsOutstandingUsd: 0, goodsOpeningRecordExists: false, badges: [] as ("best" | "attention" | "improved")[] });
    const ctx = baseContext({
      branches: { rows: [row("A", "approved"), row("B", "missing")], bestName: "A", worstName: null, zeroActivityBranchNames: [], missingReportsCount: 1, totalBranches: 2, figuresNote: "" },
    });
    const result = assessDataQuality(ctx);
    assert.equal(result.issues.some((i) => i.category === "partial_data"), true);
    assert.equal(result.overallStatus, "partial");
  });
});

describe("AI Data Quality — sign-convention warnings", () => {
  test("a positive supplier balance (an overpayment) is flagged, worded correctly", () => {
    const ctx = baseContext({
      suppliers: { totalSuppliers: 1, paidCount: 1, partialCount: 0, unpaidCount: 0, totalOutstandingCdf: 0, totalOutstandingUsd: 0, topBalances: [{ name: "Congo Trading", balanceCdf: 50000, balanceUsd: 0, status: "paid" }], paymentsThisPeriodCdf: 0, paymentsThisPeriodUsd: 0, paymentsThisPeriodCount: 0 },
    });
    const result = assessDataQuality(ctx);
    const overpay = result.issues.find((i) => i.category === "overpayment");
    assert.ok(overpay);
    assert.match(overpay!.message, /supplier owes Faraj/);
  });
});

describe("AI Data Quality — stale / in-progress periods", () => {
  test("an invalid range (from >= to) is a critical date_issue", () => {
    const issues = checkPeriodQuality({ periodLabel: "Bad Range", from: new Date(2026, 8, 20).toISOString(), to: new Date(2026, 8, 19).toISOString() }, new Date(2026, 8, 16));
    assert.equal(issues[0].severity, "critical");
    assert.equal(issues[0].category, "date_issue");
  });

  test("a period still in progress relative to 'now' is flagged info, not an error", () => {
    const issues = checkPeriodQuality({ periodLabel: "This Month", from: new Date(2026, 8, 1).toISOString(), to: new Date(2026, 9, 1).toISOString() }, new Date(2026, 8, 16));
    assert.equal(issues.length, 1);
    assert.equal(issues[0].severity, "info");
  });

  test("a wholly past, fully-resolved period produces no date-quality issue", () => {
    const issues = checkPeriodQuality({ periodLabel: "Last Month", from: new Date(2026, 7, 1).toISOString(), to: new Date(2026, 8, 1).toISOString() }, new Date(2026, 8, 16));
    assert.equal(issues.length, 0);
  });
});

describe("AI Data Quality — internal contradictions", () => {
  test("an 'approved' branch report with 0 submitted reports is a critical contradiction", () => {
    const ctx = baseContext({
      branches: {
        rows: [{ name: "Kinshasa", branchId: "b1", revenueCdf: 100, revenueUsd: 0, performanceScore: 50, trendPct: 0, reportsSubmitted: 0, lastReportStatus: "approved", cashOpeningCdf: 0, cashOpeningUsd: 0, cashCurrentCdf: 0, cashCurrentUsd: 0, goodsOpeningCdf: 0, goodsOpeningUsd: 0, goodsDispatchedCdf: 0, goodsDispatchedUsd: 0, goodsPaidCdf: 0, goodsPaidUsd: 0, goodsOutstandingCdf: 0, goodsOutstandingUsd: 0, goodsOpeningRecordExists: false, badges: [] }],
        bestName: "Kinshasa", worstName: null, zeroActivityBranchNames: [], missingReportsCount: 0, totalBranches: 1, figuresNote: "",
      },
    });
    const result = assessDataQuality(ctx);
    assert.equal(result.overallStatus, "inconsistent");
    assert.equal(result.issues.some((i) => i.category === "inconsistent_data" && i.severity === "critical"), true);
  });
});

describe("AI Data Quality — clean data", () => {
  test("fully clean, consistent, complete data produces zero issues and overallStatus 'reliable'", () => {
    const ctx = baseContext({
      suppliers: { totalSuppliers: 1, paidCount: 1, partialCount: 0, unpaidCount: 0, totalOutstandingCdf: 0, totalOutstandingUsd: 0, topBalances: [{ name: "Congo Trading", balanceCdf: 0, balanceUsd: 0, status: "paid" }], paymentsThisPeriodCdf: 0, paymentsThisPeriodUsd: 0, paymentsThisPeriodCount: 0 },
      from: new Date(2026, 7, 1).toISOString(), to: new Date(2026, 8, 1).toISOString(),
    });
    const result = assessDataQuality(ctx, undefined, new Date(2026, 8, 16));
    assert.deepEqual(result.issues, [] as DataQualityIssue[]);
    assert.equal(result.overallStatus, "reliable");
  });

  test("dataQualityPromptSection renders null for a clean result, never an empty section", () => {
    const ctx = baseContext({ from: new Date(2026, 7, 1).toISOString(), to: new Date(2026, 8, 1).toISOString() });
    const result = assessDataQuality(ctx, undefined, new Date(2026, 8, 16));
    assert.equal(dataQualityPromptSection(result), null);
  });

  test("dataQualityPromptSection renders a labeled section when issues exist", () => {
    const ctx = baseContext(); // "Today" period, still in progress relative to itself -> 1 info issue
    // `now` pinned to a fixed instant inside the fixture's own from/to window (2026-09-17 "Fix
    // pre-existing timezone-dependent test failure") — every sibling test of checkPeriodQuality in
    // this file already does this (see "AI Data Quality — stale / in-progress periods" below); this
    // was the one call site that didn't, so it silently fell back to assessDataQuality's own
    // `now: Date = new Date()` default — the REAL wall clock. baseContext()'s from/to are
    // themselves built via new Date(2026, 8, 16)/new Date(2026, 8, 17) (local-getter construction,
    // so their actual UTC instant shifts with the machine's ambient timezone), while the real clock
    // does not shift with ambient TZ at all — once real time passed those hardcoded instants, the
    // test's "still in progress" issue stopped firing (an empty issues array), so
    // dataQualityPromptSection returned null and `assert.match(section!, ...)` threw a
    // "string required, got null" error instead of a real assertion failure — and, right at that
    // boundary, WHETHER it still fired became a race against however many hours the ambient TZ
    // happened to shift the fixture's own instant by. Pinning `now` here removes the real-clock
    // dependency entirely; see the dedicated ambient-timezone-invariance suite below for the
    // underlying function's own genuine (and already-correct) TZ independence.
    const result = assessDataQuality(ctx, undefined, new Date(2026, 8, 16, 12));
    const section = dataQualityPromptSection(result);
    assert.match(section!, /^DATA QUALITY STATUS:/);
  });
});

describe("AI Data Quality — checkPeriodQuality/dataQualityPromptSection are ambient-process-timezone-independent (2026-09-17 'Fix pre-existing timezone-dependent test failure')", () => {
  // checkPeriodQuality/assessDataQuality were never actually buggy: every date comparison inside
  // them is a plain `.getTime()` (epoch millisecond) comparison, which is inherently invariant to
  // whatever timezone the executing Node process happens to be in — the same reasoning
  // tests/dateTime.test.ts's own "D. Browser vs Server" section already established for
  // lib/timezone.ts. This suite proves that invariance directly, using explicit fixed UTC instants
  // (never local-getter Date construction, which is the part that actually varies with ambient TZ)
  // for from/to/now, run under several different ambient process timezones — not just checking
  // that two arbitrarily-chosen zones happen to agree.
  const originalTz = process.env.TZ;
  const ZONES = ["UTC", "America/New_York", "Africa/Lubumbashi", "Asia/Tokyo", "Pacific/Auckland"];
  const FROM_ISO = "2026-09-16T00:00:00.000Z";
  const TO_ISO = "2026-09-17T00:00:00.000Z";
  const NOW = new Date("2026-09-16T12:00:00.000Z"); // fixed mid-period instant, unambiguously before TO_ISO

  test("the 'still in progress' issue is byte-identical across every ambient process timezone", () => {
    const results: DataQualityIssue[][] = [];
    for (const tz of ZONES) {
      process.env.TZ = tz;
      results.push(checkPeriodQuality({ periodLabel: "Today", from: FROM_ISO, to: TO_ISO }, NOW));
    }
    process.env.TZ = originalTz;
    for (const r of results) {
      assert.equal(r.length, 1, "expected exactly one date_issue");
      assert.equal(r[0].severity, "info");
      assert.equal(r[0].category, "date_issue");
      assert.equal(r[0].message, results[0][0].message);
    }
  });

  test("dataQualityPromptSection renders the same labeled section across every ambient process timezone, for a fixed 'now'", () => {
    const sections: (string | null)[] = [];
    for (const tz of ZONES) {
      process.env.TZ = tz;
      const ctx = baseContext({ from: FROM_ISO, to: TO_ISO });
      const result = assessDataQuality(ctx, undefined, NOW);
      sections.push(dataQualityPromptSection(result));
    }
    process.env.TZ = originalTz;
    for (const s of sections) {
      assert.notEqual(s, null, "a period genuinely still in progress relative to a fixed 'now' must always render a section, regardless of ambient TZ");
      assert.match(s!, /^DATA QUALITY STATUS:/);
      assert.equal(s, sections[0]);
    }
  });
});

// ============================================================================
// AI KNOWLEDGE
// ============================================================================
describe("AI Knowledge base", () => {
  test("findModuleKnowledge resolves a real module by key", () => {
    assert.equal(findModuleKnowledge("finance")?.name, "Finance and Cash Management");
    assert.equal(findModuleKnowledge("not-a-real-module"), undefined);
  });

  test("searchModuleKnowledge matches on alias substrings", () => {
    const matches = searchModuleKnowledge("Which suppliers are unpaid?");
    assert.ok(matches.some((m) => m.key === "suppliers"));
  });

  test("renderKnowledgeForPrompt includes purpose/actions/business rules, never invents content", () => {
    const finance = findModuleKnowledge("finance")!;
    const text = renderKnowledgeForPrompt([finance]);
    assert.match(text, /Module: Finance and Cash Management/);
    assert.match(text, /Purpose:/);
    assert.match(text, /Business rules:/);
  });

  test("SECTION_TO_KNOWLEDGE_KEYS covers every real SectionKey used elsewhere", () => {
    for (const key of ["cash", "branches", "suppliers", "customers", "declarers", "goodsSettlements", "inventory", "expenses", "tasks", "goals"] as const) {
      assert.ok(SECTION_TO_KNOWLEDGE_KEYS[key], `missing bridge entry for ${key}`);
    }
  });

  test("every knowledge entry's related modules actually resolve to a real module", () => {
    for (const m of MODULE_KNOWLEDGE) {
      for (const relatedKey of m.relatedModules) {
        assert.ok(findModuleKnowledge(relatedKey), `${m.key} references unknown related module ${relatedKey}`);
      }
    }
  });
});
