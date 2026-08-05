"use client";
import { useMemo, useState } from "react";

// Generic row-selection state for "Row Selection" + "Bulk Actions" + "Export Selected Rows" —
// no table in the app has any of this yet, so this is new (not a generalization of an existing
// pattern), kept intentionally minimal: just a Set of selected ids plus toggle/clear helpers.
//
// `getId` should be a stable reference (a module-level constant, e.g. `const getId = (r: Row) =>
// r.id`) rather than an inline arrow function in the calling component's render body) — it's a
// dependency of the memos below, and this project's lint rules (react-hooks/refs) forbid the
// usual "stash it in a ref" escape hatch for smoothing over an unstable reference here.
export function useRowSelection<T>(rows: T[], getId: (row: T) => string) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const ids = useMemo(() => rows.map(getId), [rows, getId]);
  const allSelected = ids.length > 0 && ids.every((id) => selectedIds.has(id));
  const someSelected = selectedIds.size > 0 && !allSelected;

  function toggle(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setSelectedIds((prev) => (prev.size === ids.length ? new Set() : new Set(ids)));
  }

  function clear() {
    setSelectedIds(new Set());
  }

  const selectedRows = useMemo(() => rows.filter((r) => selectedIds.has(getId(r))), [rows, selectedIds, getId]);

  return { selectedIds, selectedRows, isSelected: (id: string) => selectedIds.has(id), toggle, toggleAll, allSelected, someSelected, clear };
}
