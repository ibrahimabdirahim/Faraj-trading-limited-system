// When the Customer/Branch account convention changed to "positive = owes Faraj" (the commit that
// carried it, 4a96c3a, 2026-09-21T22:04:23+03:00; it went live on the deploy that followed).
//
// SavedStatement and GeneratedReport are LOCKED issued documents — they are never rewritten. A
// document generated before this moment therefore still carries Branch/Customer figures in
// whatever convention applied when it was issued (negative = owes, or — 2026-09-18 to 2026-09-21 —
// the mirrored statement display). This module only CLASSIFIES a document from its own kind/slug
// and generatedAt so the viewer can say so; it reads and changes nothing in the document.
// Pure: no database, no "server-only".
export const BALANCE_CONVENTION_CHANGED_AT = new Date("2026-09-21T19:04:23.000Z");

// Report slugs whose locked figures include a Branch or Customer balance.
const AFFECTED_REPORT_SLUGS = new Set(["branch-settlement", "customer-balance", "general"]);

export function isPreviousConventionStatement(kind: string, generatedAt: Date): boolean {
  return (kind === "branch" || kind === "customer") && generatedAt < BALANCE_CONVENTION_CHANGED_AT;
}

export function isPreviousConventionReport(slug: string, generatedAt: Date): boolean {
  return AFFECTED_REPORT_SLUGS.has(slug) && generatedAt < BALANCE_CONVENTION_CHANGED_AT;
}

export const PREVIOUS_CONVENTION_NOTICE =
  "Historical document — issued under the previous balance convention. Its Branch/Customer balances are shown exactly as issued and may carry the opposite sign to today's figures (today: positive = owes Faraj). Generate a new statement or report for current figures.";
