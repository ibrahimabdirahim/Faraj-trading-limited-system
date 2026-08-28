"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createTask, updateTask, getProductOptionsForTasks, getGoalOptionsForTasks, type TaskInput } from "@/app/actions";
import { TASK_CATEGORY_META, SELECTABLE_TASK_CATEGORIES } from "./taskCategoryMeta";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type UserOption = { id: string; name: string; roleName: string };
type BranchOption = { id: string; name: string };
type SupplierOption = { id: string; name: string };
type EditingTask = { id: string; version: number } & TaskInput;

const OFFSET_PRESETS = [
  { value: "at_due", label: "At due time" },
  { value: "15_min", label: "15 minutes before" },
  { value: "1_hour", label: "1 hour before" },
  { value: "1_day", label: "1 day before" },
  { value: "custom", label: "Custom — pick an exact date & time" },
];
const REPEAT_OPTIONS = [
  { value: "never", label: "Never" }, { value: "daily", label: "Daily" }, { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" }, { value: "custom", label: "Custom — every N days" },
];

function pad(n: number): string { return String(n).padStart(2, "0"); }
function toLocalParts(d: Date): { date: string; time: string } {
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

// Computes the actual reminderDate/Time from a due date/time + an offset preset, client-side —
// no server-side offset field/logic exists at all (see the wizard's own design note: editing a
// task later shows the resulting date/time, not which preset produced it).
function computeReminderFromOffset(dueDate: string, dueTime: string, offset: string): { date: string; time: string } | null {
  if (!dueDate) return null;
  const due = new Date(`${dueDate}T${dueTime || "09:00"}:00`);
  if (offset === "15_min") due.setMinutes(due.getMinutes() - 15);
  else if (offset === "1_hour") due.setHours(due.getHours() - 1);
  else if (offset === "1_day") due.setDate(due.getDate() - 1);
  return toLocalParts(due);
}

type FormState = {
  title: string; description: string; category: string; priority: string;
  assignedToId: string; branchId: string; supplierId: string;
  dueDate: string; dueTime: string;
  goalId: string; productId: string; productName: string;
  status: string;
  notifyAssignee: boolean;
  sendReminder: boolean; reminderOffset: string;
  reminderDate: string; reminderTime: string;
  repeatReminder: boolean; reminderRepeat: string; reminderRepeatDays: string;
  initialNote: string;
};

const EMPTY: FormState = {
  title: "", description: "", category: "", priority: "medium",
  assignedToId: "", branchId: "", supplierId: "",
  dueDate: "", dueTime: "",
  goalId: "", productId: "", productName: "",
  status: "todo",
  notifyAssignee: true,
  sendReminder: false, reminderOffset: "at_due",
  reminderDate: "", reminderTime: "09:00",
  repeatReminder: false, reminderRepeat: "never", reminderRepeatDays: "",
  initialNote: "",
};

// A prefill (from ManagementSuggestions or a Faraj-AI-drafted task) only ever sets a handful of
// simple fields (title/category/priority/branchId/supplierId) — pulled out explicitly rather than
// blindly spreading the whole Partial<TaskInput> onto FormState, since several FormState fields
// (e.g. reminderRepeatDays) are typed differently than their TaskInput counterparts for form-input
// purposes (string vs. number).
function applyPrefill(base: FormState, prefill: Partial<TaskInput> | undefined, isReminder: boolean): FormState {
  const withPrefill: FormState = {
    ...base,
    title: prefill?.title ?? base.title,
    priority: prefill?.priority ?? base.priority,
    branchId: prefill?.branchId ?? base.branchId,
    supplierId: prefill?.supplierId ?? base.supplierId,
  };
  return { ...withPrefill, category: isReminder ? "custom-reminder" : (base.category || prefill?.category || "") };
}

function fromEditingTask(task?: EditingTask): FormState {
  if (!task) return EMPTY;
  const hasReminder = !!task.reminderDate;
  return {
    ...EMPTY,
    title: task.title, description: task.description, category: task.category, priority: task.priority,
    assignedToId: task.assignedToId ?? "", branchId: task.branchId ?? "", supplierId: task.supplierId ?? "",
    dueDate: task.dueDate ?? "", dueTime: task.dueTime ?? "",
    goalId: task.goalId ?? "", productId: task.linkedRecordType === "product" ? (task.linkedRecordId ?? "") : "", productName: task.linkedRecordType === "product" ? (task.linkedRecordLabel ?? "") : "",
    sendReminder: hasReminder, reminderOffset: "custom",
    reminderDate: task.reminderDate ?? "", reminderTime: task.reminderTime || "09:00",
    repeatReminder: (task.reminderRepeat ?? "never") !== "never", reminderRepeat: task.reminderRepeat ?? "never", reminderRepeatDays: task.reminderRepeatDays ? String(task.reminderRepeatDays) : "",
  };
}

export default function CreateTaskWizard({
  task, users, branches, suppliers, isReminder = false, prefill, trigger, onCreated,
}: {
  task?: EditingTask; users: UserOption[]; branches: BranchOption[]; suppliers: SupplierOption[];
  isReminder?: boolean; prefill?: Partial<TaskInput>; trigger?: React.ReactNode; onCreated?: () => void;
}) {
  const router = useRouter();
  const editing = !!task;
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<0 | 1>(editing || isReminder ? 1 : 0);
  const [f, setF] = useState<FormState>(applyPrefill(fromEditingTask(task), prefill, isReminder));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [products, setProducts] = useState<{ id: string; name: string }[]>([]);
  const [goals, setGoals] = useState<{ id: string; name: string }[]>([]);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((p) => ({ ...p, [k]: v }));

  // Lazy-fetched only while the wizard is actually open — mirrors ReportWizard's own
  // getProductOptionsForDailyReport precedent, never fetched on every page load.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getProductOptionsForTasks().then((rows) => { if (!cancelled) setProducts(rows); }).catch(() => { if (!cancelled) setProducts([]); });
    getGoalOptionsForTasks().then((rows) => { if (!cancelled) setGoals(rows); }).catch(() => { if (!cancelled) setGoals([]); });
    return () => { cancelled = true; };
  }, [open]);

  function reset() {
    setStep(editing || isReminder ? 1 : 0);
    setF(applyPrefill(fromEditingTask(task), prefill, isReminder));
    setError(null);
  }

  function pickCategory(cat: string) {
    set("category", cat);
    setStep(1);
  }

  async function save() {
    setError(null);
    if (!f.category) { setError("Choose a category first."); return; }
    if (!f.title.trim()) { setError("Title is required."); return; }
    if (!isReminder && f.sendReminder && f.reminderOffset !== "custom" && !f.dueDate) {
      setError("Set a due date first, or choose Custom to pick an exact reminder time.");
      return;
    }

    let reminderDate = "", reminderTime = "";
    if (isReminder) {
      if (!f.reminderDate) { setError("Reminder date is required."); return; }
      reminderDate = f.reminderDate; reminderTime = f.reminderTime || "09:00";
    } else if (f.sendReminder) {
      if (f.reminderOffset === "custom") {
        if (!f.reminderDate) { setError("Pick an exact reminder date & time, or choose a preset instead."); return; }
        reminderDate = f.reminderDate; reminderTime = f.reminderTime || "09:00";
      } else {
        const computed = computeReminderFromOffset(f.dueDate, f.dueTime, f.reminderOffset);
        if (computed) { reminderDate = computed.date; reminderTime = computed.time; }
      }
    }
    const repeat = (isReminder || f.repeatReminder) ? f.reminderRepeat : "never";
    if (repeat === "custom" && (!f.reminderRepeatDays || Number(f.reminderRepeatDays) <= 0)) {
      setError("Custom repeat needs a number of days greater than zero.");
      return;
    }

    setSaving(true);
    try {
      const input: TaskInput = {
        title: f.title.trim(), description: f.description, category: f.category, priority: f.priority,
        assignedToId: f.assignedToId || undefined, branchId: f.branchId || undefined, supplierId: f.supplierId || undefined,
        dueDate: isReminder ? undefined : (f.dueDate || undefined), dueTime: isReminder ? undefined : (f.dueTime || undefined),
        reminderDate: reminderDate || undefined, reminderTime: reminderTime || undefined,
        reminderRepeat: repeat, reminderRepeatDays: repeat === "custom" ? Number(f.reminderRepeatDays) : undefined,
        goalId: f.goalId || undefined,
        linkedRecordType: f.productId ? "product" : undefined, linkedRecordId: f.productId || undefined, linkedRecordLabel: f.productName || undefined,
        status: editing ? undefined : f.status,
        notifyAssignee: f.notifyAssignee,
        initialNote: editing ? undefined : (f.initialNote || undefined),
      };
      const res = editing ? await updateTask({ ...input, id: task.id, version: task.version }) : await createTask(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        // Fires on both create AND edit — an embedded caller (e.g. the Dashboard drawer's task
        // detail pane) has no server-rendered page for router.refresh() to affect, so it relies on
        // this callback alone to know a save happened; a page-shaped caller like TasksBoard simply
        // never passes onCreated and is unaffected either way.
        onCreated?.();
        toast(editing ? (isReminder ? "Reminder updated" : "Task updated") : (isReminder ? "Reminder created" : "Task created"), f.title);
        router.refresh();
      } else setError(res.error ?? "Could not save this task.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  const meta = f.category ? TASK_CATEGORY_META[f.category as keyof typeof TASK_CATEGORY_META] : undefined;

  return (
    <>
      {trigger
        ? <span onClick={() => { reset(); setOpen(true); }}>{trigger}</span>
        : <button className="btn btn-primary" onClick={() => { reset(); setOpen(true); }}><Icon name="plus" className="ico" size={16} />{isReminder ? "Create Reminder" : "Create Task"}</button>}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: step === 0 ? 640 : 560 }}>
            <div className="modal-head">
              <Icon name={isReminder ? "bell" : "report"} size={20} stroke={2} />
              <h3>{editing ? (isReminder ? "Edit Reminder" : "Edit Task") : step === 0 ? "Create Task — Choose a Category" : isReminder ? "Create Reminder" : "Create Task — Details"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button>
            </div>
            {!editing && !isReminder && (
              <div className="steps">
                {["Category", "Details"].map((l, i) => (
                  <div key={l} className={`step ${i === step ? "on" : ""} ${i < step ? "done" : ""}`}>
                    <div className="step-num">{i < step ? <Icon name="check" size={13} stroke={3} /> : i + 1}</div>{l}
                  </div>
                ))}
              </div>
            )}

            <div className="modal-body task-wizard-body">
              {step === 0 && (
                <div className="task-cat-grid">
                  {SELECTABLE_TASK_CATEGORIES.filter((c) => c !== "custom-reminder").map((cat) => {
                    const m = TASK_CATEGORY_META[cat];
                    const CatIcon = m.icon;
                    return (
                      <button
                        key={cat} type="button" className="task-cat-pick"
                        style={f.category === cat ? { borderColor: m.color, background: m.softColor } : undefined}
                        onClick={() => pickCategory(cat)}
                      >
                        <span className="task-cat-pick-ico" style={{ background: m.softColor, color: m.color }}><CatIcon size={17} /></span>
                        <span className="task-cat-pick-label">{m.label}</span>
                        <span className="task-cat-pick-desc">{m.description}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {step === 1 && (
                <>
                  {meta && !isReminder && (
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
                      <span style={{ width: 26, height: 26, borderRadius: 7, display: "grid", placeItems: "center", background: meta.softColor, color: meta.color }}><meta.icon size={13} /></span>
                      <span style={{ fontSize: 12.5, fontWeight: 640 }}>{meta.label}</span>
                      {f.category === "business-goals" && <span style={{ fontSize: 10.5, color: "var(--muted)" }}>— {meta.description}</span>}
                      {!editing && <button type="button" className="btn" style={{ marginLeft: "auto", padding: "4px 10px", fontSize: 11.5 }} onClick={() => setStep(0)}>Change category</button>}
                    </div>
                  )}

                  <div className="fg" style={{ marginBottom: 12 }}><label className="field-label">{isReminder ? "Reminder Title" : "Task Title"}</label><input className="field" value={f.title} onChange={(e) => set("title", e.target.value)} placeholder={isReminder ? "e.g. Call supplier tomorrow at 10:00" : "e.g. Follow up Congo Trading payment"} autoFocus /></div>
                  <div className="fg" style={{ marginBottom: 12 }}><label className="field-label">Description</label><textarea className="field" rows={2} value={f.description} onChange={(e) => set("description", e.target.value)} /></div>

                  {!isReminder && (
                    <>
                      <div className="field-row" style={{ marginBottom: 12 }}>
                        <div className="fg"><label className="field-label">Priority</label>
                          <select className="field" value={f.priority} onChange={(e) => set("priority", e.target.value)}>
                            <option value="high">🔴 High</option><option value="medium">🟠 Medium</option><option value="low">🔵 Low</option>
                          </select>
                        </div>
                        <div className="fg"><label className="field-label">Status</label>
                          <select className="field" value={f.status} onChange={(e) => set("status", e.target.value)} disabled={editing}>
                            <option value="todo">To Do</option><option value="in_progress">In Progress</option>
                          </select>
                        </div>
                      </div>

                      <div className="field-row" style={{ marginBottom: 12 }}>
                        <div className="fg"><label className="field-label">Assigned To</label>
                          <select className="field" value={f.assignedToId} onChange={(e) => set("assignedToId", e.target.value)}>
                            <option value="">— Unassigned —</option>
                            {users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.roleName})</option>)}
                          </select>
                        </div>
                        <div className="fg"><label className="field-label">Branch</label>
                          <select className="field" value={f.branchId} onChange={(e) => set("branchId", e.target.value)}>
                            <option value="">— Company-wide —</option>
                            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                          </select>
                        </div>
                      </div>

                      <div className="field-row" style={{ marginBottom: 12 }}>
                        <div className="fg"><label className="field-label">Due Date</label><input type="date" className="field num" value={f.dueDate} onChange={(e) => set("dueDate", e.target.value)} /></div>
                        <div className="fg"><label className="field-label">Due Time (optional)</label><input type="time" className="field num" value={f.dueTime} onChange={(e) => set("dueTime", e.target.value)} /></div>
                      </div>

                      <div className="field-row" style={{ marginBottom: 12 }}>
                        <div className="fg"><label className="field-label">Related Business Goal</label>
                          <select className="field" value={f.goalId} onChange={(e) => set("goalId", e.target.value)}>
                            <option value="">— None —</option>
                            {goals.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                          </select>
                        </div>
                        <div className="fg"><label className="field-label">Related Supplier</label>
                          <select className="field" value={f.supplierId} onChange={(e) => set("supplierId", e.target.value)}>
                            <option value="">— None —</option>
                            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                          </select>
                        </div>
                      </div>

                      <div className="fg" style={{ marginBottom: 12 }}><label className="field-label">Related Product</label>
                        <select className="field" value={f.productId} onChange={(e) => { const p = products.find((x) => x.id === e.target.value); set("productId", e.target.value); set("productName", p?.name ?? ""); }}>
                          <option value="">— None —</option>
                          {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                        </select>
                      </div>

                      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, marginBottom: 10 }}>
                        <input type="checkbox" checked={f.sendReminder} onChange={(e) => set("sendReminder", e.target.checked)} />
                        Send reminder before deadline
                      </label>
                      {f.sendReminder && (
                        <div className="field-row" style={{ marginBottom: 12 }}>
                          <div className="fg"><label className="field-label">Reminder Schedule</label>
                            <select className="field" value={f.reminderOffset} onChange={(e) => set("reminderOffset", e.target.value)}>
                              {OFFSET_PRESETS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                            </select>
                          </div>
                          {f.reminderOffset === "custom" && (
                            <div className="fg"><label className="field-label">Exact date &amp; time</label>
                              <div className="field-row" style={{ marginBottom: 0 }}>
                                <input type="date" className="field num" value={f.reminderDate} onChange={(e) => set("reminderDate", e.target.value)} />
                                <input type="time" className="field num" value={f.reminderTime} onChange={(e) => set("reminderTime", e.target.value)} />
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, marginBottom: 10 }}>
                        <input type="checkbox" checked={f.repeatReminder} onChange={(e) => set("repeatReminder", e.target.checked)} disabled={!f.sendReminder} />
                        Repeat reminder
                      </label>
                    </>
                  )}

                  {(isReminder || f.repeatReminder) && (
                    <div className="field-row" style={{ marginBottom: 12 }}>
                      <div className="fg"><label className="field-label">Repeat</label>
                        <select className="field" value={f.reminderRepeat} onChange={(e) => set("reminderRepeat", e.target.value)}>
                          {REPEAT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                      </div>
                      {f.reminderRepeat === "custom" && (
                        <div className="fg"><label className="field-label">Every N days</label><input className="field num" inputMode="numeric" value={f.reminderRepeatDays} onChange={(e) => set("reminderRepeatDays", e.target.value.replace(/[^0-9]/g, ""))} placeholder="e.g. 3" /></div>
                      )}
                    </div>
                  )}

                  {isReminder && (
                    <div className="field-row" style={{ marginBottom: 12 }}>
                      <div className="fg"><label className="field-label">Date</label><input type="date" className="field num" value={f.reminderDate} onChange={(e) => set("reminderDate", e.target.value)} /></div>
                      <div className="fg"><label className="field-label">Time</label><input type="time" className="field num" value={f.reminderTime} onChange={(e) => set("reminderTime", e.target.value)} /></div>
                    </div>
                  )}
                  {isReminder && (
                    <div className="field-row" style={{ marginBottom: 12 }}>
                      <div className="fg"><label className="field-label">Assigned To</label>
                        <select className="field" value={f.assignedToId} onChange={(e) => set("assignedToId", e.target.value)}>
                          <option value="">— Unassigned —</option>
                          {users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.roleName})</option>)}
                        </select>
                      </div>
                      <div className="fg"><label className="field-label">Related item (optional)</label>
                        <select className="field" value={f.supplierId || f.goalId || f.branchId} onChange={(e) => {
                          const val = e.target.value; const [kind, id] = val.split(":");
                          set("supplierId", kind === "supplier" ? id : ""); set("goalId", kind === "goal" ? id : ""); set("branchId", kind === "branch" ? id : "");
                        }}>
                          <option value="">— None —</option>
                          <optgroup label="Suppliers">{suppliers.map((s) => <option key={s.id} value={`supplier:${s.id}`}>{s.name}</option>)}</optgroup>
                          <optgroup label="Business Goals">{goals.map((g) => <option key={g.id} value={`goal:${g.id}`}>{g.name}</option>)}</optgroup>
                          <optgroup label="Branches">{branches.map((b) => <option key={b.id} value={`branch:${b.id}`}>{b.name}</option>)}</optgroup>
                        </select>
                      </div>
                    </div>
                  )}

                  {!isReminder && (
                    <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, marginBottom: 12 }}>
                      <input type="checkbox" checked={f.notifyAssignee} onChange={(e) => set("notifyAssignee", e.target.checked)} />
                      Notify assigned user
                    </label>
                  )}

                  {!editing && !isReminder && (
                    <div className="fg" style={{ marginBottom: 4 }}><label className="field-label">Attach Notes (optional)</label><textarea className="field" rows={2} value={f.initialNote} onChange={(e) => set("initialNote", e.target.value)} placeholder="Recorded as the task's first activity note" /></div>
                  )}
                  {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
                </>
              )}
            </div>

            {step === 1 && (
              <div className="modal-foot">
                <button className="btn" onClick={() => setOpen(false)}>Cancel</button>
                <div className="spacer" />
                <button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : isReminder ? "Create Reminder" : "Create Task"}</button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
