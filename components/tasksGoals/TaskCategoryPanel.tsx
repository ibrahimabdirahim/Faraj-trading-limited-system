"use client";
import { TASK_CATEGORY_META, SELECTABLE_TASK_CATEGORIES } from "./taskCategoryMeta";
import { normalizeTaskCategory, type TaskRow } from "@/lib/taskTypes";

// Left-side filter panel — one row per task category plus "All Categories", each showing how
// many of the caller's already-scoped tasks (see TasksBoard) fall into it. Mirrors
// GoalCategoryPanel.tsx exactly; simpler than Goals since every old Task category renames
// cleanly (no legacy-only bucket to also render).
export default function TaskCategoryPanel({ tasks, selected, onSelect }: {
  tasks: TaskRow[]; selected: string | null; onSelect: (category: string | null) => void;
}) {
  const counts = new Map<string, number>();
  for (const t of tasks) {
    const key = normalizeTaskCategory(t.category);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return (
    <div className="task-cat-panel-wrap">
      <div className="card" style={{ padding: 10 }}>
        <div className="task-cat-panel">
          <div
            className={`task-cat-item ${selected === null ? "active" : ""}`}
            style={selected === null ? { background: "var(--brand-soft)" } : undefined}
            onClick={() => onSelect(null)}
          >
            <span className="task-cat-name">All Categories</span>
            <span className="task-cat-count">{tasks.length}</span>
          </div>
          {SELECTABLE_TASK_CATEGORIES.map((cat) => {
            const meta = TASK_CATEGORY_META[cat];
            const count = counts.get(cat) ?? 0;
            const CatIcon = meta.icon;
            return (
              <div
                key={cat}
                className={`task-cat-item ${selected === cat ? "active" : ""}`}
                style={selected === cat ? { background: meta.softColor } : undefined}
                onClick={() => onSelect(cat)}
              >
                <span className="task-cat-ico" style={{ background: meta.softColor, color: meta.color }}><CatIcon size={13} /></span>
                <span className="task-cat-name">{meta.label}</span>
                <span className="task-cat-count">{count}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
