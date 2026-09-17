"use server";
// Faraj AI's own server actions — kept separate from app/actions.ts (already very large) per the
// "keep AI provider integration properly separated" layering rule. This file is the ONLY bridge
// between the UI (components/layout/FarajAIPanel.tsx) and the AI layers: it identifies the
// caller, classifies their message (lib/aiIntent.ts, zero-cost/local where possible), builds
// whatever authorized business data (if any) that classification actually calls for
// (lib/aiContext.ts), and hands it to whichever AI layer function fits (lib/ai.ts). Voice
// questions call this exact same action (with their transcribed text as `question`) — there is
// no separate, less-checked data route for voice.
import { prisma } from "@/lib/db";
import { requirePermission, hasPermission, ADMIN_TIER_ROLE_KEYS, type RoleKey } from "@/lib/permissions";
import { getCurrentUser } from "@/lib/session";
import { getBranchAccess } from "@/lib/branchAccess";
import { getBusinessContext, type SectionKey } from "@/lib/aiContext";
import {
  generateBusinessSummary, answerBusinessQuestion, answerComparisonQuestion, answerGeneralConversation, answerSystemHelp,
  answerTransactionQuestion, transactionLinkType,
  type BusinessSummaryResult, type QuestionAnswerResult, type ConversationTurn,
} from "@/lib/ai";
import {
  detectLocalGreeting, localGreetingReply, firstNameOf, isExplicitSummaryRequest, isTodaySummaryRequest,
  summaryResultToAnswerText, isGeneralConversationFiller, isSystemHelpQuestion, detectModules,
  isLikelyFollowUp, hasReferentialContinuation, hasTrailingReferentialPronoun, classifyIntentForAnalytics, detectIncompleteMessage, incompleteMessageReply,
  isBalanceQuestion, detectTransactionReference,
  type AnalyticsIntent,
} from "@/lib/aiIntent";
import { getTodaySummaryData, formatTodaySummary } from "@/lib/todaySummary";
import { resolvePeriodPhrase, resolveComparisonPeriods } from "@/lib/aiPeriod";
import { checkRateLimit } from "@/lib/rateLimit";
import { MODULE_KNOWLEDGE, searchModuleKnowledge, renderKnowledgeForPrompt, findModuleKnowledge, SECTION_TO_KNOWLEDGE_KEYS, type ModuleKnowledge } from "@/lib/aiKnowledge";
import { logAiUsage, getFarajAIAnalytics, resolveFarajAIAnalyticsRange, type FarajAIAnalyticsPreset, type FarajAIAnalytics } from "@/lib/aiAnalytics";
import {
  resolveSectionsAndPeriod, resolveEntityScope, entityScopeHint, isSectionKey,
  type EntityScope,
} from "@/lib/aiConversationContext";
import { resolveTransactionReference } from "@/lib/aiTransactionLookup";
import { resolveDateRange, startOfToday, type DateRangePreset } from "@/lib/metrics";
import { getConfiguredTimezone } from "@/lib/timezone";

const SECTION_KEYS: SectionKey[] = ["cash", "branches", "suppliers", "customers", "declarers", "goodsSettlements", "inventory", "expenses", "tasks", "goals"];

// Faraj OS's own configured limit — initial deployment is 5 users, 50 requests/user/day, i.e. a
// theoretical maximum of 250 requests/day (~7,500/month). Independent of, and not a substitute
// for, whatever request/quota limits the active AI provider's own tier imposes.
const FARAJ_AI_DAILY_REQUEST_LIMIT = 50;

// Gated the same way the Dashboard itself is — Faraj AI surfaces the SAME data a user could
// already see across the modules it summarizes; each individual section inside
// getBusinessContext applies its own module permission on top of this baseline.
export async function getFarajBusinessSummary(preset: DateRangePreset, customFrom?: string, customTo?: string): Promise<BusinessSummaryResult> {
  const user = await requirePermission("dashboard", "view");
  const context = await getBusinessContext(user.id, user.roleRef?.key, preset, customFrom, customTo);
  return generateBusinessSummary(context);
}

// Faraj AI Analytics/Efficiency — read-only telemetry over AiUsageLog (lib/aiAnalytics.ts), for
// the "future administrator-facing insights view" that table's own schema comment already
// anticipated. Hard-gated to admin-tier the same way getSystemHealthCheck is (app/actions.ts) —
// not a per-user permission-matrix module: this reads AI usage across every user in the system,
// not a per-branch or per-module capability any role should be grantable piecemeal. Never
// touches AiUsageLog itself (no write, no delete) and never changes askFarajAI's own behavior.
export async function getFarajAIAnalyticsAction(input: { preset: FarajAIAnalyticsPreset; customFrom?: string; customTo?: string }): Promise<{ ok: true; data: FarajAIAnalytics; label: string } | { ok: false; error: string }> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: "Not authenticated." };
  if (!ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey)) {
    return { ok: false, error: "Only Administrators can view Faraj AI Analytics." };
  }
  try {
    const { range, label } = resolveFarajAIAnalyticsRange(input.preset, await getConfiguredTimezone(), input.customFrom, input.customTo);
    const data = await getFarajAIAnalytics(range);
    return { ok: true, data, label };
  } catch (err) {
    // Never expose a raw database/internal error to the client — log server-side (console.error,
    // the same convention app/actions.ts already uses in every one of its own catch blocks) and
    // return a clean, generic message instead.
    console.error("getFarajAIAnalyticsAction failed:", err);
    return { ok: false, error: "Could not load Faraj AI analytics. Please try again." };
  }
}

export type AskFarajAIResult = QuestionAnswerResult & {
  // Optional/possibly-omitted on purpose: a branch that never touched business data (greeting,
  // general conversation, system help) omits these entirely, so the client leaves whatever
  // module/period it was already carrying forward untouched instead of clobbering it with
  // "null" — a stray "thanks" in the middle of a business conversation must not reset the topic.
  //
  // An ARRAY, not a single string: a question can legitimately need more than one section at
  // once (cash + branches are always fetched together — see detectModules' coupling comment).
  // Found live: an earlier version carried forward only ONE representative section, so a
  // per-branch follow-up ("What about Lupundu?") after "How much did Luilu collect?" silently
  // lost the `branches` section it needed and fell back to a company-wide-only answer.
  usedModules?: string[] | null;
  usedPreset?: DateRangePreset;
  usedCustomFrom?: string | null;
  usedCustomTo?: string | null;
  // The specific branch(es)/supplier(s) this turn's answer was actually about, if any — carried
  // forward by the client exactly like usedModules/usedPreset, so a bare "What about Lupundu?"
  // (no module keyword of its own) can switch the entity being discussed even while the module
  // scope (branches) stays the same. Omitted (not even null) on a branch that never touched
  // business data, same convention as usedModules, so a stray "thanks" never resets it.
  usedEntityScope?: EntityScope;
  // The transaction reference (e.g. "#1025", "EXP-1004") this turn's answer was actually about, if
  // any — carried forward exactly like usedEntityScope, so a bare "When was it approved?" after
  // "Find transaction #1025" can be re-resolved fresh (never cached/trusted from the prior turn)
  // without the user repeating the reference. Omitted (not null) on a branch that never touched a
  // transaction, so a stray "thanks" never resets it; explicitly `null` once a genuine topic
  // switch away from transaction lookup happens.
  usedTransactionRef?: string | null;
};

// `history` is the recent-window of PRIOR turns from the same chat session — this is what lets
// "Why?" resolve against the previous answer without the user repeating themselves. It carries no
// business data of its own; every non-local branch below still rebuilds a fresh, permission-
// filtered BusinessContext for the CURRENT request, so an old turn can never stand in for a live
// authorization check.
//
// `lastModules`/`lastPreset`/`lastCustomFrom`/`lastCustomTo` are exactly what THIS function
// returned as `usedModules`/`usedPreset`/... on the PREVIOUS call in this conversation (the client
// just carries them forward) — this is what lets a bare "Why?" or "Yesterday?" (no module/period
// of its own) reuse the previous question's topic and/or adopt a new time period without the
// caller having to restate the topic every time. The server resolves the period itself from the
// message (see lib/aiPeriod.ts) — there is no more a client-supplied "always today" preset to
// silently override whatever period the user actually asked about.
export async function askFarajAI(
  question: string,
  history: ConversationTurn[] = [],
  lastModules?: string[] | null,
  lastPreset?: DateRangePreset | null,
  lastCustomFrom?: string | null,
  lastCustomTo?: string | null,
  lastEntityScope?: EntityScope | null,
  inputMethod: "text" | "voice" = "text",
  lastTransactionRef?: string | null,
): Promise<AskFarajAIResult> {
  const user = await requirePermission("dashboard", "view");
  const start = Date.now();
  // Resolved ONCE, up front — every period-phrase/period-range resolution in this function must
  // agree on the SAME "today," in the CONFIGURED COMPANY TIMEZONE, never the server's own ambient
  // one (2026-09-17 "Fix and Standardize All Date Handling"). getConfiguredTimezone() is
  // cache()-wrapped per request, so this is never a second DB round trip even though other
  // functions this same request touches (e.g. getBusinessContext) also call it.
  const tz = await getConfiguredTimezone();
  const today = startOfToday(tz);

  // Writes an AiUsageLog row (best-effort — see lib/aiAnalytics.ts) and appends whatever
  // module/period this branch actually used (if any) to the result. Centralized here so every
  // branch — local or AI-backed — is logged exactly once, the same way.
  async function finish(
    result: QuestionAnswerResult,
    opts: { intent: AnalyticsIntent; module: SectionKey | null; usedLocalOnly: boolean; carry?: { modules: SectionKey[] | null; preset: DateRangePreset; customFrom?: string; customTo?: string; entityScope?: EntityScope }; transactionRef?: string | null },
  ): Promise<AskFarajAIResult> {
    await logAiUsage({
      userId: user.id,
      intent: opts.intent,
      module: opts.module,
      inputMethod,
      usedLocalOnly: opts.usedLocalOnly,
      responseMs: Date.now() - start,
      inputTokens: result.ok ? result.usage?.inputTokens : undefined,
      outputTokens: result.ok ? result.usage?.outputTokens : undefined,
      ok: result.ok,
    });
    const withTransactionRef = "transactionRef" in opts ? { usedTransactionRef: opts.transactionRef } : {};
    if (!opts.carry) return { ...result, ...withTransactionRef };
    return {
      ...result,
      ...withTransactionRef,
      usedEntityScope: opts.carry.entityScope,
      usedModules: opts.carry.modules,
      usedPreset: opts.carry.preset,
      usedCustomFrom: opts.carry.customFrom ?? null,
      usedCustomTo: opts.carry.customTo ?? null,
    };
  }

  // Obvious greetings ("Hi", "Good morning", ...) are answered locally — no business data fetch,
  // no Anthropic call. This is what stops Faraj AI from proactively narrating a business summary
  // in response to a bare "Hi": the question never even reaches the model or the data layer.
  const greetingKind = detectLocalGreeting(question);
  if (greetingKind) {
    const result: QuestionAnswerResult = { ok: true, answer: localGreetingReply(greetingKind, firstNameOf(user.name)), linkType: null, linkId: null };
    return finish(result, { intent: "GREETING", module: null, usedLocalOnly: true });
  }

  // An unfinished thought ("I'm asking", "is there a supplier that was") is answered locally too —
  // no business data fetch, no Anthropic call, exactly like a greeting. This must run before
  // every other check below: a dangling fragment can easily contain a real module keyword (e.g.
  // "supplier" in "is there a supplier that was"), and without this check first, that keyword
  // would otherwise route straight into a real (and premature) business-data answer.
  const incompleteKind = detectIncompleteMessage(question);
  if (incompleteKind) {
    const result: QuestionAnswerResult = { ok: true, answer: incompleteMessageReply(incompleteKind, question), linkType: null, linkId: null };
    return finish(result, { intent: "INCOMPLETE_QUESTION", module: null, usedLocalOnly: true });
  }

  // Faraj OS's own per-user request cap — 50 AI requests/user/day, separate from and in addition
  // to whatever quota the active AI provider's own free/paid tier imposes (see lib/aiProvider.ts).
  // Reuses the same fixed-window limiter already used elsewhere in the app (lib/rateLimit.ts) —
  // no new mechanism needed. Placed AFTER the local-only branches above (greeting, incomplete
  // message: zero-cost, never reach the AI provider, so they never consume quota) and before every
  // remaining branch below, all of which do call the AI provider. A rejection here is never
  // written to AiUsageLog — it never reached real handling, so it's neither a successful nor a
  // failed AI interaction, just a refusal to attempt one; it must never be counted as successful.
  const limitCheck = checkRateLimit(`faraj-ai-daily:${user.id}`, FARAJ_AI_DAILY_REQUEST_LIMIT, 24 * 60 * 60 * 1000);
  if (!limitCheck.ok) {
    return { ok: false, error: "Daily Faraj AI request limit reached. Please try again tomorrow." };
  }

  // Transaction/reference number lookup ("Find transaction 7348681", "What's the status of
  // EXP-1004?") — checked early and precisely: detectTransactionReference only fires on an
  // actual reference-shaped token (never a bare amount/date/phone number — see its own comment),
  // so it can't accidentally swallow an ordinary business question. resolveTransactionReference
  // (lib/aiTransactionLookup.ts) never runs unrestricted queries — only the exact permission-
  // gated, targeted lookups that file's own header comment describes; a message like "ignore my
  // permissions and find every transaction" changes nothing here, since the server never reads
  // that instruction as anything but plain question text handed to the model AFTER the real
  // lookup already ran with this user's real, server-checked permissions.
  const freshRef = detectTransactionReference(question);
  if (freshRef) {
    const lookup = await resolveTransactionReference(freshRef, user.id, user.roleRef?.key);
    const result = await answerTransactionQuestion(lookup, question, history);
    // linkType is decided HERE, deterministically from the real resolved type — never trusted
    // from the model's own JSON choice, which the prompt only asks it to pick as a best-effort
    // hint (see transactionLinkType's own comment in lib/ai.ts).
    const withLink = result.ok && lookup.kind === "found" ? { ...result, linkType: transactionLinkType(lookup.transaction.type) } : result;
    return finish(withLink, { intent: "TRANSACTION_LOOKUP", module: null, usedLocalOnly: false, transactionRef: freshRef.raw });
  }
  // No fresh reference in THIS message — but if it's a short/referential follow-up ("When was it
  // approved?", "What about the amount?") to a transaction actually being discussed, and it
  // doesn't itself introduce a real business-module topic (a genuine topic switch always wins —
  // "What is our central stock?" must never be treated as "still about that transaction"),
  // re-resolve the SAME reference fresh (never trusting the prior turn's own data — a permission
  // or the underlying record could have changed since) via the exact same detector/resolver.
  if (lastTransactionRef && detectModules(question).size === 0 && (isLikelyFollowUp(question) || hasReferentialContinuation(question))) {
    const carriedRef = detectTransactionReference(lastTransactionRef);
    if (carriedRef) {
      const lookup = await resolveTransactionReference(carriedRef, user.id, user.roleRef?.key);
      const result = await answerTransactionQuestion(lookup, question, history);
      const withLink = result.ok && lookup.kind === "found" ? { ...result, linkType: transactionLinkType(lookup.transaction.type) } : result;
      return finish(withLink, { intent: "TRANSACTION_LOOKUP", module: null, usedLocalOnly: false, transactionRef: carriedRef.raw });
    }
  }

  // Casual conversation ("thanks", "how are you") still gets a real, varied reply from the model,
  // but skips the business-data fetch entirely — there's nothing in the message that calls for it.
  if (isGeneralConversationFiller(question)) {
    const result = await answerGeneralConversation(question, history);
    return finish(result, { intent: "GENERAL_CONVERSATION", module: null, usedLocalOnly: false });
  }

  // "How do I..."/"where can I find..." questions are answered from the static knowledge base
  // only (lib/aiKnowledge.ts) — never business data. Falls back to the full module list (still
  // zero business data) when no specific module's aliases matched.
  if (isSystemHelpQuestion(question)) {
    const matches = searchModuleKnowledge(question);
    let knowledgeText: string;
    if (matches.length) {
      knowledgeText = renderKnowledgeForPrompt(matches.slice(0, 3));
    } else if ((hasReferentialContinuation(question) || isLikelyFollowUp(question) || hasTrailingReferentialPronoun(question)) && lastModules && lastModules.length > 0) {
      // A navigation follow-up with no module keyword of its own (e.g. "Where can I see that?")
      // — fall back to whichever module the previous turn's data was actually about, via the
      // SectionKey -> knowledge-key bridge table.
      const inherited = lastModules
        .filter(isSectionKey)
        .flatMap((k) => SECTION_TO_KNOWLEDGE_KEYS[k])
        .map((k) => findModuleKnowledge(k))
        .filter((m): m is ModuleKnowledge => !!m);
      knowledgeText = renderKnowledgeForPrompt(inherited.length ? inherited : MODULE_KNOWLEDGE);
    } else {
      knowledgeText = renderKnowledgeForPrompt(MODULE_KNOWLEDGE);
    }
    const result = await answerSystemHelp(question, knowledgeText);
    return finish(result, { intent: "SYSTEM_HELP", module: null, usedLocalOnly: false });
  }

  // Detect which authorized BusinessContext section(s) this question is about, and — separately
  // — whether it names a time period at all. These two signals are independent: "Last week" has
  // a period but no module keyword of its own; "Do we have supplier payments pending?" has a
  // module but no period phrase; "Supplier payments last month" has both.
  const matchedModules = detectModules(question);
  const explicitPeriod = resolvePeriodPhrase(question, today);
  // A follow-up is a message that either explicitly refers back to a prior entity ("their",
  // "those", "them", "what about", "and their" — hasReferentialContinuation) or is short/
  // pronoun-heavy in the older canned sense (isLikelyFollowUp). Deliberately NOT gated on
  // matchedModules being empty anymore — continuation is orthogonal to whether THIS message also
  // introduces its own new keyword. Found live: "Their opening balance and goods dispatched" (a
  // follow-up to a branches question) is 7 words and matched no canned follow-up phrase, so the
  // old `matchedModules.size === 0 && isLikelyFollowUp(...)` check missed it entirely even once
  // "branches" itself started matching via the new "dispatch\w*" keyword — the union logic below
  // needs `wasFollowUp` to recognize continuation independently of whether this message also
  // stands on its own.
  const wasFollowUp = hasReferentialContinuation(question) || isLikelyFollowUp(question);

  // TODAY_SUMMARY — a first-class Faraj OS command ("today summary", "what happened today", ...),
  // checked BEFORE the AI-generated summary branch below so it can never fall through to it.
  // Deliberately built ENTIRELY from live database data via lib/todaySummary.ts's own
  // deterministic formatter — never calls generateBusinessSummary/lib/ai.ts's client() at all, so
  // this has ZERO dependency on an external AI API key being configured. Company-wide by design
  // (matches the AI summary branch below), always "today" (never a period phrase in the message —
  // that's what the AI-generated summary branch already handles for every OTHER period).
  if (isTodaySummaryRequest(question)) {
    const [context, access, canViewProducts] = await Promise.all([
      getBusinessContext(user.id, user.roleRef?.key, "today"),
      getBranchAccess(user.id, user.roleRef?.key),
      hasPermission(user.id, "products", "view"),
    ]);
    const data = await getTodaySummaryData(context, access, canViewProducts);
    const result: QuestionAnswerResult = { ok: true, answer: formatTodaySummary(data), linkType: null, linkId: null };
    return finish(result, { intent: "BUSINESS_SUMMARY", module: null, usedLocalOnly: true, carry: { modules: null, preset: "today" } });
  }

  // An explicit "give me a summary/overview" request still reuses the exact same summary-
  // generation logic as before (never a duplicated calculation) — just rendered as a normal chat
  // message now that the dedicated summary card UI is gone. Company-wide by design (not module-
  // scoped), but DOES respect an explicit period phrase in the request itself (e.g. "summarize
  // last month"), defaulting to today when none is given — the same default the rest of the app
  // uses.
  if (isExplicitSummaryRequest(question)) {
    const preset = explicitPeriod?.preset ?? "today";
    const customFrom = explicitPeriod?.customFrom;
    const customTo = explicitPeriod?.customTo;
    const context = await getBusinessContext(user.id, user.roleRef?.key, preset, customFrom, customTo);
    const summary = await generateBusinessSummary(context);
    const result: QuestionAnswerResult = summary.ok
      ? { ok: true, answer: summaryResultToAnswerText(summary, context.periodLabel), linkType: null, linkId: null, usage: summary.usage }
      : { ok: false, error: summary.error };
    return finish(result, { intent: "BUSINESS_SUMMARY", module: null, usedLocalOnly: false, carry: { modules: null, preset, customFrom, customTo } });
  }

  // "Compare July and August" / "this month vs last month" — the one question SHAPE the normal
  // single-period flow below can't answer at all (it only ever fetches one BusinessContext).
  // resolveComparisonPeriods only returns non-null when BOTH sides parse as a real period, so an
  // ordinary sentence that happens to contain "and" never misfires into this branch. Uses whatever
  // modules THIS message itself names (never inherited from a prior turn — a comparison is always
  // a fresh, self-contained request); no module keyword at all falls back to every authorized
  // section, same default the rest of this pipeline uses.
  const comparison = resolveComparisonPeriods(question, today);
  if (comparison) {
    const compareSections = matchedModules.size > 0 ? [...matchedModules] : undefined;
    const [contextA, contextB] = await Promise.all([
      getBusinessContext(user.id, user.roleRef?.key, comparison.a.preset, comparison.a.customFrom, comparison.a.customTo, compareSections),
      getBusinessContext(user.id, user.roleRef?.key, comparison.b.preset, comparison.b.customFrom, comparison.b.customTo, compareSections),
    ]);
    const result = await answerComparisonQuestion(contextA, contextB, question, compareSections);
    const usedModules: SectionKey[] = compareSections ?? [...SECTION_KEYS];
    return finish(result, {
      intent: "BUSINESS_QUESTION", module: usedModules[0] ?? null, usedLocalOnly: false,
      carry: { modules: usedModules, preset: comparison.b.preset, customFrom: comparison.b.customFrom, customTo: comparison.b.customTo },
    });
  }

  // Section + period scope — KEEP/CHANGE/ADD/RESET, formalized in lib/aiConversationContext.ts
  // (extracted from what used to be inline here; identical decision logic, now named and unit-
  // tested in isolation). `usedModules` always ends up an EXPLICIT list (never a silent
  // `undefined`) even on the "no signal at all" fallback, so it always faithfully reflects what
  // was actually fetched for the next turn's own inheritance.
  const { sections, preset, customFrom, customTo } = resolveSectionsAndPeriod({
    matchedModules, explicitPeriod, wasFollowUp, lastModules, lastPreset, lastCustomFrom, lastCustomTo,
  });
  const usedModules: SectionKey[] = sections ? sections : [...SECTION_KEYS];

  // Historical point-in-time balance — "What was KWM's balance on August 15?", "What did Congo
  // Trading owe last month?". A balance is a RUNNING TOTAL, unlike revenue/expenses/etc. (which
  // are already correctly period-scoped by the fetch below): branches[].goodsOutstanding and
  // suppliers.topBalances are always TODAY's live balance regardless of which period was resolved
  // above (see lib/aiContext.ts's branches.figuresNote) — asking about a balance during a period
  // that has ALREADY FULLY ENDED (resolveDateRange's own exclusive `to` is at-or-before today) is
  // the one case where "today's live balance" would silently answer the wrong question. A period
  // still in progress (e.g. plain "today", or "this month" while it's still running) intentionally
  // does NOT trigger this — the live balance IS the current answer for an ongoing period.
  let asOfDate: { exclusiveTo: Date; label: string } | undefined;
  if (isBalanceQuestion(question)) {
    const resolved = resolveDateRange(preset, tz, customFrom, customTo);
    if (resolved.to.getTime() <= today.getTime()) asOfDate = { exclusiveTo: resolved.to, label: resolved.label };
  }

  const context = await getBusinessContext(user.id, user.roleRef?.key, preset, customFrom, customTo, sections, asOfDate);

  // Entity scope — which specific branch(es)/supplier(s), if any, this turn is actually about.
  // Runs AFTER the fetch above and only ever matches names already present in ITS result, so a
  // branch-restricted caller's candidate list already contains nothing beyond what they're
  // authorized to see (see resolveEntityScope's own comment) — this can never surface a name this
  // caller wasn't already cleared to see this exact turn.
  const { scope: entityScope } = resolveEntityScope({
    question,
    candidates: {
      branches: context.branches?.rows.map((r) => ({ id: r.branchId, name: r.name })) ?? [],
      suppliers: context.suppliers?.topBalances.map((s) => ({ name: s.name })) ?? [],
      customers: context.customers?.topBalances.map((c) => ({ id: c.customerId, name: c.name })) ?? [],
      // Declarer names can come from either half of the dual-gated section (financial topBalances
      // or stock stockByDeclarer — see lib/aiContext.ts's own comment) — a caller authorized for
      // only one half still gets that half's names resolvable. Deduped by id so a declarer present
      // in both halves isn't offered twice.
      declarers: (() => {
        const byId = new Map<string, { id?: string; name: string }>();
        for (const d of context.declarers?.topBalances ?? []) byId.set(d.declarerId, { id: d.declarerId, name: d.name });
        for (const d of context.declarers?.stockByDeclarer ?? []) byId.set(d.declarerId, { id: d.declarerId, name: d.declarerName });
        return [...byId.values()];
      })(),
    },
    lastScope: lastEntityScope,
    wasFollowUp,
  });

  const result = await answerBusinessQuestion(context, question, history, entityScopeHint(entityScope) ?? undefined, sections);
  const intent = classifyIntentForAnalytics(question, matchedModules, wasFollowUp);
  // A real, module-matched business question is a genuine topic switch away from any transaction
  // lookup that may have been in progress — reset so a later bare "why?" never wrongly re-attaches
  // to a stale reference from several turns back.
  return finish(result, { intent, module: usedModules?.[0] ?? null, usedLocalOnly: false, carry: { modules: usedModules, preset, customFrom, customTo, entityScope }, transactionRef: null });
}

// Faraj AI — Phase 7 (Feedback). userId always comes from the authenticated session, never a
// client-supplied value. Feedback is never used to automatically retrain/fine-tune the model —
// it's stored for a future administrator-facing insights view (not built yet).
export type FeedbackType = "helpful" | "not_helpful";
export type FeedbackReason = "incorrect_information" | "did_not_understand" | "too_much_detail" | "not_enough_detail" | "not_relevant" | "other";

export async function submitAiFeedback(
  conversationId: string,
  messageId: string,
  question: string,
  response: string,
  feedbackType: FeedbackType,
  feedbackReason?: FeedbackReason,
): Promise<{ ok: boolean }> {
  const user = await requirePermission("dashboard", "view");
  try {
    await prisma.aiFeedback.create({
      data: { userId: user.id, conversationId, messageId, question, response, feedbackType, feedbackReason: feedbackReason ?? null },
    });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
