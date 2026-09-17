// Faraj AI — intent + module detection (Phase 2 + Phase 3 of the Knowledge & Learning System).
//
// Pure functions only: no Anthropic calls, no Prisma, no "server-only". This is the deterministic,
// zero/low-cost front door that runs BEFORE any business data is fetched or any AI call is made —
// it decides whether Faraj AI needs to call the model at all, and if so, which authorized
// BusinessContext section(s) are actually relevant, so a question about branches never pulls in
// supplier balances, inventory, and tasks along with it "just in case."
//
// The full GREETING/GENERAL_CONVERSATION/SYSTEM_HELP/.../UNKNOWN taxonomy from the spec is
// realized as an analytics tag (classifyIntentForAnalytics, below), not as 14 separate code
// branches here — the functions below return a small number of deterministic buckets (greeting /
// filler / system-help / summary / module set), which is what the pipeline in app/aiActions.ts
// actually branches on.
import type { BusinessSummaryResult } from "./ai";
import type { SectionKey } from "./aiContext";

// --- Obvious greetings — answered locally, no fetch, no Anthropic call. Deliberately narrow: only
// the literal phrases the spec calls out; anything even slightly more conversational ("how are
// you", "thanks") falls through to isGeneralConversationFiller or the model itself.
export type GreetingKind = "morning" | "afternoon" | "evening" | "plain";
const GREETING_PATTERNS: { re: RegExp; kind: GreetingKind }[] = [
  { re: /^good\s*morning[\s!.,]*$/i, kind: "morning" },
  { re: /^good\s*afternoon[\s!.,]*$/i, kind: "afternoon" },
  { re: /^good\s*evening[\s!.,]*$/i, kind: "evening" },
  { re: /^(hi|hello|hey|hiya|yo)(\s+faraj(\s+ai)?)?[\s!.,]*$/i, kind: "plain" },
];

export function detectLocalGreeting(question: string): GreetingKind | null {
  const q = question.trim();
  for (const { re, kind } of GREETING_PATTERNS) if (re.test(q)) return kind;
  return null;
}

export function firstNameOf(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? fullName;
}

export function localGreetingReply(kind: GreetingKind, firstName: string): string {
  switch (kind) {
    case "morning": return `Good morning, ${firstName} 👋 What would you like to know about your business?`;
    case "afternoon": return `Good afternoon, ${firstName} 👋 What would you like to explore today?`;
    case "evening": return `Good evening, ${firstName} 👋 How can I help you today?`;
    default: return `Hi ${firstName} 👋 I'm Faraj AI. What's on your mind today?`;
  }
}

// --- Incomplete messages — the user stopped typing/speaking before finishing a thought. Checked
// BEFORE general-conversation/module detection so an unfinished fragment never reaches the AI
// model or triggers a business-data fetch: "is there a supplier that was" must never be answered
// as if it were a real question, no matter how confidently a downstream keyword match could fire
// on the word "supplier" alone.
//
// Two distinct shapes, each with its own canned (zero-API-cost) reply:
// - A "waiting" phrase — the user is explicitly signaling they're not done ("I'm asking", "hold
//   on") — gets a warm, generic "take your time."
// - A "dangling" fragment — grammatically cut off mid-sentence (ends on a bare preposition/
//   auxiliary verb/article/conjunction that demands a continuation) — gets a short clarification,
//   topic-aware when the fragment itself hints at a module (via detectModules, reused as-is).
//
// Known tradeoff, accepted deliberately: a genuinely complete question that happens to end on one
// of these words (e.g. "What is this task for?") would be misflagged. The spec's own examples are
// all of the dangling-word shape, and false positives here only cost the user one extra "did you
// mean...?" turn — never a wrong or unsafe answer.
const WAITING_PHRASE_RE = /^(i'?m asking|i am asking|just asking|hold on|wait|one (sec|second|moment)|let me (think|finish|ask)|give me a (sec|second|moment))[.!]?$/i;
// Deliberately no "that"/"this"/"it" here — those are also complete demonstrative-pronoun
// question endings ("Where can I see that?", "Tell me about this"), not just dangling
// subordinators, and a false "dangling" hit on one of those breaks real, complete questions
// outright (found live: "Where can I see that?" — the user's own required navigation-follow-up
// example — was misclassified as an unfinished fragment and never even reached the system-help
// path). The remaining words here are prepositions/conjunctions with no legitimate use as a
// complete question's final word, so they stay.
const DANGLING_TRAILING_WORDS = new Set([
  "was", "did", "is", "are", "about", "with", "for", "the", "a", "an", "to", "of", "in", "on", "at",
  "and", "or", "but", "so", "because", "if", "when", "which", "who", "whom", "whose",
]);

export type IncompleteKind = "waiting" | "dangling";

export function detectIncompleteMessage(question: string): IncompleteKind | null {
  const q = question.trim();
  if (!q) return null;
  if (WAITING_PHRASE_RE.test(q)) return "waiting";
  const words = q.replace(/[?!.]+$/, "").trim().split(/\s+/);
  const lastWord = (words[words.length - 1] ?? "").toLowerCase();
  if (words.length >= 2 && DANGLING_TRAILING_WORDS.has(lastWord)) return "dangling";
  return null;
}

// Short, topic-aware follow-up prompts for the most common dangling fragments — reuses
// detectModules on the fragment itself (e.g. "is there a supplier that was" still contains the
// word "supplier") so the clarification suggests relevant completions instead of a bare "please
// finish your question."
const COMPLETION_SUGGESTIONS: Partial<Record<SectionKey, string[]>> = {
  suppliers: ["Was paid yesterday?", "Has an outstanding balance?", "Was overpaid?", "Has pending payments?"],
  customers: ["Has an outstanding balance?", "Made a payment recently?", "Bought something this month?"],
  declarers: ["Has an outstanding balance?", "Has stock available?", "Received a dispatch recently?"],
  cash: ["How much cash was collected today?", "What's our available cash?"],
  branches: ["Which branch performed best?", "How much did a specific branch collect?"],
  inventory: ["Which products are low in stock?"],
  tasks: ["What tasks are overdue?"],
  goals: ["What's our progress toward a goal?"],
  expenses: ["What were today's expenses?"],
  goodsSettlements: ["Was a goods settlement recorded?"],
};

export function incompleteMessageReply(kind: IncompleteKind, fragment: string): string {
  if (kind === "waiting") return "Of course 🙂 Take your time. What would you like to ask me?";
  const modules = detectModules(fragment);
  const primary = [...modules][0];
  const suggestions = primary ? COMPLETION_SUGGESTIONS[primary] : undefined;
  if (suggestions?.length) {
    return `Sure — could you finish the question?\n\nAre you asking:\n${suggestions.map((s) => `- ${s}`).join("\n")}`;
  }
  return "It looks like your question got cut off. What would you like to know?";
}

// --- General conversation filler — still calls the AI (for a natural, varied reply), but skips
// fetching any business context. A short explicit list matching the spec's own examples; a
// message that ALSO contains real content ("thanks, but how much cash today?") won't match this
// (the regexes are anchored to the whole trimmed message), so it correctly falls through to the
// module-detection path below instead of being treated as pure filler.
const GENERAL_CONVERSATION_RE = /^(how are you\??|how'?s it going\??|thanks?( you)?!?|thank you!?|okay?|ok|yes|no|good|great|nice|cool|hmm+|lol|sure|alright)[\s!.,]*$/i;

export function isGeneralConversationFiller(question: string): boolean {
  return GENERAL_CONVERSATION_RE.test(question.trim());
}

// --- System help — "how do I...", "where can I find...", "what does X do" style questions.
// Answered from the static knowledge base only (lib/aiKnowledge.ts), never business data.
const SYSTEM_HELP_RE = /\b(how do i|how to|how can i|where (can|do) i (find|see)|what does .+ do\??|what is .+ used for)\b/i;

export function isSystemHelpQuestion(question: string): boolean {
  return SYSTEM_HELP_RE.test(question.trim());
}

// --- Explicit business-summary trigger — a deliberately explicit list matching the phrases the
// spec calls "give me the full picture" requests; casual filler never matches this.
const SUMMARY_TRIGGER_RE = /(business\s+summary|summarize\s+(my|the)\s+business|how(?:'?s| is)\s+(?:my|the)?\s*business\s+doing|give\s+me\s+an\s+overview|overview\s+of\s+(?:my|the)\s+business|what'?s\s+happening\s+(?:in|with)\s+(?:the|my)?\s*business|today'?s?\s+performance)/i;

export function isExplicitSummaryRequest(question: string): boolean {
  return SUMMARY_TRIGGER_RE.test(question.trim());
}

// --- TODAY_SUMMARY — a deliberately EXPLICIT, narrower trigger, checked before
// isExplicitSummaryRequest above (app/aiActions.ts) so it can route to a fully deterministic,
// database-only summary that works with zero AI-provider dependency (see lib/todaySummary.ts) —
// unlike the AI-generated summary above, which requires lib/ai.ts's client()/API-key gate. Only
// ever means TODAY (never "yesterday"/"this month"/an arbitrary period): "daily summary" and
// "today('s) summary/report/business" are the noun-first phrasings, the rest are the natural-
// language variants a manager might actually type. Deliberately does NOT overlap with
// SUMMARY_TRIGGER_RE's own "today's performance" (a pre-existing, still AI-routed phrase) — this
// only adds NEW phrasings that previously matched nothing and fell through to
// "Faraj AI isn't configured yet" whenever no API key was set.
const TODAY_SUMMARY_TRIGGER_RE = /\b(today'?s?\s+(summary|report|business)|daily\s+summary|summarize\s+today|what\s+happened\s+today|how\s+did\s+we\s+do\s+today|business\s+summary\s+today|give\s+me\s+today'?s?\s+(report|summary))\b/i;

export function isTodaySummaryRequest(question: string): boolean {
  return TODAY_SUMMARY_TRIGGER_RE.test(question.trim());
}

// --- Module detection — keyword -> BusinessContext section, so only the relevant authorized
// data is fetched. A question can match more than one section (e.g. "cash by branch" matches
// both cash and branches) — union, never a forced single label. No match returns an empty set;
// the caller decides the fallback (today's safe default: fetch everything authorized).
// Every bare noun in this table needs its own "s?"/"(es)?" — \b...\b does NOT treat a singular
// keyword as matching inside its own plural (the trailing "s" leaves no word boundary between
// "product" and "products"), so an un-pluralized keyword silently matches ONLY the singular form.
// Found live (originally on "goal", see that entry's own comment; the same bug turned out to
// also be present on "supplier"/"expense"/"task" and, on this pass, every other bare noun below):
// a bare plural with no other keyword in the message (e.g. "What about expenses?", a topic-switch
// follow-up the user's own spec requires to work) matched NOTHING, silently falling through to
// "no signal at all" instead of naming the section it obviously refers to.
const SECTION_KEYWORDS: Record<SectionKey, RegExp> = {
  cash: /\b(cash|collect(ed|ion)?|revenues?|available balance)\b/i,
  // "opening balance"/"closing balance"/"dispatch\w*" (dispatch/dispatched/dispatching, incl.
  // inside "goods dispatched") are properties OF a branch, not a separate topic — added directly
  // here rather than as a new SectionKey. Found live: "Their opening balance and goods
  // dispatched" (a follow-up to a branch-performance question) matched NO keyword at all, so
  // Faraj AI answered as if the data didn't exist, when lib/aiContext.ts's buildBranches() simply
  // never carried it. Deliberately no bare "received" keyword — collides with "payment
  // received"/"cash received" elsewhere; a standalone "goods received" question still falls back
  // to "fetch everything authorized" (see detectModules's own comment).
  branches: /\b(branch(es)?|locations?|perform\w*|compare|missing reports?|report status|opening balances?|closing balances?|dispatch\w*)\b/i,
  suppliers: /\b(suppliers?|purchases?|payments?|owe|overpaid?|overpayments?|credit balances?)\b/i,
  // Deliberately separate from "purchases?" (a Supplier concept — Faraj buying FROM a supplier);
  // "sales?"/"sold"/"bought" are the Customer-side mirror (a customer buying FROM Faraj). "owe"/
  // "payments?"/"credit balances?" are already covered by the suppliers regex above and matched
  // there too when present — a genuinely ambiguous message (e.g. "who owes us money") is expected
  // to match BOTH suppliers and customers here (same safe-inclusive precedent as the cash/branches
  // coupling below), never silently dropped from one just because it also matched the other.
  customers: /\b(customers?|clients?|buyers?|buy|buys|buying|bought|sales?|sell|sells|selling|sold|receivables?)\b/i,
  // Every one of the ticket's own example Declarer questions contains the word "declarer(s)" or
  // "declaration" explicitly — a narrow, distinctive keyword set, deliberately NOT including
  // generic words like "stock"/"dispatch" (already inventory keywords; a declarer-scoped question
  // still reaches inventory data through the SAME question if it also uses one of those words,
  // same coupling precedent as cash/branches below).
  declarers: /\b(declarers?|declarations?)\b/i,
  goodsSettlements: /\b(goods settlements?|settlements?)\b/i,
  inventory: /\b(stocks?|inventory|warehouses?|products?)\b/i,
  expenses: /\b(expenses?|spending|costs?)\b/i,
  tasks: /\b(tasks?|reminders?|overdue|assigned|due (today|dates?))\b/i,
  // "goal" alone (no "s?") never matched the plural "goals" — a question like "Which goals are
  // overdue?" or "What are our goals?" only ever hit via a stray keyword from another module's
  // regex (or matched nothing at all), never via this one. Found live: "Which goals are overdue?"
  // matched ONLY the tasks regex's bare "overdue" and never fetched goals data at all, so Faraj AI
  // answered from task data alone ("I only have task data for Today"). "overdue" is now also a
  // goals keyword — deliberately: an "at risk"/status-derived goal question overlaps with tasks'
  // own "overdue" concept (both now have a real, derived "overdue" state — see isGoalOverdue in
  // lib/goalTypes.ts), and fetching both authorized sections when a bare keyword is ambiguous is
  // the same safe-inclusive precedent the cash/branches coupling above already uses.
  goals: /\b(goals?|target progress|on track|at risk|overdue)\b/i,
};

export function detectModules(question: string): Set<SectionKey> {
  const hits = new Set<SectionKey>();
  for (const key of Object.keys(SECTION_KEYWORDS) as SectionKey[]) {
    if (SECTION_KEYWORDS[key].test(question)) hits.add(key);
  }
  // Cash and branches share the exact same permission gate (finance:view — see
  // lib/aiContext.ts's getBusinessContext) and are causally linked: a per-branch collection
  // figure lives in `branches.rows[].revenueCdf/revenueUsd`, not in the company-wide `cash`
  // total. A question naming a specific branch by name ("How much did Luilu collect?") only
  // ever matches the `cash` keyword ("collect") — there is no generic keyword for a proper noun
  // branch name — so without this, the branch breakdown needed to actually answer it would never
  // be fetched. Coupling them costs nothing extra in permission risk since they're gated
  // identically.
  if (hits.has("cash") || hits.has("branches")) { hits.add("cash"); hits.add("branches"); }
  return hits;
}

// --- Transaction / reference number lookup detection (2026-09-16 "Transaction / Reference Number
// Lookup") — "Find transaction 7348681", "What's the status of EXP-1004?". Deliberately NARROW:
// every real user-facing number in Faraj OS is built from a model's own `seq` autoincrement column
// via `#${1000 + seq}` (SupplierPayment/CustomerPayment/DeclarerPayment/CustomerSale — see
// lib/format.ts's paymentNumber and the equivalent inline math in SaleDetailModal.tsx) or a
// distinct letter-prefixed variant of the exact same math (EXP-/GS-/BD-/BP-/BGS-/DD- — see
// lib/format.ts's companyExpenseNumber/goodsSettlementNumber/branchDispatchNumber/
// branchPaymentNumber/branchGoodsSettlementNumber/declarerDispatchNumber). NEVER a raw database
// `id` (a cuid string, never shown to users as "the transaction number" anywhere in this app) and
// NEVER a fabricated numbering scheme this file invents on its own.
export type TransactionPrefix = "EXP" | "GS" | "BD" | "BP" | "BGS" | "DD";
export type TransactionReferenceCandidate = { raw: string; prefix: TransactionPrefix | null; seq: number };

const PREFIX_RE = /\b(EXP|GS|BD|BP|BGS|DD)-(\d{3,10})\b/i;
const HASH_SEQ_RE = /#\s*(\d{3,10})\b/;
// Narrow, explicit lookup-intent words — always enough on their own (no bare-number ambiguity
// risk) since they only ever refer to a specific record, never a generic amount/date/quantity.
const NARROW_CONTEXT_RE = /\btransactions?\b|\breferences?\b|\btxn\b|\bref\b/i;
// Broader words the ticket explicitly asks for ("payment"/"purchase"/"dispatch") — real, but also
// common in ordinary sentences that mention an AMOUNT near one of these words (e.g. "payment of
// 500000 CDF") — used only for a bare, un-prefixed number, and only after the amount/rate adjacency
// guard below has ruled out the number being the sentence's actual dollar figure.
const BROAD_CONTEXT_RE = /\b(payments?|purchases?|dispatch(es)?|invoices?|settlements?|expenses?|sales?)\b/i;
// A number immediately touching a currency marker or thousands-comma is an AMOUNT, not a
// reference — checked within a small window on both sides of the match, not the whole message
// (a message can legitimately contain both an amount AND a reference number).
const AMOUNT_ADJACENT_RE = /(cdf|usd|\$|%|,\d)/i;
const BARE_NUMBER_RE = /\b(\d{3,10})\b/g;
// A real seq-based number is always >= 1001 (the `1000 +` offset every formatter uses) — anything
// below that can never correspond to a real reference, so it's never treated as a candidate at
// all, regardless of context. This alone rules out most small counts/quantities.
const MIN_REFERENCE_NUMBER = 1001;

export function detectTransactionReference(question: string): TransactionReferenceCandidate | null {
  const prefixed = question.match(PREFIX_RE);
  if (prefixed) {
    const number = +prefixed[2];
    if (number < MIN_REFERENCE_NUMBER) return null;
    return { raw: prefixed[0], prefix: prefixed[1].toUpperCase() as TransactionPrefix, seq: number - 1000 };
  }
  const hashed = question.match(HASH_SEQ_RE);
  if (hashed) {
    const number = +hashed[1];
    if (number < MIN_REFERENCE_NUMBER) return null;
    return { raw: hashed[0], prefix: null, seq: number - 1000 };
  }
  // A bare number with no "#"/prefix marker is only ever a candidate when a genuine reference-
  // shaped keyword appears somewhere in the message — an ordinary question with a number but no
  // such keyword ("We collected 500000 CDF today", "call 0999123456") is never flagged.
  if (!NARROW_CONTEXT_RE.test(question) && !BROAD_CONTEXT_RE.test(question)) return null;
  BARE_NUMBER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = BARE_NUMBER_RE.exec(question))) {
    const number = +m[1];
    if (number < MIN_REFERENCE_NUMBER) continue;
    // A real 1000+seq reference never starts with "0" (seq is always >= 1) — a leading-zero
    // digit string is a phone number, account number, or similar, never a real reference.
    if (m[1].startsWith("0")) continue;
    // Immediately touching (no space) a "/" or "-" means this digit group is one segment of a
    // larger date/compound token ("15/09/2026", "2026-09-15") — never a standalone reference.
    const touchingBefore = question[m.index - 1];
    const touchingAfter = question[m.index + m[0].length];
    if (touchingBefore === "/" || touchingBefore === "-" || touchingAfter === "/" || touchingAfter === "-") continue;
    const windowStart = Math.max(0, m.index - 6);
    const before = question.slice(windowStart, m.index);
    const after = question.slice(m.index + m[0].length, m.index + m[0].length + 6);
    if (AMOUNT_ADJACENT_RE.test(before) || AMOUNT_ADJACENT_RE.test(after)) continue; // this number is an amount/rate, not a reference
    return { raw: m[0], prefix: null, seq: number - 1000 };
  }
  return null;
}

export function isTransactionLookupQuestion(question: string): boolean {
  return detectTransactionReference(question) !== null;
}

// --- Historical balance detection — "What was KWM's balance on August 15?", "What did Congo
// Trading owe last month?". A BALANCE question (branch goods outstanding or supplier balance) is
// fundamentally different from every other business question once it names a PAST period: revenue/
// expenses/etc. are already correctly period-scoped by the normal fetch, but a "balance" is a running
// total, and the normal fetch always returns TODAY's live balance regardless of which period was
// requested (see lib/aiContext.ts's own branches.figuresNote). This only flags the QUESTION shape;
// app/aiActions.ts still decides, from the already-resolved period, whether that period is actually
// wholly in the past before fetching a historical figure — a bare "balance" with no past period
// named at all is just the normal (current) balance question, not a historical one.
const BALANCE_QUESTION_RE = /\b(balance|owe[sd]?|outstanding|debt)\b/i;
export function isBalanceQuestion(question: string): boolean {
  return BALANCE_QUESTION_RE.test(question);
}

// A short, pronoun-heavy message with no module keywords of its own — the signal that this is a
// follow-up ("Why?", "And Luilu?") that should inherit the PREVIOUS question's module scope
// rather than falling back to "fetch everything authorized."
const FOLLOW_UP_RE = /^(why\??|why is that\??|what about (it|that|them)\??|and\??|really\??|how come\??|what do you mean\??)$/i;

export function isLikelyFollowUp(question: string): boolean {
  return FOLLOW_UP_RE.test(question.trim()) || question.trim().split(/\s+/).length <= 4;
}

// A referential pronoun pointing back at whatever entity the previous answer was about — "their
// opening balance", "what about them", "and those branches" — deliberately narrower than a
// generic "is this a follow-up" check: only the user's own explicit list ("their"/"those"/"them"/
// "what about"/"and their"), never bare "it"/"that" (too generic — would false-positive on
// ordinary fresh sentences that happen to contain either word). Distinct from isLikelyFollowUp:
// this can be true on a LONG message that also introduces its own new keywords (e.g. "Their
// opening balance and goods dispatched" — 7 words, matches "branches" directly too) — the caller
// unions rather than replaces in that case, so a message can both continue a topic and expand it.
const REFERENTIAL_CONTINUATION_RE = /\b(their|those|them)\b|^(what about|and their|and those|and them|and what about)/i;
export function hasReferentialContinuation(question: string): boolean {
  return REFERENTIAL_CONTINUATION_RE.test(question.trim());
}

// A trailing bare "that"/"it"/"this"/"them" ("Where can I see that?") — deliberately its OWN,
// narrower check rather than folded into hasReferentialContinuation above: a bare "that"/"it" is
// too generic to safely treat as referential on its own (an ordinary fresh sentence can end in
// either word), but this is only ever called from the system-help fallback path, AFTER
// isSystemHelpQuestion has already confirmed the message matches a narrow navigational shape
// ("where can i find/see...", "how do i...") — in that already-confirmed context, a trailing bare
// pronoun overwhelmingly means "the thing we were just discussing," not a fresh, unrelated
// sentence. Found live: the user's own required example, "Where can I see that?", is 5 words (so
// isLikelyFollowUp's <=4-word fallback misses it) and uses a bare "that" (so
// hasReferentialContinuation's own, deliberately narrower list misses it too) — without this,
// the system-help path fell through to dumping every module's knowledge at the model with no
// steer, and it correctly but unhelpfully asked the user to clarify what "that" meant.
const TRAILING_REFERENTIAL_PRONOUN_RE = /\b(that|it|this|them)[?!.]*$/i;
export function hasTrailingReferentialPronoun(question: string): boolean {
  return TRAILING_REFERENTIAL_PRONOUN_RE.test(question.trim());
}

// --- Analytics intent tag (Phase 8) — derived, never a separate code path. `module` is the
// single primary section (if any) a business question matched, used only to pick a human-
// readable label; the actual data-fetch still uses the full `detectModules` set.
export type AnalyticsIntent =
  | "GREETING" | "INCOMPLETE_QUESTION" | "GENERAL_CONVERSATION" | "SYSTEM_HELP" | "BUSINESS_SUMMARY" | "FOLLOW_UP"
  | "TRANSACTION_LOOKUP"
  | "FINANCIAL_QUESTION" | "BRANCH_QUESTION" | "SUPPLIER_QUESTION" | "CUSTOMER_QUESTION" | "DECLARER_QUESTION" | "INVENTORY_QUESTION"
  | "TASK_QUESTION" | "GOAL_QUESTION" | "REPORT_QUESTION" | "BUSINESS_QUESTION" | "UNKNOWN";

const MODULE_TO_INTENT: Partial<Record<SectionKey, AnalyticsIntent>> = {
  cash: "FINANCIAL_QUESTION", expenses: "FINANCIAL_QUESTION",
  branches: "BRANCH_QUESTION", suppliers: "SUPPLIER_QUESTION", goodsSettlements: "SUPPLIER_QUESTION",
  customers: "CUSTOMER_QUESTION", declarers: "DECLARER_QUESTION",
  inventory: "INVENTORY_QUESTION", tasks: "TASK_QUESTION", goals: "GOAL_QUESTION",
};

export function classifyIntentForAnalytics(question: string, matchedModules: Set<SectionKey>, wasFollowUp: boolean): AnalyticsIntent {
  if (detectLocalGreeting(question)) return "GREETING";
  if (isGeneralConversationFiller(question)) return "GENERAL_CONVERSATION";
  if (isSystemHelpQuestion(question)) return "SYSTEM_HELP";
  if (isExplicitSummaryRequest(question)) return "BUSINESS_SUMMARY";
  if (wasFollowUp) return "FOLLOW_UP";
  for (const key of matchedModules) if (MODULE_TO_INTENT[key]) return MODULE_TO_INTENT[key]!;
  if (matchedModules.size > 0) return "BUSINESS_QUESTION";
  return "UNKNOWN";
}

function attentionEmoji(level: string): string {
  if (level === "critical") return "🔴";
  if (level === "important") return "🟠";
  if (level === "attention") return "🟡";
  return "🔵";
}

// Deterministic (not model-dependent) emoji prefix for the summary's own fixed section names —
// matches the semantic-section vocabulary the Q&A path is prompted to use (lib/ai.ts's
// questionSchemaInstruction), so both paths read consistently. summarySchemaInstruction's
// "heading" field is always one of these four; the fallback only covers a heading the model
// phrased slightly differently.
function sectionEmoji(heading: string): string {
  const h = heading.toLowerCase();
  if (h.includes("financ")) return "💰";
  if (h.includes("branch")) return "🏢";
  if (h.includes("supplier")) return "🤝";
  if (h.includes("operation") || h.includes("inventory")) return "📦";
  return "📋";
}

// Flattens the structured summary into readable chat-bubble text (the dedicated summary card UI
// was removed — this is what a user who explicitly asks for a summary now sees as a normal
// message, still built from the exact same summary-generation logic/data as before).
export function summaryResultToAnswerText(result: BusinessSummaryResult, periodLabel?: string): string {
  if (!result.ok) return result.error;
  const lines: string[] = [`### 💰 Business Summary${periodLabel ? ` — ${periodLabel}` : ""}`, "", result.healthLine, ""];
  for (const s of result.sections) {
    lines.push(`#### ${sectionEmoji(s.heading)} ${s.heading}`);
    for (const b of s.bullets) lines.push(`- ${b}`);
    lines.push("");
  }
  if (result.managementAttention.length) {
    lines.push("#### ⚠️ Management Attention");
    for (const a of result.managementAttention) lines.push(`- ${attentionEmoji(a.level)} ${a.text}`);
    lines.push("");
  }
  if (result.recommendedActions.length) {
    lines.push("#### ✅ Recommended Action");
    for (const a of result.recommendedActions) lines.push(`- ${a.text}`);
  }
  return lines.join("\n").trim();
}
