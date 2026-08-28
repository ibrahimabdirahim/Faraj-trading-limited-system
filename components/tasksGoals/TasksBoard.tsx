"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import SummaryCard from "@/components/shared/SummaryCard";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import { toast } from "@/lib/toast";
import { fmtDate } from "@/lib/format";
import { completeTask } from "@/app/actions";
import { TASK_PRIORITY_LABELS, TASK_CATEGORY_LABELS, TASK_STATUS_LABELS, normalizeTaskCategory, type TaskRow } from "@/lib/taskTypes";
import { TASK_CATEGORY_META } from "./taskCategoryMeta";
import TaskCategoryPanel from "./TaskCategoryPanel";
import CreateTaskWizard from "./CreateTaskWizard";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type UserOption = { id: string; name: string; roleName: string };
type BranchOption = { id: string; name: string };
type SupplierOption = { id: string; name: string };

const VIEWS = [
  { value: "all", label: "All" }, { value: "mine", label: "My Tasks" }, { value: "assigned-by-me", label: "Assigned By Me" },
  { value: "overdue", label: "Overdue" }, { value: "due-today", label: "Due Today" }, { value: "upcoming", label: "Upcoming" },
  { value: "completed", label: "Completed" }, { value: "cancelled", label: "Cancelled" },
];
const STATUS_CLASS: Record<string, string> = { todo: "pending", in_progress: "pending", completed: "approved", cancelled: "blocked" };
const PRIORITY_DOT_COLOR: Record<string, string> = { high: "var(--warn)", medium: "var(--info)", low: "var(--muted)" };

// The operational command center: 5 clickable KPI cards, a category filter panel, the existing
// 8 status-filter tabs, search + an advanced Filter popover, Create Task/Reminder, and a
// responsive row list (a real desktop "table" via CSS grid that collapses to stacked cards on
// mobile via a media query — one markup, not two — see the .task-row rules in globals.css).
export default function TasksBoard({
  rows, currentUserId, isAdminTier, canCreate, canComplete, users, branches, suppliers, initialView,
}: {
  rows: TaskRow[]; currentUserId: string; isAdminTier: boolean;
  canCreate: boolean; canComplete: boolean;
  users: UserOption[]; branches: BranchOption[]; suppliers: SupplierOption[];
  initialView?: string;
}) {
  const router = useRouter();
  const [view, setView] = useState(initialView ?? "all");
  const [category, setCategory] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [priority, setPriority] = useState("");
  const [assignedToId, setAssignedToId] = useState("");
  const [branchId, setBranchId] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const kpis = useMemo(() => ({
    overdue: rows.filter((r) => r.overdue).length,
    dueToday: rows.filter((r) => r.dueToday).length,
    upcoming: rows.filter((r) => !r.overdue && !r.dueToday && !["completed", "cancelled"].includes(r.status)).length,
    completed: rows.filter((r) => r.status === "completed").length,
    active: rows.filter((r) => !["completed", "cancelled"].includes(r.status)).length,
  }), [rows]);

  const byCategory = useMemo(
    () => (category ? rows.filter((r) => normalizeTaskCategory(r.category) === category) : rows),
    [rows, category],
  );

  const filtered = useMemo(() => byCategory.filter((r) => {
    if (view === "mine" && r.assignedToId !== currentUserId) return false;
    if (view === "assigned-by-me" && r.createdById !== currentUserId) return false;
    if (view === "overdue" && !r.overdue) return false;
    if (view === "due-today" && !r.dueToday) return false;
    if (view === "upcoming" && (r.overdue || r.dueToday || ["completed", "cancelled"].includes(r.status))) return false;
    if (view === "completed" && r.status !== "completed") return false;
    if (view === "cancelled" && r.status !== "cancelled") return false;
    if (view === "active" && ["completed", "cancelled"].includes(r.status)) return false;
    if (priority && r.priority !== priority) return false;
    if (assignedToId && r.assignedToId !== assignedToId) return false;
    if (branchId && r.branchId !== branchId) return false;
    if (q && !`${r.title} ${r.description} ${r.assignedToName ?? ""}`.toLowerCase().includes(q.toLowerCase())) return false;
    return true;
  }), [byCategory, view, priority, assignedToId, branchId, q, currentUserId]);

  async function quickComplete(r: TaskRow) {
    setBusyId(r.id);
    try {
      const res = await completeTask(r.id, r.version);
      if (res.ok) { toast("Task completed", r.title); router.refresh(); }
      else toast("Could not complete this task", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Something went wrong", "Please try again.", "err");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <div className="task-kpi-grid">
        <SummaryCard icon={<Icon name="alert" size={16} />} iconBg="var(--crit-soft)" iconColor="var(--crit)" label="Overdue">
          <button className="kpi-val num" style={{ background: "none", border: "none", padding: 0, cursor: "pointer", font: "inherit", color: "inherit" }} onClick={() => setView("overdue")}>{kpis.overdue}</button>
        </SummaryCard>
        <SummaryCard icon={<Icon name="bell" size={16} />} iconBg="var(--warn-soft)" iconColor="var(--warn)" label="Due Today">
          <button className="kpi-val num" style={{ background: "none", border: "none", padding: 0, cursor: "pointer", font: "inherit", color: "inherit" }} onClick={() => setView("due-today")}>{kpis.dueToday}</button>
        </SummaryCard>
        <SummaryCard icon={<Icon name="trendUp" size={16} />} iconBg="var(--info-soft)" iconColor="var(--info)" label="Upcoming">
          <button className="kpi-val num" style={{ background: "none", border: "none", padding: 0, cursor: "pointer", font: "inherit", color: "inherit" }} onClick={() => setView("upcoming")}>{kpis.upcoming}</button>
        </SummaryCard>
        <SummaryCard icon={<Icon name="checkCircle" size={16} />} iconBg="var(--good-soft)" iconColor="var(--good)" label="Completed">
          <button className="kpi-val num" style={{ background: "none", border: "none", padding: 0, cursor: "pointer", font: "inherit", color: "inherit" }} onClick={() => setView("completed")}>{kpis.completed}</button>
        </SummaryCard>
        <SummaryCard icon={<Icon name="report" size={16} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Total Active Tasks">
          <button className="kpi-val num" style={{ background: "none", border: "none", padding: 0, cursor: "pointer", font: "inherit", color: "inherit" }} onClick={() => setView("active")}>{kpis.active}</button>
        </SummaryCard>
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12, alignItems: "center" }}>
        {VIEWS.map((v) => (
          <button key={v.value} className={`btn ${view === v.value ? "btn-primary" : ""}`} style={{ padding: "6px 12px", fontSize: 12.5 }} onClick={() => setView(v.value)}>{v.label}</button>
        ))}
        <div className="spacer" />
        <div style={{ minWidth: 180 }}><SearchInput value={q} onChange={setQ} placeholder="Search tasks…" /></div>
        <button className={`btn ${showFilters ? "btn-primary" : ""}`} onClick={() => setShowFilters((s) => !s)}><Icon name="filter" size={14} className="ico" />Filter</button>
        {canCreate && (
          <>
            <CreateTaskWizard users={users} branches={branches} suppliers={suppliers} />
            <CreateTaskWizard users={users} branches={branches} suppliers={suppliers} isReminder />
          </>
        )}
      </div>

      {showFilters && (
        <div className="card" style={{ padding: 14, marginBottom: 16, display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ minWidth: 140 }}><label className="field-label">Priority</label>
            <select className="field" value={priority} onChange={(e) => setPriority(e.target.value)}>
              <option value="">All</option>{Object.entries(TASK_PRIORITY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          {isAdminTier && (
            <div className="fg" style={{ minWidth: 170 }}><label className="field-label">Assigned User</label>
              <select className="field" value={assignedToId} onChange={(e) => setAssignedToId(e.target.value)}>
                <option value="">All</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </div>
          )}
          <div className="fg" style={{ minWidth: 150 }}><label className="field-label">Branch</label>
            <select className="field" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              <option value="">All</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
          {(priority || assignedToId || branchId) && (
            <button className="btn" onClick={() => { setPriority(""); setAssignedToId(""); setBranchId(""); }}><Icon name="x" size={14} className="ico" />Reset</button>
          )}
        </div>
      )}

      <div className="task-layout">
        <TaskCategoryPanel tasks={rows} selected={category} onSelect={setCategory} />

        <div>
          {filtered.length === 0 ? (
            <EmptyState icon="checkCircle" title="No tasks match this view" description="Try a different filter or category, or create a new task." />
          ) : (
            <div className="card" style={{ padding: 0 }}>
              {filtered.map((r) => {
                const meta = TASK_CATEGORY_META[normalizeTaskCategory(r.category)];
                const CatIcon = meta.icon;
                const canQuickComplete = canComplete && !["completed", "cancelled"].includes(r.status);
                return (
                  <div className="task-row" key={r.id}>
                    <span className="task-row-check">
                      {canQuickComplete ? (
                        <input type="checkbox" className="task-check" checked={false} disabled={busyId === r.id} onChange={() => quickComplete(r)} title="Mark complete" />
                      ) : (
                        <span style={{ width: 8, height: 8, borderRadius: "50%", background: PRIORITY_DOT_COLOR[r.priority], display: "inline-block" }} />
                      )}
                    </span>
                    <Link href={`/tasks-goals/tasks/${r.id}`} className="task-row-main">
                      <span className="task-cat-ico" style={{ background: meta.softColor, color: meta.color, flex: "none" }}><CatIcon size={13} /></span>
                      <span style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 620, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.title}</div>
                        <div style={{ fontSize: 11, color: "var(--muted)" }}>{TASK_CATEGORY_LABELS[r.category as keyof typeof TASK_CATEGORY_LABELS] ?? meta.label}</div>
                      </span>
                    </Link>
                    <Link href={`/tasks-goals/tasks/${r.id}`} className="task-row-meta">
                      <div style={{ fontSize: 12.5 }}>{r.assignedToName ?? "Unassigned"}</div>
                      <div style={{ fontSize: 11, color: "var(--muted)" }}>{r.branchName ?? "Company-wide"}</div>
                    </Link>
                    <Link href={`/tasks-goals/tasks/${r.id}`} className="task-row-priority">
                      <span style={{ width: 8, height: 8, borderRadius: "50%", background: PRIORITY_DOT_COLOR[r.priority], display: "inline-block" }} />
                      {TASK_PRIORITY_LABELS[r.priority as keyof typeof TASK_PRIORITY_LABELS] ?? r.priority}
                    </Link>
                    <Link href={`/tasks-goals/tasks/${r.id}`} className="task-row-due">
                      {r.dueDate ? fmtDate(r.dueDate) : "No due date"}
                      {r.overdue && <span className="status blocked" style={{ marginLeft: 6 }}><i />Overdue</span>}
                      {r.dueToday && <span className="status pending" style={{ marginLeft: 6 }}><i />Today</span>}
                    </Link>
                    <Link href={`/tasks-goals/tasks/${r.id}`} className="task-row-status">
                      <span className={`status ${STATUS_CLASS[r.status] ?? "pending"}`}><i />{TASK_STATUS_LABELS[r.status as keyof typeof TASK_STATUS_LABELS] ?? r.status}</span>
                    </Link>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
