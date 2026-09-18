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
export function sortRows<T>(rows: T[], valueOf: (row: T) => number | string, dir: SortDir): T[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = valueOf(a), bv = valueOf(b);
    if (typeof av === "string" || typeof bv === "string") return sign * String(av).localeCompare(String(bv));
    return sign * (av - bv);
  });
}

// Generalizes the ad hoc sort-toggle state already hand-written in TopBranchesTable.tsx
// (`sortBy`/button toggle) and PerformanceComparisonTable.tsx (`SORTERS` map/button row) into a
// header-click sort usable by any table — click a column's SortableHeader to sort by it
// ascending, click again for descending, click a different column to switch.
//
// `sorters` must be a stable reference (a module-level constant, not an inline object literal in
// the calling component's render body) — it's a dependency of the memo below, and every column
// accessor in this app is a pure field-read with no per-render closures, so there's never a
// reason for it to be redefined on every render anyway. This project's lint rules (react-hooks/
// refs) forbid the usual "stash it in a ref" escape hatch for this, since refs can't be read or
// written during render here.
export function useSortableRows<T, K extends string>(
  rows: T[],
  sorters: Record<K, (row: T) => number | string>,
  initial?: { key: K; dir: SortDir },
) {
  const [sortKey, setSortKey] = useState<K | null>(initial?.key ?? null);
  const [sortDir, setSortDir] = useState<SortDir>(initial?.dir ?? "desc");

  function toggleSort(key: K) {
    if (key === sortKey) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortKey(key); setSortDir("desc"); }
  }

  const sorted = useMemo(() => {
    if (!sortKey) return rows;
    return sortRows(rows, sorters[sortKey], sortDir);
  }, [rows, sortKey, sortDir, sorters]);

  return { sorted, sortKey, sortDir, toggleSort };
}
