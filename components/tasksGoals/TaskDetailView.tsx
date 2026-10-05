"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { fmt, fmtDate, fmtDateInput } from "@/lib/format";
import { formatLocalDate, businessDateOfInstant } from "@/lib/timezone";
import { completeTask, reopenTask, cancelTask, deleteTask, reassignTask, addTaskComment, type TaskInput } from "@/app/actions";
import { TASK_PRIORITY_LABELS, TASK_STATUS_LABELS, TASK_REMINDER_REPEAT_LABELS, normalizeTaskCategory, type TaskRow } from "@/lib/taskTypes";
import { TASK_CATEGORY_META } from "./taskCategoryMeta";
import CreateTaskWizard from "./CreateTaskWizard";
import TaskActivityTimeline from "./TaskActivityTimeline";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import type { TaskActivityRow } from "@/lib/tasks";

const PRIORITY_PILL: Record<string, string> = { high: "tag crit", medium: "tag warn", low: "tag brand" };
const STATUS_CLASS: Record<string, string> = { todo: "pending", in_progress: "pending", completed: "approved", cancelled: "blocked" };

// Replaces the old TaskDetailModal — a real, URL-addressable page instead of a modal, so it can
// carry an activity history + comment thread and be linked to directly (task rows / Attention
// Required / Faraj AI). All the action-calling logic below is unchanged from the old modal; only
// the layout is page-shaped instead of overlay-shaped, plus the new activity/comment section.
export default function TaskDetailView({
  task, activity, canEdit, canDelete, canComplete, users, branches, suppliers, onBack, onChanged, tz,
}: {
  task: TaskRow; activity: TaskActivityRow[]; canEdit: boolean; canDelete: boolean; canComplete: boolean;
  users: { id: string; name: string; roleName: string }[]; branches: { id: string; name: string }[]; suppliers: { id: string; name: string }[]; tz: string;
  // Embedded contexts (e.g. the Dashboard's Tasks & Reminders drawer) pass these instead of
  // relying on this component's default page-shaped behavior: `onBack` swaps the "Back to Tasks
  // & Reminders" page link for a plain in-place callback (no navigation, the host stays mounted),
  // and `onChanged` fires after any successful mutation so the host can re-fetch its own copy of
  // this task instead of relying on router.refresh() (which only affects server-rendered pages,
  // not a client-side drawer's already-fetched data). Both optional — the standalone
  // /tasks-goals/tasks/[id] page passes neither and behaves exactly as before.
  onBack?: () => void; onChanged?: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [showCancel, setShowCancel] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [showComplete, setShowComplete] = useState(false);
  const [completeNote, setCompleteNote] = useState("");
  const [showDelete, setShowDelete] = useState(false);
  const [reassignTo, setReassignTo] = useState(task.assignedToId ?? "");
  const [comment, setComment] = useState("");
  const [posting, setPosting] = useState(false);
  const active = !["completed", "cancelled"].includes(task.status);
  const meta = TASK_CATEGORY_META[normalizeTaskCategory(task.category)];
  const CatIcon = meta.icon;

  async function run(action: () => Promise<{ ok: boolean; error?: string }>, successMsg: string) {
    setBusy(true);
    try {
      const res = await action();
      if (res.ok) { toast(successMsg, task.title); router.refresh(); onChanged?.(); setShowCancel(false); setShowComplete(false); }
      else toast("Could not complete this action", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Something went wrong", "Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  async function postComment() {
    if (!comment.trim()) return;
    setPosting(true);
    try {
      const res = await addTaskComment(task.id, comment);
      if (res.ok) { setComment(""); router.refresh(); onChanged?.(); }
      else toast("Could not post comment", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Something went wrong", "Please try again.", "err");
    } finally {
      setPosting(false);
    }
  }

  const editingTask: { id: string; version: number } & TaskInput = {
    id: task.id, version: task.version, title: task.title, description: task.description, category: task.category, priority: task.priority,
    assignedToId: task.assignedToId ?? undefined, dueDate: task.dueDate ? fmtDateInput(task.dueDate) : "", dueTime: task.dueTime,
    reminderDate: task.reminderDate ? businessDateOfInstant(task.reminderDate, tz) : "", reminderTime: task.reminderTime,
    reminderRepeat: task.reminderRepeat, reminderRepeatDays: task.reminderRepeatDays ?? undefined,
    branchId: task.branchId ?? undefined, supplierId: task.supplierId ?? undefined, goalId: task.goalId ?? undefined,
    linkedRecordType: task.linkedRecordType ?? undefined, linkedRecordId: task.linkedRecordId ?? undefined, linkedRecordLabel: task.linkedRecordLabel,
    amount: task.amount ?? undefined, currency: task.currency ?? undefined,
  };

  return (
    <>
      <div style={{ marginBottom: 16 }}>
        {onBack ? (
          <button onClick={onBack} style={{ fontSize: 12.5, color: "var(--muted)", display: "inline-flex", alignItems: "center", gap: 4, background: "none", border: "none", padding: 0, cursor: "pointer", font: "inherit" }}>
            <Icon name="chevronDown" size={13} style={{ transform: "rotate(90deg)" }} />Back
          </button>
        ) : (
          <Link href="/tasks-goals/tasks" style={{ fontSize: 12.5, color: "var(--muted)", display: "inline-flex", alignItems: "center", gap: 4, textDecoration: "none" }}>
            <Icon name="chevronDown" size={13} style={{ transform: "rotate(90deg)" }} />Back to Tasks &amp; Reminders
          </Link>
        )}
      </div>

      <div className="card" style={{ padding: 22, marginBottom: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
            <span style={{ width: 44, height: 44, borderRadius: 12, display: "grid", placeItems: "center", flex: "none", background: meta.softColor, color: meta.color }}><CatIcon size={22} /></span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 18 }}>{task.title}</div>
              <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>{meta.label}{task.branchName ? ` · ${task.branchName}` : " · Company-wide"}</div>
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span className={PRIORITY_PILL[task.priority]}>{TASK_PRIORITY_LABELS[task.priority as keyof typeof TASK_PRIORITY_LABELS] ?? task.priority}</span>
            <span className={`status ${STATUS_CLASS[task.status] ?? "pending"}`}><i />{TASK_STATUS_LABELS[task.status as keyof typeof TASK_STATUS_LABELS] ?? task.status}</span>
            {task.overdue && <span className="status blocked"><i />Overdue</span>}
            {task.dueToday && <span className="status pending"><i />Due Today</span>}
          </div>
        </div>
        {task.description && <p style={{ fontSize: 13, color: "var(--text-2)", marginTop: 12 }}>{task.description}</p>}

        <div className="review-block" style={{ marginTop: 16 }}>
          <div className="review-line"><span className="rl">Assigned To</span><span className="rv">{task.assignedToName ?? "Unassigned"}</span></div>
          <div className="review-line"><span className="rl">Created By</span><span className="rv">{task.createdByName ?? "—"}</span></div>
          <div className="review-line"><span className="rl">Created</span><span className="rv">{formatLocalDate(task.createdAt, tz)}</span></div>
          {task.dueDate && <div className="review-line"><span className="rl">Due</span><span className="rv">{fmtDate(task.dueDate)}{task.dueTime ? ` at ${task.dueTime}` : ""}</span></div>}
          {task.reminderDate && (
            <div className="review-line"><span className="rl">Reminder</span><span className="rv">{formatLocalDate(task.reminderDate, tz)}{task.reminderTime ? ` at ${task.reminderTime}` : ""}{task.reminderRepeat !== "never" ? ` · Repeats ${TASK_REMINDER_REPEAT_LABELS[task.reminderRepeat as keyof typeof TASK_REMINDER_REPEAT_LABELS] ?? task.reminderRepeat}` : ""}</span></div>
          )}
          {task.amount != null && <div className="review-line"><span className="rl">Amount</span><span className="rv num">{fmt(task.amount)} {task.currency}</span></div>}
          {task.goalName && <div className="review-line"><span className="rl">Related Goal</span><span className="rv"><Link href={`/tasks-goals/goals/${task.goalId}`}>{task.goalName}</Link></span></div>}
          {task.supplierName && <div className="review-line"><span className="rl">Related Supplier</span><span className="rv">{task.supplierName}</span></div>}
          {task.linkedRecordType === "product" && task.linkedRecordLabel && <div className="review-line"><span className="rl">Related Product</span><span className="rv">{task.linkedRecordLabel}</span></div>}
        </div>

        {canEdit && active && (
          <div className="fg" style={{ marginTop: 16, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
            <label className="field-label">Reassign</label>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <select className="field" style={{ maxWidth: 260 }} value={reassignTo} onChange={(e) => setReassignTo(e.target.value)}>
                <option value="">— Unassigned —</option>
                {users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.roleName})</option>)}
              </select>
              <button className="btn" disabled={busy || reassignTo === (task.assignedToId ?? "")} onClick={() => run(() => reassignTask(task.id, reassignTo || null, task.version), "Task reassigned")}>Save</button>
            </div>
          </div>
        )}
      </div>

      <div className="card" style={{ padding: 18, marginBottom: 16 }}>
        <div className="report-section-title"><Icon name="history" size={13} />Activity &amp; Comments</div>
        <TaskActivityTimeline rows={activity} />
        {canEdit && (
          <div className="fg" style={{ marginTop: 14, paddingTop: 14, borderTop: "1px solid var(--border)" }}>
            <label className="field-label">Add a progress update</label>
            <textarea className="field" rows={2} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="e.g. I contacted the supplier. They confirmed payment will be made Friday." />
            <button className="btn" style={{ marginTop: 8 }} disabled={posting || !comment.trim()} onClick={postComment}>{posting ? "Posting…" : "Post"}</button>
          </div>
        )}
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {canDelete && <button className="btn" style={{ color: "var(--crit)" }} onClick={() => setShowDelete(true)} disabled={busy}>Delete</button>}
        <div className="spacer" />
        {!active && canEdit && <button className="btn" disabled={busy} onClick={() => run(() => reopenTask(task.id, task.version), "Task reopened")}>Reopen</button>}
        {active && canEdit && <button className="btn" style={{ color: "var(--crit)" }} disabled={busy} onClick={() => setShowCancel(true)}>Cancel Task</button>}
        {canEdit && active && <CreateTaskWizard task={editingTask} users={users} branches={branches} suppliers={suppliers} trigger={<button className="btn">Edit</button>} onCreated={onChanged} />}
        {canComplete && active && <button className="btn btn-primary" disabled={busy} onClick={() => setShowComplete(true)}>Mark Complete</button>}
      </div>

      {showCancel && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowCancel(false); }}>
          <div className="modal" style={{ maxWidth: 420 }}>
            <div className="modal-head"><Icon name="alert" size={20} stroke={2} /><h3>Cancel this task?</h3><button className="close" onClick={() => setShowCancel(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <label className="field-label">Reason (optional)</label>
              <textarea className="field" rows={2} value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setShowCancel(false)}>Back</button>
              <div className="spacer" />
              <button className="btn btn-primary" style={{ background: "var(--crit)", borderColor: "var(--crit)" }} disabled={busy} onClick={() => run(() => cancelTask(task.id, task.version, cancelReason), "Task cancelled")}>Cancel Task</button>
            </div>
          </div>
        </div>
      )}

      {showComplete && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowComplete(false); }}>
          <div className="modal" style={{ maxWidth: 420 }}>
            <div className="modal-head"><Icon name="checkCircle" size={20} stroke={2} /><h3>Mark as complete?</h3><button className="close" onClick={() => setShowComplete(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <label className="field-label">What was done? (optional)</label>
              <textarea className="field" rows={2} value={completeNote} onChange={(e) => setCompleteNote(e.target.value)} placeholder="e.g. Payment confirmed with supplier." />
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setShowComplete(false)}>Back</button>
              <div className="spacer" />
              <button className="btn btn-primary" disabled={busy} onClick={() => run(() => completeTask(task.id, task.version, completeNote), "Task completed")}>Mark Complete</button>
            </div>
          </div>
        </div>
      )}

      {showDelete && (
        <ConfirmDeleteModal
          title="Delete this task?"
          description="This permanently removes the task and its history. This can't be undone."
          onClose={() => setShowDelete(false)}
          onConfirm={(password) => deleteTask(task.id, password)}
          onSuccess={() => { setShowDelete(false); toast("Task deleted", task.title); onChanged?.(); if (onBack) onBack(); else router.push("/tasks-goals/tasks"); }}
        />
      )}
    </>
  );
}
