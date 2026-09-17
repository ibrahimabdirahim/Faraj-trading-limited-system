import "server-only";
// Faraj AI — Phase 8 (Analytics). The only file that writes to AiUsageLog. Deliberately isolated
// from the actual chat response path: a failure here must never surface to the user or block an
// answer — every call site wraps this in its own try/catch (see app/aiActions.ts) and this file
// never throws outward either, as a second layer of the same guarantee.
import { prisma } from "./db";
import type { AnalyticsIntent } from "./aiIntent";
import type { SectionKey } from "./aiContext";
import type { Prisma } from "@prisma/client";
import { startOfToday, addDays } from "./metrics";
import { parseZonedDateTime } from "./timezone";
import { fmtDateInput, parseBusinessDate } from "./format";

const MONTH_NAMES_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export async function logAiUsage(input: {
  userId: string;
  intent: AnalyticsIntent;
  module: SectionKey | null;
  inputMethod: "text" | "voice";
  usedLocalOnly: boolean;
  responseMs: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  ok: boolean;
}): Promise<void> {
  try {
    await prisma.aiUsageLog.create({
      data: {
        userId: input.userId,
        intent: input.intent,
        module: input.module,
        inputMethod: input.inputMethod,
        usedLocalOnly: input.usedLocalOnly,
        responseMs: input.responseMs,
        inputTokens: input.inputTokens ?? null,
        outputTokens: input.outputTokens ?? null,
        ok: input.ok,
      },
    });
  } catch {
    // Never let a logging failure break the actual chat response — this is best-effort telemetry.
  }
}

// PLACEHOLDER per-token pricing — I could not confirm exact current Claude Sonnet 5 pricing from
// a reliable source, so these two constants are a stand-in, not a verified figure. Update them
// from Anthropic's current published pricing before trusting estimateCostUsd()'s output for any
// real budgeting decision. The raw token counts logged in AiUsageLog (inputTokens/outputTokens)
// are exact, straight from Anthropic's own API response — only this USD conversion is unverified.
const INPUT_PRICE_PER_MILLION_USD = 3; // TODO: confirm against Anthropic's current pricing page
const OUTPUT_PRICE_PER_MILLION_USD = 15; // TODO: confirm against Anthropic's current pricing page

export function estimateCostUsd(inputTokens: number, outputTokens: number): number {
  return (inputTokens / 1_000_000) * INPUT_PRICE_PER_MILLION_USD + (outputTokens / 1_000_000) * OUTPUT_PRICE_PER_MILLION_USD;
}

// ============================================================================
// Faraj AI Analytics (2026-09-04) — the "future administrator-facing insights view" this file's
// own header comment already anticipated. Read-only: every figure below is derived purely from
// AiUsageLog rows that already exist (via logAiUsage above); nothing here writes, and nothing
// here changes what askFarajAI itself does. Treats each AiUsageLog row as exactly ONE AI
// request — there is no "original vs converted" duplication in this table (unlike a financial
// transaction that can have a settlement/conversion counterpart elsewhere in this app), so no
// special double-counting guard is needed here.
//
// `ok` is this table's own, already-established success flag (see logAiUsage's own `ok: boolean`
// param, set by every askFarajAI call site) — reused as-is as "successful" throughout; nothing
// else in the schema represents success/failure, so this is not a guess.
//
// Aggregation strategy: COUNT/AVG/SUM/MIN/MAX/GROUP BY all use Prisma's own aggregate/groupBy
// (real database-side aggregation, never a full table scan into JS). The one exception is the
// daily/hourly trend bucket and the P95 response time — Prisma has no query-builder support for
// date-bucketing or percentiles, and this codebase has no existing raw-SQL($queryRaw) precedent
// to extend, so introducing one here (a new pattern, for a lightweight read-only admin page)
// would add more risk than it saves. Instead, exactly the 3 narrow columns those two figures
// need (createdAt, ok, responseMs) are fetched once for the selected range and reduced in JS —
// still a single query, still nothing shipped to the browser except the final aggregated
// numbers, and AiUsageLog is small, best-effort telemetry (no prompt/response text), never the
// "hundreds of thousands of rows" case this tradeoff would matter for.

export type FarajAIIntentStat = {
  intent: string; count: number; pct: number; successCount: number; failureCount: number; successRate: number | null;
};

export type FarajAITrendPoint = { bucket: string; label: string; total: number; successful: number; failed: number };

export type FarajAIRecentActivity = {
  id: string; createdAt: Date; intent: string; module: string | null; ok: boolean;
  responseMs: number | null; inputTokens: number | null; outputTokens: number | null; usedLocalOnly: boolean; inputMethod: string;
};

export type FarajAIAnalytics = {
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  successRate: number | null; // null when totalRequests === 0 — never a misleading 0%
  failureRate: number | null;
  localHandlingRate: number | null;
  averageResponseMs: number | null; // excludes rows with a null responseMs
  responseTimeSampleCount: number;
  fastestResponseMs: number | null;
  slowestResponseMs: number | null;
  p95ResponseMs: number | null;
  totalInputTokens: number | null; // null when no row in range has inputTokens data at all
  totalOutputTokens: number | null; // null when no row in range has outputTokens data at all — a
  // genuinely separate count from totalInputTokens' (logAiUsage stores the two independently, so
  // a row can in principle have one set and the other null; each total is gated by its OWN
  // field's non-null count, never the other field's, so neither can show a fabricated 0).
  tokenSampleCount: number; // rows with EITHER inputTokens or outputTokens present — display-only
  topIntent: { intent: string; count: number } | null;
  intentBreakdown: FarajAIIntentStat[]; // sorted by count desc
  trend: FarajAITrendPoint[]; // hourly if the range spans <= 1 day, daily otherwise
  trendGranularity: "hour" | "day";
  recentActivity: FarajAIRecentActivity[];
};

// This page's own date-range presets — deliberately NOT lib/metrics.ts's DateRangePreset
// ("today"|"yesterday"|"week"|"month"|"lastMonth"|"year"|"custom"): this page needs rolling
// windows (Last 7/30 Days) and an unbounded "All Time" that no other report in this app needs,
// so reusing that exact union (or adding these values to it) would change a type shared by every
// other report/statement page. The URL-state mechanism itself (useDateRangeFilter) is still
// fully reused — see lib/useUrlFilters.ts, made generic for exactly this case.
export type FarajAIAnalyticsPreset = "today" | "last7" | "last30" | "thisMonth" | "allTime" | "custom";

// range: null means "All Time" — no createdAt filter at all, matching how this app's other
// unbounded reports (e.g. outstandingBalanceTable) represent "no period selected" as literally
// no date predicate, never a magic sentinel date.
// AiUsageLog.createdAt is a genuine system TIMESTAMP, not a business date — every boundary this
// function returns must be the real ZONED INSTANT of a calendar day's midnight in `tz` (via
// parseZonedDateTime), never that day's UTC-midnight BUSINESS-DATE representation (startOfToday/
// addDays), which would silently shift the `createdAt` filter by the timezone's own UTC offset
// (2 hours for CAT) — see docs/DATE_TIME_ARCHITECTURE.md's Business Date vs Timestamp split.
// startOfToday(tz)/addDays are still used internally purely as CALENDAR arithmetic (correctly
// resolving which civil day is "today," "7 days ago," "start of this month" in `tz`) — each
// resulting calendar day is then converted to its own zoned-instant midnight via
// parseZonedDateTime before being returned. (2026-09-17 "Fix and Standardize All Date Handling")
function zonedMidnightOf(businessDate: Date, tz: string): Date {
  return parseZonedDateTime(fmtDateInput(businessDate), "00:00", tz);
}

export function resolveFarajAIAnalyticsRange(preset: FarajAIAnalyticsPreset, tz: string, customFrom?: string, customTo?: string): { range: { from: Date; to: Date } | null; label: string } {
  const today = startOfToday(tz);
  if (preset === "today") return { range: { from: zonedMidnightOf(today, tz), to: zonedMidnightOf(addDays(today, 1), tz) }, label: "Today" };
  if (preset === "last7") return { range: { from: zonedMidnightOf(addDays(today, -6), tz), to: zonedMidnightOf(addDays(today, 1), tz) }, label: "Last 7 Days" };
  if (preset === "last30") return { range: { from: zonedMidnightOf(addDays(today, -29), tz), to: zonedMidnightOf(addDays(today, 1), tz) }, label: "Last 30 Days" };
  if (preset === "thisMonth") {
    const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    const label = `${MONTH_NAMES_FULL[monthStart.getUTCMonth()]} ${monthStart.getUTCFullYear()}`;
    return { range: { from: zonedMidnightOf(monthStart, tz), to: zonedMidnightOf(addDays(today, 1), tz) }, label };
  }
  if (preset === "custom" && customFrom && customTo) {
    const from = parseZonedDateTime(customFrom, "00:00", tz);
    const to = zonedMidnightOf(addDays(parseBusinessDate(customTo), 1), tz);
    return { range: { from, to }, label: customFrom === customTo ? customFrom : `${customFrom} → ${customTo}` };
  }
  return { range: null, label: "All Time" }; // "allTime", or a custom range missing its dates
}

function pct(numerator: number, denominator: number): number | null {
  return denominator > 0 ? Math.round((numerator / denominator) * 1000) / 10 : null;
}

// P95 via the standard "nearest-rank" method over a sorted sample — fine for an admin-facing
// telemetry figure (not a financial calculation); matches what PERCENTILE_CONT would return for
// a dataset without ties, within rounding.
function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

export async function getFarajAIAnalytics(range: { from: Date; to: Date } | null): Promise<FarajAIAnalytics> {
  const where: Prisma.AiUsageLogWhereInput = range ? { createdAt: { gte: range.from, lt: range.to } } : {};

  const [totalRequests, successfulRequests, localOnlyCount, responseAgg, tokenAgg, intentGroups, intentSuccessGroups, recentActivity, trendRows] = await Promise.all([
    prisma.aiUsageLog.count({ where }),
    prisma.aiUsageLog.count({ where: { ...where, ok: true } }),
    prisma.aiUsageLog.count({ where: { ...where, usedLocalOnly: true } }),
    prisma.aiUsageLog.aggregate({ where, _avg: { responseMs: true }, _min: { responseMs: true }, _max: { responseMs: true }, _count: { responseMs: true } }),
    prisma.aiUsageLog.aggregate({ where, _sum: { inputTokens: true, outputTokens: true }, _count: { inputTokens: true, outputTokens: true } }),
    prisma.aiUsageLog.groupBy({ by: ["intent"], where, _count: { _all: true } }),
    prisma.aiUsageLog.groupBy({ by: ["intent"], where: { ...where, ok: true }, _count: { _all: true } }),
    prisma.aiUsageLog.findMany({
      where, orderBy: { createdAt: "desc" }, take: 25,
      select: { id: true, createdAt: true, intent: true, module: true, ok: true, responseMs: true, inputTokens: true, outputTokens: true, usedLocalOnly: true, inputMethod: true },
    }),
    // Narrow, single-query fetch — see this function's own header comment for why this is JS-side
    // rather than raw SQL.
    prisma.aiUsageLog.findMany({ where, select: { createdAt: true, ok: true, responseMs: true } }),
  ]);

  const failedRequests = totalRequests - successfulRequests;
  const successByIntent = new Map(intentSuccessGroups.map((g) => [g.intent, g._count._all]));
  const intentBreakdown: FarajAIIntentStat[] = intentGroups
    .map((g) => {
      const successCount = successByIntent.get(g.intent) ?? 0;
      const failureCount = g._count._all - successCount;
      return { intent: g.intent, count: g._count._all, pct: pct(g._count._all, totalRequests) ?? 0, successCount, failureCount, successRate: pct(successCount, g._count._all) };
    })
    .sort((a, b) => b.count - a.count);

  // Trend bucketing — hourly for a range spanning at most a day (e.g. "Today"), daily otherwise.
  // "All Time" (range === null) always buckets by day, matching every other multi-day case.
  const spanMs = range ? range.to.getTime() - range.from.getTime() : Infinity;
  const granularity: "hour" | "day" = spanMs <= 24 * 60 * 60 * 1000 ? "hour" : "day";
  const bucketKey = (d: Date) => granularity === "hour"
    ? `${d.toISOString().slice(0, 13)}:00`
    : d.toISOString().slice(0, 10);
  // Both bucketKey and bucketLabel must agree on the SAME calendar (UTC) — bucketKey groups by
  // the UTC hour/day via toISOString(). Re-parsing that key with `new Date(key)` (no "Z" suffix)
  // would be a real bug: per the JS spec, a date-time string with no timezone offset is parsed
  // as LOCAL time, so on any server not running in UTC the label would silently show a different
  // hour/day than the one rows were actually grouped into. Appending "Z" and formatting with
  // `timeZone: "UTC"` keeps grouping and label self-consistent regardless of server timezone.
  const bucketLabel = (key: string) => granularity === "hour"
    ? new Date(key + ":00Z").toLocaleTimeString("en-US", { hour: "numeric", timeZone: "UTC" })
    : new Date(key + "T00:00:00Z").toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });

  const buckets = new Map<string, { total: number; successful: number; failed: number }>();
  for (const r of trendRows) {
    const key = bucketKey(r.createdAt);
    const b = buckets.get(key) ?? { total: 0, successful: 0, failed: 0 };
    b.total += 1;
    if (r.ok) b.successful += 1; else b.failed += 1;
    buckets.set(key, b);
  }
  const trend: FarajAITrendPoint[] = [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([bucket, v]) => ({ bucket, label: bucketLabel(bucket), ...v }));

  const responseMsValues = trendRows.map((r) => r.responseMs).filter((v): v is number => v != null).sort((a, b) => a - b);

  return {
    totalRequests, successfulRequests, failedRequests,
    successRate: pct(successfulRequests, totalRequests),
    failureRate: pct(failedRequests, totalRequests),
    localHandlingRate: pct(localOnlyCount, totalRequests),
    averageResponseMs: responseAgg._avg.responseMs != null ? Math.round(responseAgg._avg.responseMs) : null,
    responseTimeSampleCount: responseAgg._count.responseMs,
    fastestResponseMs: responseAgg._min.responseMs,
    slowestResponseMs: responseAgg._max.responseMs,
    p95ResponseMs: percentile(responseMsValues, 95),
    totalInputTokens: tokenAgg._count.inputTokens > 0 ? (tokenAgg._sum.inputTokens ?? 0) : null,
    totalOutputTokens: tokenAgg._count.outputTokens > 0 ? (tokenAgg._sum.outputTokens ?? 0) : null,
    // The larger of the two independent sample sizes — a display-only "do we have any token data
    // at all" indicator (gates whether the UI shows the Tokens card), not itself used to gate
    // either total above.
    tokenSampleCount: Math.max(tokenAgg._count.inputTokens, tokenAgg._count.outputTokens),
    topIntent: intentBreakdown[0] ? { intent: intentBreakdown[0].intent, count: intentBreakdown[0].count } : null,
    intentBreakdown,
    trend, trendGranularity: granularity,
    recentActivity,
  };
}
