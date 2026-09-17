// Faraj AI — Progressive Context Expansion (Phase 1 of the Intelligence Center work).
//
// Pure functions only: no Anthropic calls, no Prisma, no "server-only" — same discipline as
// lib/aiIntent.ts, and for the same reason (this runs before/around the business-data fetch, and
// needs to be trivially unit-testable without a database or an API key).
//
// Two separate resolvers, because they run on opposite sides of the data fetch:
//   1. resolveSectionsAndPeriod — runs BEFORE getBusinessContext (it decides what to fetch).
//      This formalizes logic that already existed inline in app/aiActions.ts; behavior is
//      unchanged, it's now just named and independently testable.
//   2. resolveEntityScope — runs AFTER getBusinessContext (it can only ever match a name that's
//      already in the data this specific user was just authorized to see this exact turn — see
//      the file-level note below on why that's the safe order).
import type { SectionKey } from "./aiContext";
import type { DateRangePreset } from "./metrics";
import type { ResolvedPeriod } from "./aiPeriod";

const SECTION_KEYS: SectionKey[] = ["cash", "branches", "suppliers", "customers", "declarers", "goodsSettlements", "inventory", "expenses", "tasks", "goals"];
export function isSectionKey(v: string): v is SectionKey {
  return (SECTION_KEYS as string[]).includes(v);
}

export type SectionAction = "KEEP" | "CHANGE" | "ADD" | "RESET";

export type SectionPeriodDecision = {
  sections: SectionKey[] | undefined; // undefined = fetch everything authorized (no signal at all)
  sectionAction: SectionAction;
  preset: DateRangePreset;
  customFrom?: string;
  customTo?: string;
  periodAction: "KEEP" | "CHANGE";
};

// Identical decision logic to what previously lived inline in app/aiActions.ts — extracted so it
// has a name, a single return shape, and can be unit-tested against a full conversation without
// spinning up a server or a database. See app/aiActions.ts's own (now much shorter) comments for
// the two specific "found live" bugs this shape already fixes: the union-vs-replace topic-switch
// gap ("What about expenses?" after a suppliers conversation must SWITCH, not blend) and the
// sticky-period requirement (a fresh, self-sufficient follow-up with no period phrase of its own
// still means "for the period we were just discussing," never a silent reset to today).
export function resolveSectionsAndPeriod(input: {
  matchedModules: Set<SectionKey>;
  explicitPeriod: ResolvedPeriod | null;
  wasFollowUp: boolean;
  lastModules?: string[] | null;
  lastPreset?: DateRangePreset | null;
  lastCustomFrom?: string | null;
  lastCustomTo?: string | null;
}): SectionPeriodDecision {
  const { matchedModules, explicitPeriod, wasFollowUp } = input;

  let sections: SectionKey[] | undefined;
  let sectionAction: SectionAction;
  // Tracks whether THIS message named its own topic, distinct from whatever was being discussed
  // before — the signal resolveSectionsAndPeriod's own period logic below needs to decide whether
  // an inherited period is still relevant or must reset alongside the section it belonged to (see
  // that logic's own comment — 2026-09-16 "Universal Date & Period Understanding", the fix for a
  // real found-live bug: "What did Branch A receive yesterday?" followed by "What is central
  // stock?" was still answering the SECOND question using "yesterday", even though the section
  // itself correctly reset to inventory — a period silently outliving the topic it was scoped to).
  let genuineTopicSwitch = false;
  if (wasFollowUp) {
    const inherited = (input.lastModules ?? []).filter(isSectionKey);
    // A genuine topic switch phrased as a follow-up ("What about expenses?" matches
    // hasReferentialContinuation's "what about" branch) must REPLACE, not blend — only union when
    // this message's own matches actually overlap with (or add nothing beyond) what was inherited.
    const hasOverlap = inherited.some((m) => matchedModules.has(m));
    if (matchedModules.size > 0 && !hasOverlap && inherited.length > 0) {
      // A genuine topic switch: this turn's own matches share nothing with what was inherited.
      sections = [...matchedModules];
      sectionAction = "RESET";
      genuineTopicSwitch = true;
    } else {
      // Either this turn overlaps with (confirms) the existing topic, or introduces a genuinely
      // new section alongside it, or introduces nothing at all — union covers all three, and the
      // label is decided purely by whether the union actually grew past what was inherited.
      const merged = new Set<SectionKey>([...inherited, ...matchedModules]);
      sections = merged.size > 0 ? [...merged] : undefined;
      sectionAction = merged.size > inherited.length ? "ADD" : "KEEP";
    }
  } else if (matchedModules.size > 0) {
    sections = [...matchedModules];
    sectionAction = "RESET"; // a message that stands entirely on its own resets scope, even if it happens to match the same sections as before
    genuineTopicSwitch = true;
  } else {
    sections = undefined; // no signal at all — fetch everything authorized, explicitly (never a silent undefined that also blanks usedModules downstream)
    sectionAction = "RESET";
  }

  let preset: DateRangePreset;
  let customFrom: string | undefined;
  let customTo: string | undefined;
  let periodAction: "KEEP" | "CHANGE";
  if (explicitPeriod) {
    preset = explicitPeriod.preset; customFrom = explicitPeriod.customFrom; customTo = explicitPeriod.customTo;
    periodAction = "CHANGE";
  } else if (input.lastPreset && !genuineTopicSwitch) {
    preset = input.lastPreset; customFrom = input.lastCustomFrom ?? undefined; customTo = input.lastCustomTo ?? undefined;
    periodAction = "KEEP";
  } else {
    // Either there's nothing to inherit, or (2026-09-16 fix) this message named its OWN topic —
    // a period scoped to the PREVIOUS topic must never silently answer a genuinely new one; "today"
    // is the same safe default every fresh conversation already starts from.
    preset = "today";
    periodAction = "KEEP"; // still "KEEP" in the analytics sense (no explicit period was requested this turn) — only the SOURCE of the default changed, never surfaced differently to the caller
  }

  return { sections, sectionAction, preset, customFrom, customTo, periodAction };
}

// ---- Entity scope (branch / supplier) ----
//
// Deliberately runs AFTER getBusinessContext, matching only names that call already returned for
// THIS user, THIS turn — never a separate lookup, never a broader name list than what permission
// filtering already cleared. This is what makes it safe to run unconditionally, even for a
// branch-restricted user: a restricted caller's `branches.rows` already contains only their own
// authorized branch(es) (see lib/aiContext.ts's buildBranches), so there is no unauthorized name
// for this matcher to ever find, let alone surface — "what about the other branches" simply has
// nothing to match against and falls through to RESET (empty scope), the same as any other
// no-signal turn.
export type EntityRef = { id?: string; name: string };
export type EntityScope = { branch: EntityRef[]; supplier: EntityRef[]; customer: EntityRef[]; declarer: EntityRef[] };

export const EMPTY_ENTITY_SCOPE: EntityScope = { branch: [], supplier: [], customer: [], declarer: [] };

function isEmptyScope(s: EntityScope | null | undefined): boolean {
  return !s || (s.branch.length === 0 && s.supplier.length === 0 && s.customer.length === 0 && s.declarer.length === 0);
}

// Matches a candidate's name against the question text in either direction — "Luilu" (question)
// against "Luilu 1" (real branch name) needs a substring match, not equality; a short candidate
// word under 3 characters is skipped so this never fires on stray letters.
function matchNames(question: string, candidates: EntityRef[]): EntityRef[] {
  const q = ` ${question.toLowerCase().replace(/[^a-z0-9\s]/g, " ")} `;
  const matched: EntityRef[] = [];
  for (const c of candidates) {
    const nameLower = c.name.toLowerCase();
    if (nameLower.length < 3) continue; // too short to match safely (avoids noise on single-letter/very short real names)
    const nameWords = nameLower.split(/\s+/).filter((w) => w.length >= 3);
    const hit = q.includes(` ${nameLower} `) || q.includes(nameLower) || nameWords.some((w) => q.includes(` ${w} `));
    if (hit) matched.push(c);
  }
  return matched;
}

export type EntityAction = "KEEP" | "CHANGE" | "RESET";

export function resolveEntityScope(input: {
  question: string;
  candidates: { branches: EntityRef[]; suppliers: EntityRef[]; customers: EntityRef[]; declarers: EntityRef[] };
  lastScope?: EntityScope | null;
  wasFollowUp: boolean;
}): { scope: EntityScope; action: EntityAction } {
  const matchedBranches = matchNames(input.question, input.candidates.branches);
  const matchedSuppliers = matchNames(input.question, input.candidates.suppliers);
  const matchedCustomers = matchNames(input.question, input.candidates.customers);
  const matchedDeclarers = matchNames(input.question, input.candidates.declarers);

  if (matchedBranches.length > 0 || matchedSuppliers.length > 0 || matchedCustomers.length > 0 || matchedDeclarers.length > 0) {
    // The question names its own entity — this always wins, follow-up or not. A named branch is
    // never ambiguous, and a genuine topic switch to a newly-named entity (e.g. "Luilu" then
    // "What about Lupundu?") must change scope even when the surrounding module scope (branches)
    // stays the same. When more than one candidate matches (e.g. two customers named "Ahmed"),
    // ALL matches are carried through, never silently narrowed to one — entityScopeHint below
    // renders an explicit ambiguity warning in that case, and the model is instructed (see
    // lib/ai.ts's hard rules) to ask the user which one they mean rather than guess.
    return { scope: { branch: matchedBranches, supplier: matchedSuppliers, customer: matchedCustomers, declarer: matchedDeclarers }, action: "CHANGE" };
  }
  if (input.wasFollowUp && !isEmptyScope(input.lastScope)) {
    // No entity named in THIS message, but it's a follow-up and a specific entity was already
    // being discussed — "their opening balances" / "what about them" inherit it unchanged.
    return { scope: input.lastScope as EntityScope, action: "KEEP" };
  }
  // Nothing named, and either not a follow-up or nothing to inherit — a generic, entity-agnostic
  // question ("How are the branches performing?") has no single entity to narrow to.
  return { scope: EMPTY_ENTITY_SCOPE, action: "RESET" };
}

// Renders the resolved scope as one short, clearly-labeled prompt line — never presented as a
// fact (the model is told explicitly to verify against the data, not trust this blindly), purely
// a pointer to help it resolve "them"/"that branch" against the right row when the data alone
// doesn't disambiguate.
export function entityScopeHint(scope: EntityScope): string | null {
  const parts: string[] = [];
  if (scope.branch.length) parts.push(`branch: ${scope.branch.map((b) => b.name).join(", ")}`);
  if (scope.supplier.length) parts.push(`supplier: ${scope.supplier.map((s) => s.name).join(", ")}`);
  if (scope.customer.length) parts.push(`customer: ${scope.customer.map((c) => c.name).join(", ")}`);
  if (scope.declarer.length) parts.push(`declarer: ${scope.declarer.map((d) => d.name).join(", ")}`);
  if (!parts.length) return null;
  // A single matched entity of any type is an unambiguous focus; 2+ matches of the SAME type
  // (e.g. "Ahmed" matching both "Ahmed Ali" and "Ahmed Traders") is a genuine name collision the
  // model must not silently resolve on its own — surfaced here as an explicit instruction rather
  // than left implicit in a plain name list, since the model otherwise has no reliable signal that
  // multiple DIFFERENT real records matched the same fragment.
  const ambiguousKinds = (["branch", "supplier", "customer", "declarer"] as const).filter((k) => scope[k].length > 1);
  const ambiguityNote = ambiguousKinds.length
    ? ` AMBIGUOUS: more than one ${ambiguousKinds.join("/")} name matched — do not guess which one the user means; ask them to specify (e.g. by full name).`
    : "";
  return `Conversation is currently focused on — ${parts.join("; ")}. This is a carried-over hint, not a fact: verify against the data below and prefer the data if they disagree.${ambiguityNote}`;
}
