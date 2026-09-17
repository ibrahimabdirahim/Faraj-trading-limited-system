"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { fmt, fmtDate, fmtDateInput } from "@/lib/format";
import { formatLocalDate } from "@/lib/timezone";
import { updateGoalProgress, syncGoalFromLiveData, achieveGoal, closeGoal, updateGoalStatus, deleteGoal, type GoalInput } from "@/app/actions";
import { GOAL_STATUS_LABELS, normalizeGoalCategory, isGoalOverdue, daysUntil, type GoalRow } from "@/lib/goalTypes";
import { GOAL_CATEGORY_META } from "./goalCategoryMeta";
import CreateGoalWizard from "./CreateGoalWizard";
import GoalActivityTimeline from "./GoalActivityTimeline";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import type { GoalActivityRow } from "@/lib/goals";
import type { GoalTaskRow } from "@/lib/tasks";

const STATUS_TAG: Record<string, string> = {
  not_started: "tag brand", in_progress: "tag brand", on_track: "tag good", at_risk: "tag warn", achieved: "tag good", closed: "tag neutral",
};
const TASK_STATUS_DOT: Record<string, string> = { todo: "var(--muted)", in_progress: "var(--info)", completed: "var(--good)", cancelled: "var(--muted)" };

// Replaces the old GoalDetailModal — a real, URL-addressable page instead of a modal, so it can
// carry an activity history section and be linked to directly (goal cards / Upcoming Deadlines /
// Faraj AI). All the action-calling logic below is unchanged from the old modal; only the layout
// is page-shaped instead of overlay-shaped.
export default function GoalDetailView({
  goal, activity, relatedTasks, canEdit, canDelete, canManage, users, branches, tz,
}: {
  goal: GoalRow; activity: GoalActivityRow[]; relatedTasks: GoalTaskRow[]; canEdit: boolean; canDelete: boolean; canManage: boolean;
  users: { id: string; name: string; roleName: string }[]; branches: { id: string; name: string }[]; tz: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [progressValue, setProgressValue] = useState(String(goal.currentValue));
  const active = !["achieved", "closed"].includes(goal.status);
  const overdue = isGoalOverdue(goal, tz);
  const meta = GOAL_CATEGORY_META[normalizeGoalCategory(goal.category)];
  const CatIcon = meta.icon;
  const days = daysUntil(goal.targetDate, tz);

  async function run(action: () => Promise<{ ok: boolean; error?: string }>, successMsg: string) {
    setBusy(true);
    try {
      const res = await action();
      if (res.ok) { toast(successMsg, goal.name); router.refresh(); }
      else toast("Could not complete this action", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Something went wrong", "Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  const editingGoal: { id: string; version: number } & GoalInput = {
    id: goal.id, version: goal.version, name: goal.name, description: goal.description, category: goal.category, scope: goal.scope,
    branchId: goal.branchId ?? undefined, responsibleId: goal.responsibleId ?? undefined,
    startDate: fmtDateInput(goal.startDate), targetDate: fmtDateInput(goal.targetDate),
    targetValue: goal.targetValue, currency: goal.currency ?? undefined, notes: goal.notes,
  };

  return (
    <>
      <div style={{ marginBottom: 16 }}>
        <Link href="/tasks-goals/goals" style={{ fontSize: 12.5, color: "var(--muted)", display: "inline-flex", alignItems: "center", gap: 4, textDecoration: "none" }}>
          <Icon name="chevronDown" size={13} style={{ transform: "rotate(90deg)" }} />Back to Business Goals
        </Link>
      </div>

      <div className="card" style={{ padding: 22, marginBottom: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
            <span style={{ width: 44, height: 44, borderRadius: 12, display: "grid", placeItems: "center", flex: "none", background: meta.softColor, color: meta.color }}><CatIcon size={22} /></span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 18 }}>{goal.name}</div>
              <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>{meta.label} · {goal.scope === "branch" ? goal.branchName ?? "Branch" : "Company"}{meta.legacy ? " · Legacy category" : ""}</div>
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span className={overdue ? "tag crit" : STATUS_TAG[goal.status]}>{overdue ? "Overdue" : (GOAL_STATUS_LABELS[goal.status as keyof typeof GOAL_STATUS_LABELS] ?? goal.status)}</span>
            <span className={goal.autoTracked ? "tag brand" : "tag neutral"}>{goal.autoTracked ? "Calculated from live data" : "Manual Tracking"}</span>
          </div>
        </div>
        {goal.description && <p style={{ fontSize: 13, color: "var(--text-2)", marginTop: 12 }}>{goal.description}</p>}

        <div style={{ marginTop: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, marginBottom: 6, flexWrap: "wrap", gap: 6 }}>
            <span>Current: <b className="num">{fmt(goal.currentValue)}{goal.currency ? ` ${goal.currency}` : ""}</b></span>
            <span className="num" style={{ fontWeight: 700 }}>{goal.progressPct}%</span>
            <span>Target: <b className="num">{fmt(goal.targetValue)}{goal.currency ? ` ${goal.currency}` : ""}</b></span>
          </div>
          <div className="bc-progress-track" style={{ height: 10 }}><div className="bc-progress-fill" style={{ width: `${goal.progressPct}%` }} /></div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--muted)", marginTop: 6, flexWrap: "wrap", gap: 6 }}>
            <span>Started {fmtDate(goal.startDate)}</span>
            <span style={{ color: overdue ? "var(--crit)" : undefined }}>Deadline {fmtDate(goal.targetDate)} ({overdue ? `${Math.abs(days)}d overdue` : `${days}d left`})</span>
          </div>
        </div>

        {canEdit && active && (
          <div className="fg" style={{ marginTop: 18, paddingTop: 18, borderTop: "1px solid var(--border)" }}>
            <label className="field-label">Update Progress{goal.autoTracked ? " (currently synced from live data)" : ""}</label>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input className="field num" style={{ maxWidth: 160 }} value={progressValue} onChange={(e) => setProgressValue(e.target.value)} />
              <button className="btn" disabled={busy} onClick={() => run(() => updateGoalProgress(goal.id, Number(progressValue.replace(/[^0-9.]/g, "")) || 0, goal.version), "Progress updated")}>Save</button>
              {meta.autoTrackable && (
                <button className="btn" disabled={busy} title="Pull the real figure for this goal's category" onClick={() => run(() => syncGoalFromLiveData(goal.id, goal.version), "Synced from live data")}>
                  <Icon name="transfer" size={14} className="ico" />Sync from live data
                </button>
              )}
            </div>
            {!meta.autoTrackable && <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>This category has no automatic data source yet — progress is always entered manually here.</div>}
          </div>
        )}

        {canEdit && active && (
          <div className="fg" style={{ marginTop: 14 }}>
            <label className="field-label">Status</label>
            <select className="field" style={{ maxWidth: 220 }} value={goal.status} onChange={(e) => run(() => updateGoalStatus(goal.id, e.target.value, goal.version), "Status updated")}>
              <option value="not_started">Not Started</option>
              <option value="in_progress">In Progress</option>
              <option value="on_track">On Track</option>
              <option value="at_risk">At Risk</option>
            </select>
          </div>
        )}
      </div>

      <div className="goal-detail-grid">
        <div className="card" style={{ padding: 18 }}>
          <div className="report-section-title"><Icon name="history" size={13} />Activity History</div>
          <GoalActivityTimeline rows={activity} currency={goal.currency} />
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="card" style={{ padding: 18 }}>
            <div className="report-section-title"><Icon name="user" size={13} />Responsibility</div>
            <div className="review-block">
              <div className="review-line"><span className="rl">Responsible</span><span className="rv">{goal.responsibleName ?? "—"}</span></div>
              <div className="review-line"><span className="rl">Branch</span><span className="rv">{goal.scope === "branch" ? goal.branchName ?? "—" : "Company-wide"}</span></div>
              <div className="review-line"><span className="rl">Created by</span><span className="rv">{goal.createdByName ?? "—"}</span></div>
              <div className="review-line"><span className="rl">Created</span><span className="rv">{formatLocalDate(goal.createdAt, tz)}</span></div>
            </div>
          </div>
          {goal.notes && (
            <div className="card" style={{ padding: 18 }}>
              <div className="report-section-title"><Icon name="file" size={13} />Management Notes</div>
              <p style={{ fontSize: 13, color: "var(--text-2)" }}>{goal.notes}</p>
            </div>
          )}
          {relatedTasks.length > 0 && (
            <div className="card" style={{ padding: 18 }}>
              <div className="report-section-title"><Icon name="checkCircle" size={13} />Related Tasks</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {relatedTasks.map((t) => (
                  <Link key={t.id} href={`/tasks-goals/tasks/${t.id}`} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "inherit", textDecoration: "none" }}>
                    <span style={{ width: 8, height: 8, borderRadius: "50%", background: t.overdue ? "var(--crit)" : TASK_STATUS_DOT[t.status] ?? "var(--muted)", flex: "none" }} />
                    <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textDecoration: t.status === "completed" ? "line-through" : undefined, color: t.status === "completed" ? "var(--muted)" : undefined }}>{t.title}</span>
                    {t.assignedToName && <span style={{ fontSize: 11, color: "var(--muted)", flex: "none" }}>{t.assignedToName}</span>}
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 18 }}>
        {canDelete && <button className="btn" style={{ color: "var(--crit)" }} disabled={busy} onClick={() => setShowDelete(true)}>Delete</button>}
        <div className="spacer" />
        {canEdit && active && <CreateGoalWizard goal={editingGoal} users={users} branches={branches} trigger={<button className="btn">Edit</button>} />}
        {canManage && active && <button className="btn" disabled={busy} onClick={() => run(() => closeGoal(goal.id, goal.version), "Goal closed")}>Close Goal</button>}
        {canManage && active && <button className="btn btn-primary" disabled={busy} onClick={() => run(() => achieveGoal(goal.id, goal.version), "Goal achieved")}>Mark Achieved</button>}
      </div>

      {showDelete && (
        <ConfirmDeleteModal
          title="Delete this goal?"
          description="This permanently removes the goal and its history. This can't be undone."
          onClose={() => setShowDelete(false)}
          onConfirm={(password) => deleteGoal(goal.id, password)}
          onSuccess={() => { setShowDelete(false); toast("Goal deleted", goal.name); router.push("/tasks-goals/goals"); }}
        />
      )}
    </>
  );
}
