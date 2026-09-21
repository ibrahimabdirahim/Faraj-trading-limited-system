"use client";
import { useMemo, useState } from "react";

export type SortDir = "asc" | "desc";

// The actual comparator every table's header-click sort runs — pulled out as a plain, exported
// function (rather than left inline inside the hook's useMemo below) so it can be unit-tested
// directly against real numeric edge cases (negative values, zero, duplicates) without rendering
// a component or reimplementing the algorithm a second time in a test file. The hook below is a
// thin wrapper: click state + calling this. Numeric fields compare as plain numbers (so negative
// quantities sort correctly relative to positive ones, never as strings); string fields compare
// via localeCompare. Never mutates `rows` — always returns a new array.
export type SortValue = number | string | null | undefined;

// null / undefined / "" / NaN — "this row has no value for this column".
function isEmptySortValue(v: SortValue): boolean {
  return v == null || (typeof v === "string" ? v.trim() === "" : Number.isNaN(v));
}

// THE one comparator behind every sortable table. A sorter returns the row's UNDERLYING value —
// a number for quantities/amounts, a "YYYY-MM-DD" business-date string for dates (lexical order is
// chronological order, so no Date/timezone round-trip ever happens), plain text otherwise — never
// the formatted display string. Text compares case-insensitively with numeric awareness ("REF-3"
// before "REF-20"). Rows with no value always sort LAST, in both directions, so they never crowd
// the top. Equal rows keep their incoming order (Array.prototype.sort is stable), which makes the
// result deterministic. Pure: returns a new array and never touches the rows themselves.
export function sortRows<T>(rows: T[], valueOf: (row: T) => SortValue, dir: SortDir): T[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = valueOf(a), bv = valueOf(b);
    const ae = isEmptySortValue(av), be = isEmptySortValue(bv);
    if (ae || be) return ae && be ? 0 : ae ? 1 : -1;
    if (typeof av === "number" && typeof bv === "number") return sign * (av - bv);
    return sign * String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: "base" });
  });
}

export function useSortableRows<T, K extends string>(
  rows: T[],
  sorters: Record<K, (row: T) => SortValue>,
  initial?: { key: K; dir: SortDir },
  // Direction a column takes the FIRST time it is clicked — ascending everywhere (2026-09-21
  // system-wide sorting): click 1 ascending, click 2 descending, click 3 ascending again.
  options?: { firstClickDir?: SortDir },
) {
  const [sortKey, setSortKey] = useState<K | null>(initial?.key ?? null);
  const [sortDir, setSortDir] = useState<SortDir>(initial?.dir ?? "desc");

  function toggleSort(key: K) {
    if (key === sortKey) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortKey(key); setSortDir(options?.firstClickDir ?? "asc"); }
  }

  const sorted = useMemo(() => {
    if (!sortKey) return rows;
    return sortRows(rows, sorters[sortKey], sortDir);
  }, [rows, sortKey, sortDir, sorters]);

  return { sorted, sortKey, sortDir, toggleSort };
}
