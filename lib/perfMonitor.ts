import "server-only";

// TEMPORARY, admin-only performance instrumentation (2026-09-16 "Performance Root-Cause
// Investigation — Login + Button Clicks"). Captures real, per-stage server-side timing for the
// two flows this ticket asks about (login, and the shared authenticated-app layout every
// navigation runs through) directly on whichever environment is actually running — including
// production, which this session has no login/dashboard access to measure any other way.
//
// Deliberately NOT a new database table (no schema change, no migration) — a plain in-memory
// ring buffer, scoped to this one long-running Node process (Render `next start`, not
// per-request serverless — the same reasoning checkTaskNotifications' own throttle in
// app/actions.ts already relies on). Resets on every deploy/restart; that's fine, this is a
// rolling "what did the last N requests actually cost" window, not a permanent record. Never
// stores passwords, tokens, session values, or any field beyond a stage name + a millisecond
// number — nothing here is sensitive, but it's still only ever read through an admin-gated
// action (getPerfDiagnostics, app/actions.ts) so it doesn't need to be.
//
// Every `performance.now()`/`new Date()` call lives in THIS file, never in a Server Component's
// own body — eslint-plugin-react-hooks's `purity` rule (part of this project's Next.js lint
// config) correctly flags an impure call written directly inside a component's render function,
// since React Compiler-style analysis assumes a component body is otherwise pure. Instrumented
// call sites (app/(app)/layout.tsx, app/login/actions.ts) only ever call the opaque helpers
// below — createPerfRecorder()'s own internals are invisible to that rule.
const MAX_ENTRIES = 30;

export type PerfEntry = { at: string; totalMs: number; stages: { name: string; ms: number }[] };

const stores: Record<"login" | "layout", PerfEntry[]> = { login: [], layout: [] };

function recordPerf(category: keyof typeof stores, entry: PerfEntry) {
  const list = stores[category];
  list.push(entry);
  if (list.length > MAX_ENTRIES) list.shift();
}

export function getPerfEntries(category: keyof typeof stores): PerfEntry[] {
  return [...stores[category]].reverse(); // most recent first
}

const round1 = (n: number) => Math.round(n * 10) / 10;

// Builds up a list of named stage timings across however many `stage()` calls the caller makes
// (sequential or wrapping a `Promise.all` batch — the caller decides what counts as one stage),
// then `finish()` records the whole thing as one PerfEntry. Nothing here assumes the stages are
// independent or reorders them — it only measures whatever order the caller actually awaits in.
export function createPerfRecorder(category: keyof typeof stores) {
  const overallStart = performance.now();
  const stages: { name: string; ms: number }[] = [];
  return {
    async stage<T>(name: string, fn: () => Promise<T>): Promise<T> {
      const t0 = performance.now();
      const result = await fn();
      stages.push({ name, ms: round1(performance.now() - t0) });
      return result;
    },
    finish() {
      recordPerf(category, { at: new Date().toISOString(), totalMs: round1(performance.now() - overallStart), stages });
    },
  };
}

// ---- Broad operation coverage (2026-09-16 "Full-System Performance Investigation") ----
// Extends the login/layout instrumentation above to cover representative server actions
// (Create/Edit/Delete/Approve Customer, Payment, Purchase, Dispatch, Expense, ...) and page
// navigations, WITHOUT hand-writing bespoke stage-by-stage timing for dozens of call sites —
// `withPerf(name, fn)` is a single-line wrapper: call time in, call time out, success/failure,
// done. Aggregated into rolling per-operation stats (count/avg/p95/max/failures) rather than a
// full entry log per call, matching this ticket's own requested "Operation / Avg / P95 / Max /
// Calls" summary shape — a raw per-request log for potentially hundreds of distinct operation
// names would grow unbounded; a fixed-size rolling sample window per name does not.
const MAX_SAMPLES_PER_OP = 100;

type OpStats = { samples: number[]; count: number; failures: number; lastAt: string };
const opStats = new Map<string, OpStats>();

function recordOperation(name: string, ms: number, ok: boolean) {
  let s = opStats.get(name);
  if (!s) { s = { samples: [], count: 0, failures: 0, lastAt: "" }; opStats.set(name, s); }
  s.samples.push(round1(ms));
  if (s.samples.length > MAX_SAMPLES_PER_OP) s.samples.shift();
  s.count += 1;
  if (!ok) s.failures += 1;
  s.lastAt = new Date().toISOString();
}

// Times ANY async operation (a server action's whole body, a page's own data-fetch, ...) under a
// stable, human-chosen `name` — e.g. "action:createCustomer", "navigation:customers". Always
// re-throws whatever `fn` throws (never swallows a real error to make the timing simpler), but
// still records the attempt as a failure first, so a slow-then-failing operation still shows up
// in the stats instead of vanishing.
export async function withPerf<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  try {
    const result = await fn();
    recordOperation(name, performance.now() - t0, true);
    return result;
  } catch (err) {
    recordOperation(name, performance.now() - t0, false);
    throw err;
  }
}

export type OperationStat = { name: string; count: number; avgMs: number; p95Ms: number; maxMs: number; failures: number; lastAt: string };

// One row per distinct operation `name` ever recorded this process lifetime (even if its rolling
// sample window has since been trimmed) — sorted by average duration, slowest first, so the
// summary table's most useful ordering doesn't need to happen in the UI layer.
export function getOperationStats(): OperationStat[] {
  const rows: OperationStat[] = [];
  for (const [name, s] of opStats) {
    if (s.samples.length === 0) continue;
    const sorted = [...s.samples].sort((a, b) => a - b);
    const avgMs = round1(sorted.reduce((a, v) => a + v, 0) / sorted.length);
    const p95Ms = round1(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]);
    const maxMs = sorted[sorted.length - 1];
    rows.push({ name, count: s.count, avgMs, p95Ms, maxMs, failures: s.failures, lastAt: s.lastAt });
  }
  return rows.sort((a, b) => b.avgMs - a.avgMs);
}
