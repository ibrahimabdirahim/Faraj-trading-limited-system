"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createCompanyExpense, updateCompanyExpense, getCompanyExpenseDetailAction } from "@/app/actions";
import { resizeToDataUrl } from "@/lib/image";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import { todayInZone } from "@/lib/format";

type Category = { id: string; name: string };
type Branch = { id: string; name: string };

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const PAYMENT_METHODS = ["Cash", "Bank", "Mobile Money"];
// A function of `tz`, not a module-level constant — "today" must be resolved in the COMPANY
// timezone (see lib/format.ts's todayInZone), which this module has no way to know until the
// component itself receives it as a prop (2026-09-16 "Trace One Wrong Date Against Audit Log").
const emptyForm = (tz: string) => ({ date: todayInZone(tz), categoryId: "", description: "", vendorName: "", branchId: "", scope: "company", currency: "CDF", amount: "", paymentMethod: "Cash", receiptImage: "", notes: "" });
type ExpenseFormState = ReturnType<typeof emptyForm>;

export default function NewExpenseForm({
  categories, branches, expenseId, trigger, open: controlledOpen, onOpenChange, tz,
}: {
  categories: Category[]; branches: Branch[]; expenseId?: string; trigger?: React.ReactNode; tz: string;
  // Optional controlled-open mode (2026-09-09) — for a caller whose own trigger element lives
  // inside something that unmounts as part of the SAME click that's supposed to open this modal
  // (e.g. ExpenseRowActions' "More" dropdown, which closes itself via router-state the instant an
  // item inside it is clicked). Rendering this form's trigger there meant its own `open` state —
  // local to THIS component — was discarded before it ever committed, since the dropdown's own
  // conditional render removed this component from the tree in the very same batch: the click
  // handler ran, but the component holding the result was already gone. Passing `open`/
  // `onOpenChange` instead lets the PARENT (which never unmounts) hold the boolean, exactly like
  // ExpenseRowActions' own showReject/showCancel/showDelete already do for its other modals — the
  // uncontrolled/trigger-click path below is untouched and still exactly how the page's own
  // "+ New Expense" button works.
  open?: boolean; onOpenChange?: (open: boolean) => void;
}) {
  const router = useRouter();
  const editing = !!expenseId;
  const isControlled = controlledOpen !== undefined;
  const [internalOpen, setInternalOpen] = useState(false);
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = (v: boolean) => { if (isControlled) onOpenChange?.(v); else setInternalOpen(v); };
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState<ExpenseFormState>(() => emptyForm(tz));
  const [version, setVersion] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const set = (k: keyof ExpenseFormState, v: string) => setF((p) => ({ ...p, [k]: v }));
  const loading = editing && open && !loaded && !loadError;

  // Resets to a blank slate every time the modal opens (both trigger-click and controlled-prop
  // paths) — runs before the load effect below within the same commit (declaration order), so an
  // edit's fresh load() never has a stale previous edit's values to flash before overwriting them.
  useEffect(() => {
    if (open) reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open || !expenseId) return;
    let cancelled = false;
    async function load() {
      setLoadError(null);
      try {
        const d = await getCompanyExpenseDetailAction(expenseId!);
        if (cancelled || !d) return;
        setF({
          date: d.date, categoryId: d.categoryId, description: d.description,
          vendorName: d.vendorName, branchId: d.branchId ?? "", scope: d.branchId ? "branch" : "company",
          currency: d.currency, amount: String(d.amount),
          paymentMethod: d.paymentMethod, receiptImage: d.receiptImage ?? "", notes: d.notes,
        });
        setVersion(d.version);
        setLoaded(true);
      } catch (err) {
        if (isNextRedirectError(err)) throw err;
        if (isStaleActionError(err)) return reloadForStaleAction();
        if (!cancelled) setLoadError("Could not load this expense.");
      }
    }
    load();
    return () => { cancelled = true; };
  }, [open, expenseId]);

  function reset() { setF({ ...emptyForm(tz), categoryId: categories[0]?.id ?? "" }); setVersion(null); setLoaded(false); setLoadError(null); }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) { toast("Invalid file", "Please choose an image file", "err"); return; }
    const dataUrl = await resizeToDataUrl(file);
    set("receiptImage", dataUrl);
  }

  async function save() {
    setError(null);
    const amount = parseNum(f.amount);
    if (!f.categoryId || !f.description.trim() || !amount) { setError("Category, description, and a non-zero amount are required."); return; }
    if (f.scope === "branch" && !f.branchId) { setError("Select which branch this expense belongs to, or switch to Head Office / Company Expense."); return; }
    if (editing && version === null) { setError("Still loading this expense — please wait a moment and try again."); return; }
    setSaving(true);
    try {
      const input = {
        date: f.date, categoryId: f.categoryId, description: f.description.trim(), vendorName: f.vendorName,
        branchId: f.branchId, currency: f.currency, amount, paymentMethod: f.paymentMethod, receiptImage: f.receiptImage, notes: f.notes,
      };
      const res = editing ? await updateCompanyExpense({ ...input, id: expenseId!, version: version! }) : await createCompanyExpense(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Expense updated" : "Expense created as draft", "Submit it for approval when ready");
        router.refresh();
      } else setError(res.error ?? "Could not save this expense.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {trigger ? (
        <span onClick={() => setOpen(true)}>{trigger}</span>
      ) : !isControlled ? (
        <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />New Expense</button>
      ) : null}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 600 }}>
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{editing ? "Edit Expense" : "New Expense"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              {loadError ? (
                <div style={{ color: "var(--crit)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>{loadError}</div>
              ) : loading ? (
                <div style={{ color: "var(--muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>Loading…</div>
              ) : (
                <>
                  <div className="field-row">
                    <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Date</label>
                      <input type="date" className="field num" value={f.date} onChange={(e) => set("date", e.target.value)} /></div>
                    <div className="fg"><label className="field-label">Category</label>
                      <select className="field" value={f.categoryId} onChange={(e) => set("categoryId", e.target.value)}>
                        <option value="">Select category…</option>
                        {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                    </div>
                  </div>

                  {/* Expense Scope — purely a UI grouping over the same branchId field the backend
                      already has (CompanyExpense.branchId is nullable — Head Office is simply
                      branchId: null, exactly as it's always been). Choosing "Branch Expense"
                      reveals the branch picker; choosing "Head Office" clears branchId back to "". */}
                  <label className="field-label" style={{ marginTop: 10 }}>Expense Scope</label>
                  <div style={{ display: "flex", gap: 16, marginBottom: f.branchId || f.scope === "branch" ? 8 : 0 }}>
                    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
                      <input type="radio" name="expense-scope" checked={f.scope !== "branch"} onChange={() => { set("scope", "company"); set("branchId", ""); }} />
                      Head Office / Company Expense
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
                      <input type="radio" name="expense-scope" checked={f.scope === "branch"} onChange={() => set("scope", "branch")} />
                      Branch Expense
                    </label>
                  </div>
                  {f.scope === "branch" ? (
                    <select className="field" value={f.branchId} onChange={(e) => set("branchId", e.target.value)}>
                      <option value="">Select branch…</option>
                      {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                  ) : (
                    <div className="field" style={{ color: "var(--muted)", display: "flex", alignItems: "center" }}>Head Office</div>
                  )}

                  <label className="field-label">Description</label>
                  <input className="field" value={f.description} onChange={(e) => set("description", e.target.value)} placeholder="e.g. January office rent" />

                  <div className="field-row" style={{ marginTop: 10 }}>
                    <div className="fg"><label className="field-label">Vendor (optional)</label>
                      <input className="field" value={f.vendorName} onChange={(e) => set("vendorName", e.target.value)} placeholder="e.g. Landlord name" /></div>
                    <div className="fg" style={{ maxWidth: 140 }}><label className="field-label">Currency</label>
                      <select className="field" value={f.currency} onChange={(e) => set("currency", e.target.value)}><option value="CDF">CDF</option><option value="USD">USD</option></select></div>
                    <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Amount</label>
                      <input className="field num" value={f.amount} onChange={(e) => set("amount", e.target.value)} placeholder="0" /></div>
                  </div>

                  <div className="field-row" style={{ marginTop: 10 }}>
                    <div className="fg"><label className="field-label">Payment Method</label>
                      <select className="field" value={f.paymentMethod} onChange={(e) => set("paymentMethod", e.target.value)}>
                        {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
                      </select>
                    </div>
                  </div>

                  <label className="field-label" style={{ marginTop: 10 }}>Receipt / Invoice (optional)</label>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    {f.receiptImage && <img src={f.receiptImage} alt="Receipt" style={{ width: 46, height: 46, objectFit: "cover", borderRadius: 8, border: "1px solid var(--border)" }} />}
                    <label className="btn" style={{ cursor: "pointer" }}>
                      <Icon name="camera" className="ico" size={15} />{f.receiptImage ? "Change image" : "Upload image"}
                      <input type="file" accept="image/*" hidden onChange={onFile} />
                    </label>
                  </div>

                  <label className="field-label" style={{ marginTop: 14 }}>Notes</label>
                  <textarea className="field" rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} />
                  {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
                </>
              )}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving || loading} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Create draft"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
