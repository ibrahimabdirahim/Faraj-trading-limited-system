"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createGoal, updateGoal, type GoalInput } from "@/app/actions";
import { GOAL_CATEGORY_META, SELECTABLE_GOAL_CATEGORIES } from "./goalCategoryMeta";
import { normalizeGoalCategory } from "@/lib/goalTypes";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type UserOption = { id: string; name: string; roleName: string };
type BranchOption = { id: string; name: string };
type EditingGoal = { id: string; version: number } & GoalInput;

// Per-category copy for step 2 — the underlying GoalInput fields never change (no schema/action
// change needed for this), only how the target-value field is labeled/explained, since what
// "current value" means differs by category (see getDebtReductionProgress/
// getBranchExpansionProgress in lib/goals.ts: a reduction/opened-count delta, never a raw balance
// or headcount).
const FIELD_HINTS: Record<string, { targetLabel: string; hint: string; showCurrency: boolean }> = {
  "cash-collection": { targetLabel: "Target Cash to Collect", hint: "The cash amount you want collected by the target date.", showCurrency: true },
  "branch-expansion": { targetLabel: "Target New Branches to Open", hint: "How many new branches to open before the target date (e.g. 3).", showCurrency: false },
  "debt-reduction": { targetLabel: "Target Amount to Reduce Debt By", hint: "How much you want the outstanding supplier balance reduced by.", showCurrency: true },
  "revenue-growth": { targetLabel: "Target Revenue", hint: "The revenue figure you're aiming for.", showCurrency: true },
  "inventory-improvement": { targetLabel: "Target Value", hint: "A number you'll track manually, e.g. stock-outs to eliminate.", showCurrency: false },
  "supplier-management": { targetLabel: "Target Value", hint: "e.g. a target outstanding balance or number of suppliers on terms.", showCurrency: true },
  "team-performance": { targetLabel: "Target Score", hint: "A number you'll track manually, e.g. a performance score or count.", showCurrency: false },
  "distribution-growth": { targetLabel: "Target Value", hint: "e.g. number of deliveries or new distribution routes.", showCurrency: false },
  "operational-improvement": { targetLabel: "Target Value", hint: "A number you'll track manually, e.g. errors reduced or days saved.", showCurrency: false },
  custom: { targetLabel: "Target Value", hint: "Whatever number best represents success for this goal.", showCurrency: true },
};
const DEFAULT_HINT = FIELD_HINTS.custom;

const EMPTY: GoalInput = {
  name: "", description: "", category: "", scope: "company",
  branchId: "", responsibleId: "", startDate: "", targetDate: "", targetValue: 0, currency: "CDF", notes: "",
};

export default function CreateGoalWizard({
  goal, users, branches, trigger,
}: {
  goal?: EditingGoal; users: UserOption[]; branches: BranchOption[]; trigger?: React.ReactNode;
}) {
  const router = useRouter();
  const editing = !!goal;
  const [open, setOpen] = useState(false);
  // Editing locks the category — jump straight to step 1 (the form). Creating always starts on
  // step 0 (the category grid) since a goal's fields are meaningless without one chosen first.
  const [step, setStep] = useState<0 | 1>(editing ? 1 : 0);
  const [f, setF] = useState<GoalInput>({ ...EMPTY, ...(goal ?? {}) });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof GoalInput>(k: K, v: GoalInput[K]) => setF((p) => ({ ...p, [k]: v }));

  function reset() {
    setStep(editing ? 1 : 0);
    setF({ ...EMPTY, ...(goal ?? {}) });
    setError(null);
  }

  function pickCategory(cat: string) {
    set("category", cat);
    setStep(1);
  }

  async function save() {
    setError(null);
    if (!f.category) { setError("Choose a category first."); return; }
    if (!f.name.trim()) { setError("Goal name is required."); return; }
    if (!f.startDate || !f.targetDate) { setError("Start and target dates are required."); return; }
    if (!f.targetValue || f.targetValue <= 0) { setError("Target value must be greater than zero."); return; }
    setSaving(true);
    try {
      const hint = FIELD_HINTS[f.category] ?? DEFAULT_HINT;
      const input: GoalInput = {
        ...f, targetValue: Number(f.targetValue),
        branchId: f.scope === "branch" ? f.branchId || undefined : undefined,
        responsibleId: f.responsibleId || undefined,
        currency: hint.showCurrency ? f.currency : undefined,
      };
      const res = editing ? await updateGoal({ ...input, id: goal.id, version: goal.version }) : await createGoal(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Goal updated" : "Goal created", f.name);
        router.refresh();
      } else setError(res.error ?? "Could not save this goal.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  const meta = f.category ? GOAL_CATEGORY_META[normalizeGoalCategory(f.category)] : undefined;
  const hint = f.category ? (FIELD_HINTS[f.category] ?? DEFAULT_HINT) : DEFAULT_HINT;

  return (
    <>
      {trigger
        ? <span onClick={() => { reset(); setOpen(true); }}>{trigger}</span>
        : <button className="btn btn-primary" onClick={() => { reset(); setOpen(true); }}><Icon name="plus" className="ico" size={16} />Create Goal</button>}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: step === 0 ? 640 : 560 }}>
            <div className="modal-head">
              <Icon name="trophy" size={20} stroke={2} />
              <h3>{editing ? "Edit Goal" : step === 0 ? "Create Business Goal — Choose a Category" : "Create Business Goal — Details"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button>
            </div>
            {!editing && (
              <div className="steps">
                {["Category", "Details"].map((l, i) => (
                  <div key={l} className={`step ${i === step ? "on" : ""} ${i < step ? "done" : ""}`}>
                    <div className="step-num">{i < step ? <Icon name="check" size={13} stroke={3} /> : i + 1}</div>{l}
                  </div>
                ))}
              </div>
            )}

            <div className="modal-body">
              {step === 0 && (
                <div className="goal-cat-grid">
                  {SELECTABLE_GOAL_CATEGORIES.map((cat) => {
                    const m = GOAL_CATEGORY_META[cat];
                    const CatIcon = m.icon;
                    return (
                      <button
                        key={cat} type="button" className="goal-cat-pick"
                        style={f.category === cat ? { borderColor: m.color, background: m.softColor } : undefined}
                        onClick={() => pickCategory(cat)}
                      >
                        <span className="goal-cat-pick-ico" style={{ background: m.softColor, color: m.color }}><CatIcon size={17} /></span>
                        <span className="goal-cat-pick-label">{m.label}</span>
                        <span className="goal-cat-pick-desc">{m.description}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {step === 1 && (
                <>
                  {meta && (
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
                      <span style={{ width: 26, height: 26, borderRadius: 7, display: "grid", placeItems: "center", background: meta.softColor, color: meta.color }}><meta.icon size={13} /></span>
                      <span style={{ fontSize: 12.5, fontWeight: 640 }}>{meta.label}</span>
                      {!editing && <button type="button" className="btn" style={{ marginLeft: "auto", padding: "4px 10px", fontSize: 11.5 }} onClick={() => setStep(0)}>Change category</button>}
                    </div>
                  )}
                  <div className="fg" style={{ marginBottom: 12 }}><label className="field-label">Goal Name</label><input className="field" value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Monthly Cash Collection" autoFocus /></div>
                  <div className="fg" style={{ marginBottom: 12 }}><label className="field-label">Description</label><textarea className="field" rows={2} value={f.description} onChange={(e) => set("description", e.target.value)} /></div>

                  <div className="fg" style={{ marginBottom: 12 }}><label className="field-label">Scope</label>
                    <select className="field" value={f.scope} onChange={(e) => set("scope", e.target.value)}>
                      <option value="company">Company Goal</option>
                      <option value="branch">Branch Goal</option>
                    </select>
                  </div>
                  {f.scope === "branch" && (
                    <div className="fg" style={{ marginBottom: 12 }}><label className="field-label">Branch</label>
                      <select className="field" value={f.branchId} onChange={(e) => set("branchId", e.target.value)}>
                        <option value="">— Select branch —</option>
                        {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                      </select>
                    </div>
                  )}

                  <div className="fg" style={{ marginBottom: 12 }}><label className="field-label">Responsible Person</label>
                    <select className="field" value={f.responsibleId} onChange={(e) => set("responsibleId", e.target.value)}>
                      <option value="">— Unassigned —</option>
                      {users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.roleName})</option>)}
                    </select>
                  </div>

                  <div className="field-row" style={{ marginBottom: 12 }}>
                    <div className="fg"><label className="field-label">Start Date</label><input type="date" className="field num" value={f.startDate} onChange={(e) => set("startDate", e.target.value)} /></div>
                    <div className="fg"><label className="field-label">Target Date</label><input type="date" className="field num" value={f.targetDate} onChange={(e) => set("targetDate", e.target.value)} /></div>
                  </div>

                  <div className="field-row" style={{ marginBottom: 4 }}>
                    <div className="fg">
                      <label className="field-label">{hint.targetLabel}</label>
                      {hint.showCurrency ? (
                        <div className="cur-input"><span className="pre">{f.currency === "USD" ? "$" : "FC"}</span><input className="num" inputMode="numeric" value={f.targetValue || ""} onChange={(e) => set("targetValue", Number(e.target.value.replace(/[^0-9.]/g, "")) || 0)} placeholder="0" /></div>
                      ) : (
                        <input className="field num" inputMode="numeric" value={f.targetValue || ""} onChange={(e) => set("targetValue", Number(e.target.value.replace(/[^0-9.]/g, "")) || 0)} placeholder="0" />
                      )}
                    </div>
                    {hint.showCurrency && (
                      <div className="fg" style={{ maxWidth: 120 }}><label className="field-label">Currency</label>
                        <select className="field" value={f.currency} onChange={(e) => set("currency", e.target.value)}><option>CDF</option><option>USD</option></select>
                      </div>
                    )}
                  </div>
                  <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 12 }}>{hint.hint}</div>

                  {meta && !meta.autoTrackable && (
                    <div className="notice" style={{ margin: "0 0 12px" }}><Icon name="info" className="ico" size={18} />
                      <div>This category has no automatic data source yet — progress is entered manually after creating the goal. Clearly labeled as <b>Manual Tracking</b>.</div></div>
                  )}
                  {meta && meta.autoTrackable && (
                    <div className="notice" style={{ margin: "0 0 12px", background: "var(--good-soft)", borderColor: "color-mix(in srgb,var(--good) 30%,transparent)" }}>
                      <Icon name="checkCircle" className="ico" size={18} />
                      <div>Progress for this category can be synced from real Faraj OS data after the goal is created.</div></div>
                  )}

                  <div className="fg"><label className="field-label">Notes</label><textarea className="field" rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} /></div>
                  {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
                </>
              )}
            </div>

            {step === 1 && (
              <div className="modal-foot">
                <button className="btn" onClick={() => setOpen(false)}>Cancel</button>
                <div className="spacer" />
                <button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Create Goal"}</button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
