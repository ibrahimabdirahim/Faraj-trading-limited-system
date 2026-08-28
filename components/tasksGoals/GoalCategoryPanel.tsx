"use client";
import { GOAL_CATEGORY_META, SELECTABLE_GOAL_CATEGORIES } from "./goalCategoryMeta";
import { normalizeGoalCategory, type GoalRow } from "@/lib/goalTypes";

// Left-side filter panel — one row per goal category plus "All Categories", each showing how
// many of the caller's already branch-scoped goals (see GoalsBoard) fall into it. A legacy
// category (financial/sales/branch-performance) only shows up here if an existing goal still
// carries it — never offered for selection, but never silently uncounted either.
export default function GoalCategoryPanel({ goals, selected, onSelect }: {
  goals: GoalRow[]; selected: string | null; onSelect: (category: string | null) => void;
}) {
  const counts = new Map<string, number>();
  for (const g of goals) {
    const key = normalizeGoalCategory(g.category);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const selectableSet = new Set<string>(SELECTABLE_GOAL_CATEGORIES);
  const legacyKeysPresent = [...counts.keys()].filter((k) => !selectableSet.has(k) && k in GOAL_CATEGORY_META);

  return (
    <div className="goal-cat-panel-wrap">
      <div className="card" style={{ padding: 10 }}>
        <div className="goal-cat-panel">
          <div
            className={`goal-cat-item ${selected === null ? "active" : ""}`}
            style={selected === null ? { background: "var(--brand-soft)" } : undefined}
            onClick={() => onSelect(null)}
          >
            <span className="goal-cat-name">All Categories</span>
            <span className="goal-cat-count">{goals.length}</span>
          </div>
          {SELECTABLE_GOAL_CATEGORIES.map((cat) => {
            const meta = GOAL_CATEGORY_META[cat];
            const count = counts.get(cat) ?? 0;
            const CatIcon = meta.icon;
            return (
              <div
                key={cat}
                className={`goal-cat-item ${selected === cat ? "active" : ""}`}
                style={selected === cat ? { background: meta.softColor } : undefined}
                onClick={() => onSelect(cat)}
              >
                <span className="goal-cat-ico" style={{ background: meta.softColor, color: meta.color }}><CatIcon size={13} /></span>
                <span className="goal-cat-name">{meta.label}</span>
                <span className="goal-cat-count">{count}</span>
              </div>
            );
          })}
          {legacyKeysPresent.map((key) => {
            const meta = GOAL_CATEGORY_META[key as keyof typeof GOAL_CATEGORY_META];
            const count = counts.get(key) ?? 0;
            const CatIcon = meta.icon;
            return (
              <div
                key={key}
                className={`goal-cat-item ${selected === key ? "active" : ""}`}
                style={selected === key ? { background: meta.softColor } : undefined}
                onClick={() => onSelect(key)}
              >
                <span className="goal-cat-ico" style={{ background: meta.softColor, color: meta.color }}><CatIcon size={13} /></span>
                <span className="goal-cat-name">{meta.label}</span>
                <span className="goal-cat-count">{count}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
