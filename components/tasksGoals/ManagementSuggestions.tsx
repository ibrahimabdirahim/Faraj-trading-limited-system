"use client";
import { useState } from "react";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import { dismissAttentionItem, type AttentionItem } from "@/app/actions";
import CreateTaskWizard from "./CreateTaskWizard";

const AREA_ICON: Record<string, string> = { supplier: "users", branch: "building", reports: "report", inventory: "box", goal: "trophy", task: "alert" };
const PRIORITY_COLOR: Record<string, string> = { critical: "var(--crit)", high: "var(--warn)", medium: "var(--info)" };
const PRIORITY_TAG: Record<string, string> = { critical: "tag crit", high: "tag warn", medium: "tag brand" };

// Read-only analysis of real data (see getManagementSuggestions in app/actions.ts) — this panel
// never creates or changes a record by itself. "View" links to an existing record/filtered list;
// "Create Task" just pre-fills CreateTaskWizard, nothing happens until the user reviews and
// explicitly saves it; "Dismiss" only hides the item from this user's view for ~24h (see
// dismissAttentionItem's own comment) — it never deletes or resolves the underlying issue.
export default function ManagementSuggestions({
  items, canCreate, users, branches, suppliers,
}: {
  items: AttentionItem[]; canCreate: boolean;
  users: { id: string; name: string; roleName: string }[];
  branches: { id: string; name: string }[];
  suppliers: { id: string; name: string }[];
}) {
  const [visible, setVisible] = useState(items);
  const [dismissing, setDismissing] = useState<string | null>(null);

  async function dismiss(id: string) {
    setDismissing(id);
    try {
      const res = await dismissAttentionItem(id);
      if (res.ok) setVisible((v) => v.filter((i) => i.id !== id));
    } finally {
      setDismissing(null);
    }
  }

  if (visible.length === 0) return null;

  return (
    <div className="card" style={{ padding: "14px 18px", marginBottom: 16 }}>
      <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: ".04em", color: "var(--warn)", textTransform: "uppercase", marginBottom: 10, display: "flex", alignItems: "center", gap: 6 }}>
        <Icon name="alert" size={13} />Attention Required
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {visible.map((item) => (
          <div key={item.id} className="attention-item">
            <div style={{ display: "flex", gap: 10, minWidth: 0 }}>
              <Icon name={AREA_ICON[item.area] ?? "info"} size={16} style={{ color: PRIORITY_COLOR[item.priority], flex: "none", marginTop: 2 }} />
              <div style={{ minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13, fontWeight: 650 }}>{item.title}</span>
                  <span className={PRIORITY_TAG[item.priority]}>{item.priority}</span>
                </div>
                <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 1 }}>{item.detail}</div>
                {item.deadline && <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>Deadline: {item.deadline}</div>}
              </div>
            </div>
            <div style={{ display: "flex", gap: 6, flex: "none" }}>
              {item.viewHref && <Link href={item.viewHref} className="btn" style={{ flex: "none" }}>View</Link>}
              {item.prefill && canCreate && (
                <CreateTaskWizard
                  users={users} branches={branches} suppliers={suppliers}
                  prefill={item.prefill}
                  trigger={<button className="btn" style={{ flex: "none" }}>Create Task</button>}
                />
              )}
              <button className="btn" style={{ flex: "none" }} disabled={dismissing === item.id} onClick={() => dismiss(item.id)} title="Hide for about a day">Dismiss</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
