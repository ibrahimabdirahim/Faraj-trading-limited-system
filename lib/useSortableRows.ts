"use client";
import { useMemo, useState } from "react";

export type SortDir = "asc" | "desc";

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
    const valueOf = sorters[sortKey];
    const dir = sortDir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const av = valueOf(a), bv = valueOf(b);
      if (typeof av === "string" || typeof bv === "string") return dir * String(av).localeCompare(String(bv));
      return dir * ((av as number) - (bv as number));
    });
  }, [rows, sortKey, sortDir, sorters]);

  return { sorted, sortKey, sortDir, toggleSort };
}
