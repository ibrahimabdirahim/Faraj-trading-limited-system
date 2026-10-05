"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { civilDateAndHourInZone, formatLocalDate, businessDateOfInstant } from "@/lib/timezone";
import {
  getTasksDrawerData, getTaskDetailAction, getTaskActivityLogAction, completeTask, snoozeReminder, deleteTask,
} from "@/app/actions";
import { TASK_CATEGORY_LABELS, normalizeTaskCategory, type TaskRow } from "@/lib/taskTypes";
import type { TaskActivityRow } from "@/lib/tasks";
import { TASK_CATEGORY_META } from "@/components/tasksGoals/taskCategoryMeta";
import TaskDetailView from "@/components/tasksGoals/TaskDetailView";
import CreateTaskWizard from "@/components/tasksGoals/CreateTaskWizard";
import ManagementSuggestions from "@/components/tasksGoals/ManagementSuggestions";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type DrawerData = Awaited<ReturnType<typeof getTasksDrawerData>>;
type Tab = "tasks" | "reminders";

// A "reminder" is a Task whose dueDate is left null and only the reminder fields are set (see
// the Task model's own schema comment) — a real task can ALSO carry a reminderDate (a
// remind-me-before-the-deadline nudge) without being a reminder in this tab's sense, so the
// discriminator is specifically "no due date at all", not merely "has a reminder date".
function isReminderRow(t: TaskRow): boolean {
  return !t.dueDate && !!t.reminderDate;
}
function isActive(t: TaskRow): boolean {
  return !["completed", "cancelled"].includes(t.status);
}

const PRIORITY_PILL: Record<string, { label: string; className: string }> = {
  high: { label: "High", className: "tdw-prio tdw-prio-high" },
  medium: { label: "Medium", className: "tdw-prio tdw-prio-medium" },
  low: { label: "Low", className: "tdw-prio tdw-prio-low" },
};

function TaskItem({ t, canComplete, onOpen, onCompleted }: { t: TaskRow; canComplete: boolean; onOpen: () => void; onCompleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const meta = TASK_CATEGORY_META[normalizeTaskCategory(t.category)];
  const prio = PRIORITY_PILL[t.priority] ?? PRIORITY_PILL.medium;

  async function quickComplete() {
    setBusy(true);
    try {
      const res = await completeTask(t.id, t.version);
      if (res.ok) { toast("Task completed", t.title); onCompleted(); }
      else toast("Could not complete this task", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Something went wrong", "Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button className="tdw-task-item" onClick={onOpen}>
      {canComplete ? (
        <input type="checkbox" className="task-check" checked={false} disabled={busy} onClick={(e) => e.stopPropagation()} onChange={quickComplete} title="Mark complete" aria-label={`Mark "${t.title}" complete`} />
      ) : (
        <span className="tdw-task-ico" style={{ background: meta.softColor, color: meta.color }}><meta.icon size={12} /></span>
      )}
      <span className="tdw-task-main">
        <span className="tdw-task-title">{t.title}</span>
        <span className="tdw-task-due">{t.branchName ?? "Company-wide"} · {TASK_CATEGORY_LABELS[normalizeTaskCategory(t.category)]}</span>
      </span>
      <span className={prio.className}>{prio.label}</span>
    </button>
  );
}

function TaskGroup({ title, rows, canComplete, onOpenTask, onCompleted }: { title: string; rows: TaskRow[]; canComplete: boolean; onOpenTask: (id: string) => void; onCompleted: () => void }) {
  if (rows.length === 0) return null;
  return (
    <div className="tdw-section">
      <div className="tdw-section-head"><span>{title}</span><span className="tdw-section-count">{rows.length}</span></div>
      <div className="tdw-section-list">
        {rows.map((t) => <TaskItem key={t.id} t={t} canComplete={canComplete} onOpen={() => onOpenTask(t.id)} onCompleted={onCompleted} />)}
      </div>
    </div>
  );
}

const SNOOZE_OPTIONS = [{ label: "1 hour", hours: 1 }, { label: "Tomorrow", hours: 24 }, { label: "Next week", hours: 24 * 7 }];

function ReminderItem({ t, canEdit, canDelete, users, branches, suppliers, onChanged, tz }: {
  tz: string;
  t: TaskRow; canEdit: boolean; canDelete: boolean;
  users: DrawerData["users"]; branches: DrawerData["branches"]; suppliers: DrawerData["suppliers"];
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [showSnooze, setShowSnooze] = useState(false);
  const [showDelete, setShowDelete] = useState(false);

  async function run(action: () => Promise<{ ok: boolean; error?: string }>, successMsg: string) {
    setBusy(true);
    try {
      const res = await action();
      if (res.ok) { toast(successMsg, t.title); onChanged(); }
      else toast("Could not complete this action", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Something went wrong", "Please try again.", "err");
    } finally {
      setBusy(false);
      setShowSnooze(false);
    }
  }

  const editingTask = {
    id: t.id, version: t.version, title: t.title, description: t.description, category: t.category, priority: t.priority,
    assignedToId: t.assignedToId ?? undefined, dueDate: "", dueTime: "",
    reminderDate: t.reminderDate ? businessDateOfInstant(t.reminderDate, tz) : "", reminderTime: t.reminderTime,
    reminderRepeat: t.reminderRepeat, reminderRepeatDays: t.reminderRepeatDays ?? undefined,
    branchId: t.branchId ?? undefined, supplierId: t.supplierId ?? undefined, goalId: t.goalId ?? undefined,
  };

  return (
    <div className="tdw-reminder-item">
      <span className="tdw-reminder-ico" aria-hidden>🔔</span>
      <span className="tdw-reminder-main">
        <span className="tdw-reminder-title">{t.title}</span>
        <span className="tdw-reminder-meta">
          {t.reminderDate ? formatLocalDate(t.reminderDate, tz) : ""}{t.reminderTime ? `, ${t.reminderTime}` : ""}
          {t.branchName ? ` · ${t.branchName}` : ""}
        </span>
      </span>
      <span className="tdw-reminder-actions">
        <button className="tdw-icon-btn" title="Mark done" aria-label="Mark reminder done" disabled={busy} onClick={() => run(() => completeTask(t.id, t.version), "Reminder marked done")}>
          <Icon name="checkCircle" size={15} />
        </button>
        {canEdit && (
          <span style={{ position: "relative" }}>
            <button className="tdw-icon-btn" title="Snooze" aria-label="Snooze reminder" aria-expanded={showSnooze} disabled={busy} onClick={() => setShowSnooze((s) => !s)}>
              <Icon name="bell" size={15} />
            </button>
            {showSnooze && (
              <div className="tdw-snooze-menu" role="menu">
                {SNOOZE_OPTIONS.map((o) => (
                  <button key={o.label} role="menuitem" onClick={() => run(() => snoozeReminder(t.id, t.version, o.hours), `Reminder snoozed — ${o.label}`)}>{o.label}</button>
                ))}
              </div>
            )}
          </span>
        )}
        {canEdit && (
          <CreateTaskWizard task={editingTask} users={users} branches={branches} suppliers={suppliers} isReminder onCreated={onChanged} trigger={<button className="tdw-icon-btn" title="Edit" aria-label="Edit reminder"><Icon name="edit" size={14} /></button>} />
        )}
        {canDelete && (
          <button className="tdw-icon-btn tdw-icon-btn-danger" title="Delete" aria-label="Delete reminder" disabled={busy} onClick={() => setShowDelete(true)}>
            <Icon name="trash" size={14} />
          </button>
        )}
      </span>
      {showDelete && (
        <ConfirmDeleteModal
          title="Delete this reminder?"
          description="This permanently removes the reminder and its history. This can't be undone."
          onClose={() => setShowDelete(false)}
          onConfirm={(password) => deleteTask(t.id, password)}
          onSuccess={() => { setShowDelete(false); toast("Reminder deleted", t.title); onChanged(); }}
        />
      )}
    </div>
  );
}

// Civil date IN THE CONFIGURED BUSINESS TIMEZONE (never the viewer's own browser timezone via
// local getters) — a reminder set for today, viewed by someone whose device clock is in a
// different region, must still bucket as "today" the same way it does for everyone else
// (2026-09-17 "LIVE server showing incorrect dates" investigation).
function dayBucket(d: Date, tz: string): "today" | "tomorrow" | "later" | "past" {
  const civilMs = (x: Date) => { const c = civilDateAndHourInZone(x, tz); return Date.UTC(c.y, c.m - 1, c.d); };
  const todayMs = civilMs(new Date());
  const diff = (civilMs(d) - todayMs) / 86_400_000;
  if (diff < 0) return "past";
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  return "later";
}

export default function TasksDrawer({ open, onClose, tz }: { open: boolean; onClose: () => void; tz: string }) {
  const [data, setData] = useState<DrawerData | null>(null);
  const [tab, setTab] = useState<Tab>("tasks");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ task: TaskRow; activity: TaskActivityRow[] } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const triggerElRef = useRef<Element | null>(null);
  // Portals render into document.body, which doesn't exist during server rendering — the
  // standard "mounted" gate (false on both the server AND the client's FIRST hydration pass,
  // flipping true only in an effect that fires AFTER hydration) so the very first client render
  // matches the server's exactly (both render nothing here), avoiding a hydration mismatch.
  // Deliberately not gated on `open` too (unlike a plain modal) — the drawer's slide-in/out CSS
  // transition needs its DOM node already present, off-screen, before `open` first flips true.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  // Lazy-fetched only once, the first time the drawer is actually opened — mirrors the
  // getTaskWizardOptions/CreateTaskWizard precedent already established in this codebase.
  // `loading` is derived (open && !data), not its own state — avoids a synchronous setState call
  // at the top of this effect body, which is fine to skip since the fetch itself is already the
  // async boundary that needs to run here.
  const loading = open && !data;
  useEffect(() => {
    if (!open || data) return;
    getTasksDrawerData().then(setData).catch(() => toast("Could not load tasks", undefined, "err"));
  }, [open, data]);

  useEffect(() => {
    if (open) {
      triggerElRef.current = document.activeElement;
      closeBtnRef.current?.focus();
    } else if (triggerElRef.current instanceof HTMLElement) {
      triggerElRef.current.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") onClose(); }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  function refetchList() {
    getTasksDrawerData().then(setData).catch(() => {});
  }

  function openTask(id: string) {
    setSelectedId(id);
    setDetailLoading(true);
    Promise.all([getTaskDetailAction(id), getTaskActivityLogAction(id)])
      .then(([task, activity]) => { if (task) setDetail({ task, activity }); else { toast("Task not found", undefined, "err"); setSelectedId(null); } })
      .finally(() => setDetailLoading(false));
  }

  function refetchDetail() {
    if (!selectedId) return;
    Promise.all([getTaskDetailAction(selectedId), getTaskActivityLogAction(selectedId)])
      .then(([task, activity]) => { if (task) setDetail({ task, activity }); });
    refetchList();
  }

  function closeDetail() {
    setSelectedId(null);
    setDetail(null);
  }

  const tasksRows = (data?.tasks ?? []).filter((t) => !isReminderRow(t) && isActive(t));
  const overdueRows = tasksRows.filter((t) => t.overdue);
  const dueTodayRows = tasksRows.filter((t) => t.dueToday);
  const upcomingRows = tasksRows.filter((t) => !t.overdue && !t.dueToday);

  const reminderRows = (data?.tasks ?? []).filter((t) => isReminderRow(t) && isActive(t));
  const buckets: Record<"today" | "tomorrow" | "later" | "past", TaskRow[]> = { today: [], tomorrow: [], later: [], past: [] };
  for (const r of reminderRows) if (r.reminderDate) buckets[dayBucket(r.reminderDate, tz)].push(r);
  for (const key of Object.keys(buckets) as (keyof typeof buckets)[]) buckets[key].sort((a, b) => (a.reminderDate?.getTime() ?? 0) - (b.reminderDate?.getTime() ?? 0));

  const content = (
    <>
      <aside
        className={`tasks-drawer ${open ? "tasks-drawer-open" : ""}`}
        role="dialog" aria-modal="false" aria-label="Smart Alerts & Tasks" aria-hidden={!open}
      >
        <div className="tasks-drawer-header">
          <span className="tasks-drawer-title"><span aria-hidden>🔔</span> Smart Alerts &amp; Tasks</span>
          <button ref={closeBtnRef} className="tasks-drawer-close" onClick={onClose} aria-label="Close Smart Alerts & Tasks"><Icon name="x" size={18} /></button>
        </div>

        {loading || !data ? (
          <div className="tdw-loading">Loading…</div>
        ) : selectedId && detail ? (
          <div className="tasks-drawer-body">
            {detailLoading && <div className="tdw-loading" style={{ padding: "4px 0 12px" }}>Refreshing…</div>}
            <TaskDetailView
              task={detail.task} activity={detail.activity}
              canEdit={data.canEdit} canDelete={data.canDelete} canComplete={data.canComplete}
              users={data.users} branches={data.branches} suppliers={data.suppliers}
              onBack={closeDetail} onChanged={refetchDetail} tz={tz}
            />
          </div>
        ) : (
          <>
            <div className="tasks-drawer-tabs" role="tablist">
              <button role="tab" aria-selected={tab === "tasks"} className={`tdw-tab ${tab === "tasks" ? "tdw-tab-active" : ""}`} onClick={() => setTab("tasks")}>Tasks ({tasksRows.length})</button>
              <button role="tab" aria-selected={tab === "reminders"} className={`tdw-tab ${tab === "reminders" ? "tdw-tab-active" : ""}`} onClick={() => setTab("reminders")}>Reminders ({reminderRows.length})</button>
            </div>

            {(tab === "tasks" ? data.canCreate : data.canEdit) && (
              <div className="tasks-drawer-actions">
                <CreateTaskWizard users={data.users} branches={data.branches} suppliers={data.suppliers} isReminder={tab === "reminders"} onCreated={refetchList} />
              </div>
            )}

            <div className="tasks-drawer-body">
              {tab === "tasks" ? (
                <>
                  {/* The exact same "detected issue -> recommended action -> Create Task" panel
                      the full Tasks page shows (getManagementSuggestions + this component,
                      reused verbatim) — renders nothing itself when there's nothing to flag. */}
                  <ManagementSuggestions items={data.managementSuggestions} canCreate={data.canCreate} users={data.users} branches={data.branches} suppliers={data.suppliers} />
                  {tasksRows.length === 0 ? (
                    <div className="tdw-empty">Nothing needs attention right now.</div>
                  ) : (
                    <>
                      <TaskGroup title="Overdue" rows={overdueRows} canComplete={data.canComplete} onOpenTask={openTask} onCompleted={refetchList} />
                      <TaskGroup title="Due Today" rows={dueTodayRows} canComplete={data.canComplete} onOpenTask={openTask} onCompleted={refetchList} />
                      <TaskGroup title="Upcoming" rows={upcomingRows} canComplete={data.canComplete} onOpenTask={openTask} onCompleted={refetchList} />
                    </>
                  )}
                </>
              ) : reminderRows.length === 0 ? (
                <div className="tdw-empty">No reminders set.</div>
              ) : (
                <>
                  {buckets.past.length > 0 && (
                    <div className="tdw-section">
                      <div className="tdw-section-head"><span>Past</span><span className="tdw-section-count">{buckets.past.length}</span></div>
                      <div className="tdw-section-list">{buckets.past.map((r) => <ReminderItem key={r.id} t={r} tz={tz} canEdit={data.canEdit} canDelete={data.canDelete} users={data.users} branches={data.branches} suppliers={data.suppliers} onChanged={refetchList} />)}</div>
                    </div>
                  )}
                  {buckets.today.length > 0 && (
                    <div className="tdw-section">
                      <div className="tdw-section-head"><span>Today</span><span className="tdw-section-count">{buckets.today.length}</span></div>
                      <div className="tdw-section-list">{buckets.today.map((r) => <ReminderItem key={r.id} t={r} tz={tz} canEdit={data.canEdit} canDelete={data.canDelete} users={data.users} branches={data.branches} suppliers={data.suppliers} onChanged={refetchList} />)}</div>
                    </div>
                  )}
                  {buckets.tomorrow.length > 0 && (
                    <div className="tdw-section">
                      <div className="tdw-section-head"><span>Tomorrow</span><span className="tdw-section-count">{buckets.tomorrow.length}</span></div>
                      <div className="tdw-section-list">{buckets.tomorrow.map((r) => <ReminderItem key={r.id} t={r} tz={tz} canEdit={data.canEdit} canDelete={data.canDelete} users={data.users} branches={data.branches} suppliers={data.suppliers} onChanged={refetchList} />)}</div>
                    </div>
                  )}
                  {buckets.later.length > 0 && (
                    <div className="tdw-section">
                      <div className="tdw-section-head"><span>Later</span><span className="tdw-section-count">{buckets.later.length}</span></div>
                      <div className="tdw-section-list">{buckets.later.map((r) => <ReminderItem key={r.id} t={r} tz={tz} canEdit={data.canEdit} canDelete={data.canDelete} users={data.users} branches={data.branches} suppliers={data.suppliers} onChanged={refetchList} />)}</div>
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </aside>
    </>
  );

  // Portaled to document.body — the drawer is fixed-position and must escape any ancestor's own
  // stacking context/overflow (the dashboard's scroll containers, card padding, etc.), the exact
  // same reasoning FarajAIPanel's own modal already follows.
  if (!mounted) return null;
  return createPortal(content, document.body);
}
