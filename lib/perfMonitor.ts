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
