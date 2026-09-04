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
import { requirePermission, ADMIN_TIER_ROLE_KEYS, type RoleKey } from "@/lib/permissions";
import { getCurrentUser } from "@/lib/session";
import { getBusinessContext, type SectionKey } from "@/lib/aiContext";
import {
  generateBusinessSummary, answerBusinessQuestion, answerGeneralConversation, answerSystemHelp,
  type BusinessSummaryResult, type QuestionAnswerResult, type ConversationTurn,
} from "@/lib/ai";
import {
  detectLocalGreeting, localGreetingReply, firstNameOf, isExplicitSummaryRequest,
  summaryResultToAnswerText, isGeneralConversationFiller, isSystemHelpQuestion, detectModules,
  isLikelyFollowUp, hasReferentialContinuation, hasTrailingReferentialPronoun, classifyIntentForAnalytics, detectIncompleteMessage, incompleteMessageReply,
  type AnalyticsIntent,
} from "@/lib/aiIntent";
import { resolvePeriodPhrase } from "@/lib/aiPeriod";
import { MODULE_KNOWLEDGE, searchModuleKnowledge, renderKnowledgeForPrompt, findModuleKnowledge, SECTION_TO_KNOWLEDGE_KEYS, type ModuleKnowledge } from "@/lib/aiKnowledge";
import { logAiUsage, getFarajAIAnalytics, resolveFarajAIAnalyticsRange, type FarajAIAnalyticsPreset, type FarajAIAnalytics } from "@/lib/aiAnalytics";
import {
  resolveSectionsAndPeriod, resolveEntityScope, entityScopeHint, isSectionKey,
  type EntityScope,
} from "@/lib/aiConversationContext";
import type { DateRangePreset } from "@/lib/metrics";

const SECTION_KEYS: SectionKey[] = ["cash", "branches", "suppliers", "goodsSettlements", "inventory", "expenses", "tasks", "goals"];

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
    const { range, label } = resolveFarajAIAnalyticsRange(input.preset, input.customFrom, input.customTo);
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
): Promise<AskFarajAIResult> {
  const user = await requirePermission("dashboard", "view");
  const start = Date.now();

  // Writes an AiUsageLog row (best-effort — see lib/aiAnalytics.ts) and appends whatever
  // module/period this branch actually used (if any) to the result. Centralized here so every
  // branch — local or AI-backed — is logged exactly once, the same way.
  async function finish(
    result: QuestionAnswerResult,
    opts: { intent: AnalyticsIntent; module: SectionKey | null; usedLocalOnly: boolean; carry?: { modules: SectionKey[] | null; preset: DateRangePreset; customFrom?: string; customTo?: string; entityScope?: EntityScope } },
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
    if (!opts.carry) return result;
    return {
      ...result,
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
  const explicitPeriod = resolvePeriodPhrase(question);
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

  // Section + period scope — KEEP/CHANGE/ADD/RESET, formalized in lib/aiConversationContext.ts
  // (extracted from what used to be inline here; identical decision logic, now named and unit-
  // tested in isolation). `usedModules` always ends up an EXPLICIT list (never a silent
  // `undefined`) even on the "no signal at all" fallback, so it always faithfully reflects what
  // was actually fetched for the next turn's own inheritance.
  const { sections, preset, customFrom, customTo } = resolveSectionsAndPeriod({
    matchedModules, explicitPeriod, wasFollowUp, lastModules, lastPreset, lastCustomFrom, lastCustomTo,
  });
  const usedModules: SectionKey[] = sections ? sections : [...SECTION_KEYS];

  const context = await getBusinessContext(user.id, user.roleRef?.key, preset, customFrom, customTo, sections);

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
    },
    lastScope: lastEntityScope,
    wasFollowUp,
  });

  const result = await answerBusinessQuestion(context, question, history, entityScopeHint(entityScope) ?? undefined, sections);
  const intent = classifyIntentForAnalytics(question, matchedModules, wasFollowUp);
  return finish(result, { intent, module: usedModules?.[0] ?? null, usedLocalOnly: false, carry: { modules: usedModules, preset, customFrom, customTo, entityScope } });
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
