// Faraj AI — Phase 2 (Data Quality Intelligence & Validation).
//
// Pure functions only: no Prisma, no "server-only", no Anthropic calls, no fetch — every check
// here operates ONLY on a BusinessContext object that lib/aiContext.ts already built for this
// exact caller, this exact turn. That's the whole security model: this file has no way to reach
// an unauthorized branch/supplier/task, because it has no way to reach the database at all — it
// can only ever see what's already sitting in the object it was handed. See SECURITY REQUIREMENTS
// in the phase spec this file implements.
//
// CORE PRINCIPLE this file exists to enforce: "missing" and "zero" are never the same fact.
// getBranchComparison's `lastReportStatus` already distinguishes "approved" (a real report, its
// revenue is a confirmed number, possibly a confirmed zero) from "missing" (no report at all,
// revenue defaults to 0 purely as a display fallback, never a business fact) — this file's job is
// to make that distinction impossible for the model to miss, by surfacing it as its own labeled
// section of the prompt rather than leaving it implicit in a number that reads the same either way.
import type { BusinessContext, SectionKey } from "./aiContext";

export type DataQualityStatus = "reliable" | "partial" | "missing" | "inconsistent" | "warning";

export type DataQualityCategory =
  | "missing_report" | "missing_data" | "partial_data" | "negative_balance"
  | "overpayment" | "date_issue" | "inconsistent_data" | "suspicious_zero";

export type DataQualitySeverity = "info" | "warning" | "critical";

export type DataQualityIssue = {
  id: string;
  severity: DataQualitySeverity;
  category: DataQualityCategory;
  message: string;
  affectedModule?: SectionKey;
  affectedEntity?: string;
};

export type DataQualityResult = {
  overallStatus: DataQualityStatus;
  issues: DataQualityIssue[];
  summary: string;
};

let nextId = 0;
function issue(i: Omit<DataQualityIssue, "id">): DataQualityIssue {
  nextId += 1;
  return { id: `dq-${nextId}`, ...i };
}
// Deterministic ids matter for unit tests (asserting "this exact issue fired") more than for the
// prompt itself (the model never sees `id`) — reset between top-level calls so two independent
// assessRuns in the same process don't produce ids that look like they depend on call order.
function resetIds(): void { nextId = 0; }

// ---- CHECK 1 + 2 + 3 — branch report completeness, partial coverage, suspicious zero ----
// All three read the exact same `branches.rows` the model is already given; nothing here changes
// what a row's own `lastReportStatus`/`revenueCdf`/`revenueUsd`/`cashOpeningCdf` mean.
function checkBranches(branches: NonNullable<BusinessContext["branches"]>): DataQualityIssue[] {
  const out: DataQualityIssue[] = [];
  const rows = branches.rows;
  const missingRows = rows.filter((r) => r.lastReportStatus === "missing");
  const reportingRows = rows.filter((r) => r.lastReportStatus === "approved");

  // CHECK 1 — missing reports are never silently read as zero activity. One issue per missing
  // branch (affectedEntity uses the branch's own name — already authorized, already in the row).
  for (const r of missingRows) {
    out.push(issue({
      severity: "warning", category: "missing_report", affectedModule: "branches", affectedEntity: r.name,
      message: `${r.name} has no daily report for this period — its activity is unrecorded, not confirmed zero.`,
    }));
  }

  // CHECK 2 — partial branch coverage: some, but not all, authorized branches reported.
  if (rows.length > 0 && missingRows.length > 0 && missingRows.length < rows.length) {
    out.push(issue({
      severity: "warning", category: "partial_data", affectedModule: "branches",
      message: `These branch figures are based on ${reportingRows.length} of ${rows.length} authorized branches' reports — ${missingRows.length} ${missingRows.length === 1 ? "has" : "have"} not reported yet (${missingRows.map((r) => r.name).join(", ")}).`,
    }));
  } else if (rows.length > 0 && missingRows.length === rows.length) {
    // A total gap, not a contradiction — "critical" severity is reserved for genuine logical
    // conflicts (see checkBranchConflicts below); this is "warning" so deriveOverallStatus can
    // tell "everything is missing" apart from "something doesn't add up."
    out.push(issue({
      severity: "warning", category: "missing_data", affectedModule: "branches",
      message: `None of the ${rows.length} authorized branches have a report for this period — there is no reliable branch activity figure to report yet.`,
    }));
  }

  // CHECK 3 — suspicious zero: a real approved report, a real recorded opening position (cash or
  // goods), yet every activity figure reads zero. Flagged as a review-worthy anomaly, never as an
  // error, fraud, or system failure — the exact wording the spec requires.
  for (const r of reportingRows) {
    const hasOpening = r.cashOpeningCdf !== 0 || r.cashOpeningUsd !== 0 || (r.goodsOpeningRecordExists && (r.goodsOpeningCdf !== 0 || r.goodsOpeningUsd !== 0));
    const allZero = r.revenueCdf === 0 && r.revenueUsd === 0;
    if (hasOpening && allZero) {
      out.push(issue({
        severity: "warning", category: "suspicious_zero", affectedModule: "branches", affectedEntity: r.name,
        message: `${r.name} reported activity is zero despite an opening balance being recorded. This may be correct, but it's worth reviewing.`,
      }));
    }
  }

  return out;
}

// ---- CHECK 4 + 5 — negative balances / overpayments ----
// Suppliers: topBalances.balanceCdf/Usd is already SIGNED (see lib/aiContext.ts's own comment —
// never clamped or abs()'d). A negative supplier balance IS, by this app's own foldOpeningBalance
// formula (opening + purchased - paid - settled), the exact condition "paid more than owed" —
// there's no separate obligation/payment pair in BusinessContext to independently recompute
// "overpayment" from, so this file treats the sign of the SAME canonical balance as the signal
// for both checks, categorized differently depending on which entity carries it (never a second
// calculation — see the category comments below for the disclosed reasoning).
function checkSupplierBalances(suppliers: NonNullable<BusinessContext["suppliers"]>): DataQualityIssue[] {
  const out: DataQualityIssue[] = [];
  for (const s of suppliers.topBalances) {
    if (s.balanceCdf < 0 || s.balanceUsd < 0) {
      const parts: string[] = [];
      if (s.balanceCdf < 0) parts.push(`${s.balanceCdf.toLocaleString()} CDF`);
      if (s.balanceUsd < 0) parts.push(`${s.balanceUsd.toLocaleString()} USD`);
      out.push(issue({
        severity: "warning", category: "overpayment", affectedModule: "suppliers", affectedEntity: s.name,
        message: `${s.name} has a negative balance (${parts.join(", ")}) — this is an overpayment/credit, not a debt. Never report it as a positive amount owed.`,
      }));
    }
    // CHECK 9 companion — a supplier's own `status` label ("paid") directly contradicting its
    // own signed balance (still owed, in either direction) is a real, already-authorized
    // inconsistency, not a guess about data outside this context.
    if (s.status === "paid" && (s.balanceCdf !== 0 || s.balanceUsd !== 0)) {
      out.push(issue({
        severity: "warning", category: "inconsistent_data", affectedModule: "suppliers", affectedEntity: s.name,
        message: `${s.name} is labeled "paid" but still shows a balance (${s.balanceCdf.toLocaleString()} CDF, ${s.balanceUsd.toLocaleString()} USD) — treat the balance as authoritative, not the label.`,
      }));
    }
  }
  return out;
}

// Branch goods ledger sign convention (confirmed 2026-08-29, opposite of the Supplier balance
// convention checked above): NEGATIVE = the branch owes the company (the ordinary, expected
// state for a branch that has been dispatched goods it hasn't fully paid back yet — not flagged
// here, since flagging every branch's normal debt would be pure noise). POSITIVE is the
// noteworthy, unusual case — the branch has paid back more than it was dispatched, a credit/
// overpayment position, same signed-value principle as the Supplier check above but the OPPOSITE
// sign, categorized as negative_balance for historical continuity of the category name even
// though the trigger here is a positive figure.
function checkBranchGoodsBalances(branches: NonNullable<BusinessContext["branches"]>): DataQualityIssue[] {
  const out: DataQualityIssue[] = [];
  for (const r of branches.rows) {
    if (r.goodsOutstandingCdf > 0 || r.goodsOutstandingUsd > 0) {
      const parts: string[] = [];
      if (r.goodsOutstandingCdf > 0) parts.push(`${r.goodsOutstandingCdf.toLocaleString()} CDF`);
      if (r.goodsOutstandingUsd > 0) parts.push(`${r.goodsOutstandingUsd.toLocaleString()} USD`);
      out.push(issue({
        severity: "info", category: "negative_balance", affectedModule: "branches", affectedEntity: r.name,
        message: `${r.name}'s goods balance is positive (${parts.join(", ")}) — a credit position (paid back more than dispatched), not an amount owed.`,
      }));
    }
  }
  return out;
}

// ---- CHECK 6 — missing opening balance ----
// Goods side: real, always-available signal (goodsOpeningRecordExists — see lib/aiContext.ts's
// own comment on why this required one additive, non-financial field). Cash side: DISCLOSED
// LIMITATION — getBranchOpeningPositionForMonthlyProfit (lib/metrics.ts) already collapses "no
// BranchOpeningBalance row" and "row exists with amount 0" to the same number before it ever
// reaches BusinessContext, and Phase 2 is explicitly barred from adding a new query to recover
// that distinction (see this file's own top-of-file comment). A cash-opening reading of exactly
// zero is flagged at "info" severity as POSSIBLY unrecorded, worded honestly as an open question
// rather than a confident claim either way — never silently presented as a confirmed zero.
function checkOpeningBalances(branches: NonNullable<BusinessContext["branches"]>): DataQualityIssue[] {
  const out: DataQualityIssue[] = [];
  for (const r of branches.rows) {
    if (!r.goodsOpeningRecordExists) {
      out.push(issue({
        severity: "info", category: "missing_data", affectedModule: "branches", affectedEntity: r.name,
        message: `${r.name} has no recorded goods opening balance — treat its goods figures as unavailable for that starting point, not zero.`,
      }));
    }
    if (r.cashOpeningCdf === 0 && r.cashOpeningUsd === 0) {
      out.push(issue({
        severity: "info", category: "missing_data", affectedModule: "branches", affectedEntity: r.name,
        message: `${r.name}'s cash opening balance reads as 0 — this may be a genuine zero or simply unrecorded; the two can't be told apart from the data available here.`,
      }));
    }
  }
  return out;
}

// ---- CHECK 7 — goods dispatched / distribution data ----
// distributedQty/receivedQty are transaction SUMS (see lib/aiContext.ts's own comment: a branch
// with no distribution rows genuinely has zero, never "unknown" — the underlying function omits
// only branches with no rows, which is the same fact as zero, not a missing-record ambiguity like
// check 6's). So this check's only real job is the SECTION-level question: was inventory/
// distribution data fetched at all for this turn (module-scoped — see check 10).
function checkInventorySection(inventory: NonNullable<BusinessContext["inventory"]>): DataQualityIssue[] {
  const out: DataQualityIssue[] = [];
  if (inventory.totalProducts === undefined) {
    out.push(issue({
      severity: "info", category: "missing_data", affectedModule: "inventory",
      message: "Product-catalog and top-mover figures aren't available in what was authorized for this question (a separate permission from general inventory visibility) — don't imply zero movement.",
    }));
  }
  return out;
}

// ---- CHECK 8 — date / period quality ----
// `now` is injectable so this stays independently unit-testable against a fixed reference time —
// the only concession to "pure" here, matching the same convention lib/taskTypes.ts's own
// isTaskOverdue/isTaskDueToday already use (their notion of "today" is likewise wall-clock-
// relative, not a database read).
export function checkPeriodQuality(context: Pick<BusinessContext, "from" | "to" | "periodLabel">, now: Date = new Date()): DataQualityIssue[] {
  const out: DataQualityIssue[] = [];
  const from = new Date(context.from);
  const to = new Date(context.to); // exclusive upper bound, per resolveDateRange's own convention
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from.getTime() >= to.getTime()) {
    out.push(issue({
      severity: "critical", category: "date_issue",
      message: `The requested period ("${context.periodLabel}") could not be resolved to a valid range — treat any figures for it as unreliable.`,
    }));
    return out;
  }
  if (from.getTime() > now.getTime()) {
    out.push(issue({
      severity: "warning", category: "date_issue",
      message: `"${context.periodLabel}" is entirely in the future — there is no business activity to report for it yet.`,
    }));
  } else if (to.getTime() > now.getTime()) {
    // The period's exclusive end is still ahead of "now" — some or all of it hasn't happened yet,
    // so totals can still change as more reports come in today.
    out.push(issue({
      severity: "info", category: "date_issue",
      message: `"${context.periodLabel}" is still in progress — totals may change as more reports are submitted before it ends.`,
    }));
  }
  return out;
}

// ---- CHECK 9 — data conflicts (the rest, beyond the supplier paid/balance one already folded
// into checkSupplierBalances above) ----
// "Approved" but the branch's own reportsSubmitted count is 0 is a direct, structural
// contradiction inside a single already-authorized row — never a guess about data outside it.
function checkBranchConflicts(branches: NonNullable<BusinessContext["branches"]>): DataQualityIssue[] {
  const out: DataQualityIssue[] = [];
  for (const r of branches.rows) {
    if (r.lastReportStatus === "approved" && r.reportsSubmitted === 0) {
      out.push(issue({
        severity: "critical", category: "inconsistent_data", affectedModule: "branches", affectedEntity: r.name,
        message: `${r.name} shows an approved report but a submitted-report count of 0 for this period — these two facts conflict; don't present either confidently.`,
      }));
    }
  }
  return out;
}

// Aggregate count vs. the detailed rows list disagreeing is only a real conflict when `rows`
// genuinely holds every matching record — both tasks.rows and goals.rows are capped (30 and 15
// respectively, see lib/aiContext.ts), so once a section is at its cap the aggregate count is
// expected to exceed what's enumerable in `rows`, and that expected gap must never be flagged as
// a contradiction.
function checkTaskConflicts(tasks: NonNullable<BusinessContext["tasks"]>): DataQualityIssue[] {
  const CAP = 30;
  if (tasks.rows.length >= CAP) return [];
  const rowsOverdueCount = tasks.rows.filter((t) => t.overdue).length;
  if (rowsOverdueCount !== tasks.overdueCount) {
    return [issue({
      severity: "warning", category: "inconsistent_data", affectedModule: "tasks",
      message: `The reported overdue-task count (${tasks.overdueCount}) doesn't match the number of overdue tasks actually listed (${rowsOverdueCount}) — treat the individual task list as the more detailed source.`,
    })];
  }
  return [];
}

function checkGoalConflicts(goals: NonNullable<BusinessContext["goals"]>): DataQualityIssue[] {
  const CAP = 15;
  if (goals.rows.length >= CAP) return [];
  const rowsAtRiskCount = goals.rows.filter((g) => g.status === "at_risk").length;
  if (rowsAtRiskCount !== goals.atRiskCount) {
    return [issue({
      severity: "warning", category: "inconsistent_data", affectedModule: "goals",
      message: `The reported at-risk goal count (${goals.atRiskCount}) doesn't match the number of at-risk goals actually listed (${rowsAtRiskCount}) — treat the individual goal list as the more detailed source.`,
    })];
  }
  return [];
}

// ---- Composition ----

// Which modules a given check family belongs to — mirrors Phase 1's own SectionKey vocabulary
// exactly (lib/aiContext.ts / lib/aiIntent.ts), so "module-scoped" here means the same thing it
// already means everywhere else in this pipeline.
function inScope(scope: SectionKey[] | undefined, key: SectionKey): boolean {
  return !scope || scope.includes(key);
}

// The one entry point app/aiActions.ts / lib/ai.ts call. `scope`, when given, is the exact same
// `sections` allow-list already used to decide what to FETCH (see
// lib/aiConversationContext.ts's resolveSectionsAndPeriod) — reused here, not re-derived, purely
// to decide what to CHECK: a pure supplier question has no business reason to also run branch-
// report checks, per CHECK 10's own performance/privacy/prompt-size/accuracy rationale. Omitted
// (undefined) runs every check whose section is actually present in `context` — the same
// "nothing to hide, nothing extra to check" default the rest of this pipeline already uses.
export function assessDataQuality(context: BusinessContext, scope?: SectionKey[], now: Date = new Date()): DataQualityResult {
  resetIds();
  const issues: DataQualityIssue[] = [];

  if (context.branches && inScope(scope, "branches")) {
    issues.push(...checkBranches(context.branches));
    issues.push(...checkBranchGoodsBalances(context.branches));
    issues.push(...checkOpeningBalances(context.branches));
    issues.push(...checkBranchConflicts(context.branches));
  }
  if (context.suppliers && inScope(scope, "suppliers")) {
    issues.push(...checkSupplierBalances(context.suppliers));
  }
  if (context.inventory && inScope(scope, "inventory")) {
    issues.push(...checkInventorySection(context.inventory));
  }
  if (context.tasks && inScope(scope, "tasks")) {
    issues.push(...checkTaskConflicts(context.tasks));
  }
  if (context.goals && inScope(scope, "goals")) {
    issues.push(...checkGoalConflicts(context.goals));
  }
  // Period quality applies to the whole answer, not one module — always runs, cheap and always
  // relevant (an in-progress "today" matters no matter which section the question is about).
  issues.push(...checkPeriodQuality(context, now));

  const overallStatus = deriveOverallStatus(issues);
  return { overallStatus, issues, summary: summarize(overallStatus, issues) };
}

// Priority order, most consequential first: any real CONTRADICTION always wins (it undermines
// trust in the whole answer, not just one figure); then a total gap in the requested data; then
// a partial gap; then anything left over (negative balances, overpayments, suspicious zeros,
// an in-progress period) is a "warning" — present but worth qualifying, never invalidating the
// answer outright. `severity` stays purely descriptive per-issue; only `category` decides the
// roll-up, so a "critical"-severity contradiction and a "warning"-severity one both correctly
// surface as overallStatus "inconsistent" — the distinction between them is which severity the
// individual issue itself carries, not a different top-level status.
function deriveOverallStatus(issues: DataQualityIssue[]): DataQualityStatus {
  if (issues.some((i) => i.category === "inconsistent_data")) return "inconsistent";
  if (issues.some((i) => i.category === "missing_data" && i.severity === "warning")) return "missing";
  if (issues.some((i) => i.category === "partial_data")) return "partial";
  if (issues.length > 0) return "warning";
  return "reliable";
}

function summarize(status: DataQualityStatus, issues: DataQualityIssue[]): string {
  if (issues.length === 0) return "All authorized data for this answer is complete and internally consistent.";
  const critical = issues.filter((i) => i.severity === "critical").length;
  const warning = issues.filter((i) => i.severity === "warning").length;
  const info = issues.filter((i) => i.severity === "info").length;
  const parts: string[] = [];
  if (critical) parts.push(`${critical} critical`);
  if (warning) parts.push(`${warning} warning${warning === 1 ? "" : "s"}`);
  if (info) parts.push(`${info} informational note${info === 1 ? "" : "s"}`);
  return `Data quality: ${status.toUpperCase()} — ${parts.join(", ")}.`;
}

// Renders the result as the prompt's own clearly-separated "DATA QUALITY STATUS" section — never
// invented facts, purely a restatement of the issues already computed above. Returns null when
// there's nothing to say, so lib/ai.ts never appends an empty/pointless section.
export function dataQualityPromptSection(result: DataQualityResult): string | null {
  if (result.issues.length === 0) return null;
  const lines = [`DATA QUALITY STATUS: ${result.overallStatus.toUpperCase()}`, ""];
  for (const i of result.issues) lines.push(`- [${i.severity}] ${i.message}`);
  return lines.join("\n");
}
