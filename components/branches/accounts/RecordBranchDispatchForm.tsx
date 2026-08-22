"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createBranchGoodsDispatch, updateBranchGoodsDispatch, getBranchGoodsBalanceForForm } from "@/app/actions";
import { fmt } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Branch = { id: string; name: string };
// The financial value is entered directly — NEVER quantity × unit value. Quantity is optional
// and purely informational/record-keeping (see app/actions.ts's branchDispatchLineData): it must
// never affect Goods Dispatched Total, Branch Outstanding, reports, or exports. productName is
// free text, typed directly — never validated against the Products table, never creates a
// Product record (same standard as every other product-entry field in the app).
type DispatchLine = { productName: string; quantity: string; value: string };
type Dispatch = {
  id: string; branchId: string; date: string; currency: string; notes: string;
  lines: { productName: string; quantity: number | null; value: number }[];
};

const today = () => new Date().toISOString().slice(0, 10);
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
// Preserves a leading "-" (unlike parseNum above, which strips signs — right for currency
// amounts, wrong for quantity, which must fail validation rather than silently become positive).
const parseQty = (s: string) => { const n = Number(s.replace(/[^0-9.-]/g, "")); return Number.isFinite(n) ? n : 0; };
const formatTyped = (raw: string): string => {
  const digits = raw.replace(/[^0-9]/g, "");
  return digits ? Number(digits).toLocaleString("en-US") : "";
};
const EMPTY_LINE: DispatchLine = { productName: "", quantity: "", value: "" };

// Goods sent from the warehouse to a branch — a financial commitment the branch now owes for.
// The agreed VALUE is entered directly, same convention as Supplier Goods Settlement — there is
// NO Quantity × Unit Value calculation anywhere. Quantity is optional and purely descriptive
// (how many physical items were taken), never feeding the financial total. Deliberately never
// touches real inventory — see BranchGoodsDispatchLine's schema comment.
export default function RecordBranchDispatchForm({ branches, dispatch }: {
  branches: Branch[]; dispatch?: Dispatch;
}) {
  const router = useRouter();
  const editing = !!dispatch;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [branchId, setBranchId] = useState(dispatch?.branchId ?? branches[0]?.id ?? "");
  const [date, setDate] = useState(dispatch?.date ?? today());
  const [currency, setCurrency] = useState(dispatch?.currency ?? "CDF");
  const [notes, setNotes] = useState(dispatch?.notes ?? "");
  const [lines, setLines] = useState<DispatchLine[]>(
    dispatch?.lines.length ? dispatch.lines.map((l) => ({ productName: l.productName, quantity: l.quantity !== null ? String(l.quantity) : "", value: formatTyped(String(l.value)) })) : [{ ...EMPTY_LINE }]
  );
  const [balanceData, setBalanceData] = useState<{ branchId: string; balanceCdf: number; balanceUsd: number } | null>(null);

  useEffect(() => {
    if (!open || !branchId) return;
    let cancelled = false;
    getBranchGoodsBalanceForForm(branchId)
      .then((b) => { if (!cancelled) setBalanceData({ branchId, ...b }); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [open, branchId]);

  const balance = balanceData?.branchId === branchId ? balanceData : null;
  const balanceLoading = open && !!branchId && !balance;

  const validLines = lines.filter((l) => l.productName.trim() && parseNum(l.value) > 0);
  // Goods Dispatched Total = SUM(line.value) ONLY — quantity never participates in this math.
  const totalValue = validLines.reduce((a, l) => a + parseNum(l.value), 0);
  const currentBalanceInCurrency = balance ? (currency === "USD" ? balance.balanceUsd : balance.balanceCdf) : null;
  // Dispatch is a charge against the branch — see foldBranchGoodsBalance in lib/metrics.ts.
  const balanceAfter = currentBalanceInCurrency !== null ? currentBalanceInCurrency - totalValue : null;

  function reset() {
    setBranchId(branches[0]?.id ?? ""); setDate(today()); setCurrency("CDF"); setNotes(""); setLines([{ ...EMPTY_LINE }]);
    setError(null);
  }

  // A row counts as "started" the moment either field has content — a fully blank trailing row
  // (the ever-present "type here to add another") is never an error. No product lookup here at
  // all — productName is free text, never checked against the Products table.
  function validateLines(): string | null {
    for (const l of lines) {
      const hasName = l.productName.trim().length > 0;
      const hasValueText = l.value.trim().length > 0;
      if (!hasName && !hasValueText) continue;
      if (!hasName) return "Enter a product or description for every row.";
      if (!hasValueText || parseNum(l.value) <= 0) return "Value must be greater than zero for every product row.";
    }
    return null;
  }

  async function save() {
    setError(null);
    if (!branchId) { setError("Branch is required."); return; }
    const lineError = validateLines();
    if (lineError) { setError(lineError); return; }
    if (validLines.length === 0) { setError("Add at least one product with a value."); return; }
    setSaving(true);
    try {
      const input = {
        branchId, date, currency, notes,
        lines: validLines.map((l) => ({ productName: l.productName.trim(), quantity: l.quantity.trim() ? parseQty(l.quantity) : undefined, value: parseNum(l.value) })),
      };
      const res = editing ? await updateBranchGoodsDispatch({ id: dispatch.id, ...input }) : await createBranchGoodsDispatch(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Dispatch updated" : "Dispatch created as draft", "Submit it for approval when ready");
        router.refresh();
      } else setError(res.error ?? "Could not save dispatch.");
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
      {editing ? (
        <button className="icon-btn" title="Edit dispatch" aria-label="Edit dispatch" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      ) : (
        <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Goods Dispatch</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 640 }}>
            <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>{editing ? "Edit Goods Dispatch" : "Goods Dispatched"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <label className="field-label">Branch</label>
              <select className="field" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                {branches.length === 0 && <option value="">No branches available</option>}
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>

              <div style={{ marginTop: 10, marginBottom: 4 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".04em", marginBottom: 6 }}>CURRENT OUTSTANDING BALANCE</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
                    <div style={{ fontSize: 10.5, color: "var(--muted)" }}>CDF</div>
                    <div className="num" style={{ fontSize: 15, fontWeight: 700 }}>{balanceLoading ? "…" : balance ? fmt(balance.balanceCdf) : "—"}</div>
                  </div>
                  <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
                    <div style={{ fontSize: 10.5, color: "var(--muted)" }}>USD</div>
                    <div className="num" style={{ fontSize: 15, fontWeight: 700 }}>{balanceLoading ? "…" : balance ? `$${fmt(balance.balanceUsd, 2)}` : "—"}</div>
                  </div>
                </div>
              </div>

              <div className="field-row" style={{ marginTop: 14 }}>
                <div className="fg" style={{ maxWidth: 150 }}><label className="field-label">Date</label>
                  <input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>
                <div className="fg" style={{ maxWidth: 110 }}><label className="field-label">Currency</label>
                  <select className="field" value={currency} onChange={(e) => setCurrency(e.target.value)}><option>CDF</option><option>USD</option></select></div>
              </div>

              <label className="field-label" style={{ marginTop: 10 }}>Products</label>
              <div style={{ marginTop: 4 }}>
                <div className="bd-line-row bd-line-head">
                  <div>PRODUCT / DESCRIPTION</div><div>QTY (optional)</div><div>VALUE ({currency})</div><div />
                </div>
                <div className="bd-line-rows-scroll">
                  {lines.map((l, i) => (
                    <div key={i} className="bd-line-row">
                      <input
                        className="field" placeholder="e.g. Bunga, Cement, Diesel…" value={l.productName}
                        onChange={(e) => { setLines(lines.map((x, j) => j === i ? { ...x, productName: e.target.value } : x)); setError(null); }}
                      />
                      <input className="field num" placeholder="Qty" title="Optional — record-keeping only, never used to calculate value" value={l.quantity} onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, quantity: e.target.value } : x))} />
                      <div className="cur-input">
                        <span className="pre">{currency === "USD" ? "$" : "FC"}</span>
                        <input className="num" inputMode="numeric" style={{ textAlign: "right" }} value={l.value} onChange={(e) => { setLines(lines.map((x, j) => j === i ? { ...x, value: formatTyped(e.target.value) } : x)); setError(null); }} placeholder="0" />
                      </div>
                      <button className="rm-line" onClick={() => { setLines(lines.filter((_, j) => j !== i)); setError(null); }}><Icon name="x" size={15} /></button>
                    </div>
                  ))}
                </div>
                <button className="add-line" onClick={() => setLines([...lines, { ...EMPTY_LINE }])}><Icon name="plus" size={15} stroke={2.2} />Add Product</button>
              </div>

              <div className="review-block" style={{ marginTop: 14 }}>
                <div className="review-line"><span className="rl">Total Goods Dispatched</span><span className="rv num">{fmt(totalValue)} {currency}</span></div>
                <div className="review-line"><span className="rl">New Outstanding Balance</span><span className="rv num" style={{ fontWeight: 700 }}>{balanceAfter !== null ? `${fmt(balanceAfter)} ${currency}` : "—"}</span></div>
              </div>

              <label className="field-label" style={{ marginTop: 14 }}>Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Save as draft"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
