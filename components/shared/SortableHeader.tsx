import Icon from "@/components/shared/Icon";
import type { SortDir } from "@/lib/useSortableRows";

// Pairs with lib/useSortableRows.ts's `useSortableRows` hook — a clickable `<th>` with a
// direction chevron, reused across every table instead of each one inventing its own sort
// toggle UI (TopBranchesTable/PerformanceComparisonTable each did this differently before). The
// interactive element is a real <button> inside the <th> (not the <th> itself) so it's reachable
// and operable by keyboard (Tab + Enter/Space) — a bare onClick on a table cell is not.
export default function SortableHeader({ label, sortKey, activeKey, dir, onSort }: {
  label: string;
  sortKey: string;
  activeKey: string | null;
  dir: SortDir;
  onSort: (key: string) => void;
}) {
  const active = activeKey === sortKey;
  return (
    <th aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"} style={{ whiteSpace: "nowrap" }}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        style={{ display: "inline-flex", alignItems: "center", gap: 4, background: "none", border: "none", padding: 0, font: "inherit", color: "inherit", cursor: "pointer" }}
      >
        {label}
        <Icon
          name="chevronDown"
          size={12}
          style={{
            opacity: active ? 1 : 0.35,
            transform: active && dir === "asc" ? "rotate(180deg)" : undefined,
            transition: "transform .15s",
          }}
        />
      </button>
    </th>
  );
}
