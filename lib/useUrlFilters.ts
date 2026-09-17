"use client";
import { useCallback, useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { DateRangePreset } from "@/lib/metrics";
import { todayInZone } from "@/lib/format";

// Backs a filter's state with a URL search param instead of local useState, so refreshing or
// sharing a page's URL preserves whatever search/filter/date-range the user had set — the gap
// found across every filterable table in the app (UsersTable, DailyReportsTable,
// ReportToolbar, etc. all use local useState today). `router.replace` (not `push`) so filter
// changes don't pile up the back-button history, and `scroll: false` so re-filtering a long
// table doesn't jump the viewport back to the top.
export function useUrlParam(key: string, defaultValue = ""): [string, (value: string) => void] {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const value = searchParams.get(key) ?? defaultValue;

  const setValue = useCallback((next: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (next && next !== defaultValue) params.set(key, next);
    else params.delete(key);
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [router, pathname, searchParams, key, defaultValue]);

  return [value, setValue];
}

// Convenience wrapper for a set of related filter keys (e.g. a table's {q, status, branch}) —
// returns the current values as an object plus a single `set(key, value)` updater, so a filter
// bar with several fields only needs one URLSearchParams read/write per change instead of one
// per field.
export function useUrlFilters<T extends Record<string, string>>(defaults: T): [T, (key: keyof T, value: string) => void, () => void] {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const values = useMemo(() => {
    const out = { ...defaults };
    for (const key of Object.keys(defaults) as (keyof T)[]) {
      const raw = searchParams.get(String(key));
      if (raw != null) out[key] = raw as T[keyof T];
    }
    return out;
  }, [searchParams, defaults]);

  const set = useCallback((key: keyof T, value: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (value && value !== defaults[key]) params.set(String(key), value);
    else params.delete(String(key));
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [router, pathname, searchParams, defaults]);

  const clear = useCallback(() => {
    router.replace(pathname, { scroll: false });
  }, [router, pathname]);

  return [values, set, clear];
}

// URL-backed state for a date-range filter (`?preset=&from=&to=`) — deliberately does NOT resolve
// the preset into actual from/to Date objects here (that needs a server-only resolver that
// imports Prisma and must never reach client JS). A page adopting this reads the same 3 params
// server-side in its page.tsx/route.ts and resolves them there — exactly how
// app/api/dashboard-data/route.ts already resolves the Dashboard's own filter (using
// lib/metrics.ts's resolveDateRange/DateRangePreset). This hook only keeps the 3 raw values in
// sync with the URL, and is generic over the preset type so a page with its own distinct preset
// set (e.g. Faraj AI Analytics' Today/Last 7 Days/Last 30 Days/This Month/All Time/Custom, which
// doesn't map onto DateRangePreset) can reuse this exact mechanism instead of a second one.
export function useDateRangeFilter<P extends string = DateRangePreset>(defaultPreset: P, tz: string): {
  preset: P; customFrom: string; customTo: string;
  onChange: (preset: P, customFrom: string, customTo: string) => void;
} {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const preset = (searchParams.get("preset") as P | null) ?? defaultPreset;
  // todayInZone(tz), never fmtDateInput(new Date()) (2026-09-16 "Trace One Wrong Date Against
  // Audit Log") — see that function's own comment in lib/format.ts for the real, previously-
  // shipped bug this replaces.
  const today = todayInZone(tz);
  const customFrom = searchParams.get("from") ?? today;
  const customTo = searchParams.get("to") ?? today;

  const onChange = useCallback((nextPreset: P, nextFrom: string, nextTo: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (nextPreset && nextPreset !== defaultPreset) params.set("preset", nextPreset); else params.delete("preset");
    if (nextPreset === "custom") { params.set("from", nextFrom); params.set("to", nextTo); }
    else { params.delete("from"); params.delete("to"); }
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [router, pathname, searchParams, defaultPreset]);

  return { preset, customFrom, customTo, onChange };
}
