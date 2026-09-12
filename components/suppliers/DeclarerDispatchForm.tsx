"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createDeclarerDispatch, updateDeclarerDispatch, getDeclarerStockOptionsAction } from "@/app/actions";
import { fmt, fmtDateInput, money } from "@/lib/format";
import { isNextRedirectError } from "@/lib/nextRedirect";

type Declarer = { id: string; name: string };
type StockOption = { productId: string; productName: string; unit: string; available: number; landedCost: number; currency: string };
type Line = { productId: string; quantity: string };
type EditingDispatch = {
  id: string; declarerId: string; date: string; reference: string; notes: string;
  lines: { productId: string; productName: string; quantity: number; unitCost: number; currency: string }[];
};

const today = () => fmtDateInput(new Date());
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const EMPTY_LINE: Line = { productId: "", quantity: "" };

// Declarer Stock -> Central Stock, the ONE path that moves physical goods out of Declarer Stock
// (§6-7 of the 2026-09-11 spec) — deliberately no destination picker at all (always THE canonical
// Central Branch, resolved server-side). Every line's product comes from THIS declarer's own
// current Declarer Stock (see getDeclarerStockOptionsAction) — never a free product search, since
// a declarer can only ever dispatch what it's actually holding.
export default function DeclarerDispatchForm({ declarers, dispatch, trigger }: { declarers: Declarer[]; dispatch?: EditingDispatch; trigger?: React.ReactNode }) {
  const router = useRouter();
  const editing = !!dispatch;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [declarerId, setDeclarerId] = useState(dispatch?.declarerId ?? declarers[0]?.id ?? "");
  const [date, setDate] = useState(dispatch?.date ?? today());
  const [reference, setReference] = useState(dispatch?.reference ?? "");
  const [notes, setNotes] = useState(dispatch?.notes ?? "");
  const [lines, setLines] = useState<Line[]>(
    dispatch?.lines.length ? dispatch.lines.map((l) => ({ productId: l.productId, quantity: String(l.quantity) })) : [{ ...EMPTY_LINE }]
  );
  const [options, setOptions] = useState<{ declarerId: string; rows: StockOption[] } | null>(null);

  useEffect(() => {
    if (!open || !declarerId) return;
    let cancelled = false;
    getDeclarerStockOptionsAction(declarerId)
      .then((rows) => {
        if (cancelled) return;
        // Editing: the lines already on this dispatch were subtracted OUT of the live "available"
        // figure above (they're still pending/unapproved-locally, or already approved and thus
        // already reflected) — add each back so the form shows what's truly selectable, matching
        // the "reverse then reapply" semantics updateDeclarerDispatch itself performs server-side.
        const merged = editing
          ? rows.map((r) => {
              const existingLine = dispatch!.lines.find((l) => l.productId === r.productId);
              return existingLine ? { ...r, available: r.available + existingLine.quantity } : r;
            })
          : rows;
        // Any product this dispatch already references but that no longer has current stock
        // metadata (e.g. this declarer has no OTHER stock of it left) still needs to appear.
        for (const l of (dispatch?.lines ?? [])) {
          if (!merged.some((r) => r.productId === l.productId)) merged.push({ productId: l.productId, productName: l.productName, unit: "Unit", available: l.quantity, landedCost: l.unitCost, currency: l.currency });
        }
        setOptions({ declarerId, rows: merged });
      })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, declarerId]);

  const rows = options?.declarerId === declarerId ? options.rows : null;

  function updateLine(i: number, patch: Partial<Line>) {
    setLines((p) => p.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  }

  function reset() {
    setDeclarerId(declarers[0]?.id ?? ""); setDate(today()); setReference(""); setNotes(""); setLines([{ ...EMPTY_LINE }]);
  }

  async function save() {
    setError(null);
    const validLines = lines.filter((l) => l.productId && parseNum(l.quantity) > 0);
    if (!declarerId || validLines.length === 0) { setError("Declarer and at least one product/quantity are required."); return; }
    setSaving(true);
    try {
      const input = {
        declarerId, date, reference, notes,
        lines: validLines.map((l) => {
          const opt = rows?.find((r) => r.productId === l.productId);
          return { productId: l.productId, quantity: parseNum(l.quantity), unitCost: opt?.landedCost ?? 0, currency: opt?.currency ?? "USD" };
        }),
      };
      const res = editing ? await updateDeclarerDispatch({ ...input, id: dispatch.id }) : await createDeclarerDispatch(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Declarer dispatch updated" : "Declarer dispatch recorded", "Central Stock will update once approved");
        router.refresh();
      } else setError(res.error ?? "Could not record dispatch.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      setError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {trigger ? (
        <span onClick={() => setOpen(true)}>{trigger}</span>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="transfer" className="ico" size={16} />Declarer Dispatch</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 620 }}>
            <div className="modal-head"><Icon name="transfer" size={20} stroke={2} /><h3>{editing ? "Edit Declarer Dispatch" : "Declarer Dispatch"}</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Declarer</label>
                  <select className="field" value={declarerId} onChange={(e) => { setDeclarerId(e.target.value); setLines([{ ...EMPTY_LINE }]); }}>
                    {declarers.length === 0 && <option value="">No declarers yet</option>}
                    {declarers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Date</label>
                  <input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>
              </div>

              <div className="notice" style={{ background: "var(--surface-2)", borderColor: "var(--border)" }}>
                <Icon name="info" className="ico" size={16} />
                <div>Destination is always Central Stock — pure inventory movement, no supplier/declarer debt or payment is created here.</div>
              </div>

              <label className="field-label" style={{ marginTop: 10 }}>Products &amp; quantity</label>
              <div style={{ marginTop: 4 }}>
                {lines.map((l, i) => {
                  const opt = rows?.find((r) => r.productId === l.productId);
                  return (
                    <div key={i} className="card" style={{ padding: 10, marginBottom: 8, background: "var(--surface-2)" }}>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 110px 30px", gap: 8, alignItems: "center" }}>
                        <select className="field" value={l.productId} onChange={(e) => updateLine(i, { productId: e.target.value })} disabled={!rows}>
                          <option value="">{rows ? "Select product…" : "Loading declarer stock…"}</option>
                          {(rows ?? []).filter((r) => r.available > 0 || r.productId === l.productId).map((r) => (
                            <option key={r.productId} value={r.productId}>{r.productName} — {fmt(r.available)} {r.unit} available</option>
                          ))}
                        </select>
                        <input className="field num" placeholder="Qty" value={l.quantity} onChange={(e) => updateLine(i, { quantity: e.target.value })} />
                        <button type="button" className="rm-line" onClick={() => setLines((p) => p.filter((_, j) => j !== i))}><Icon name="x" size={15} /></button>
                      </div>
                      {opt && (
                        <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>
                          Available Declarer Stock: {fmt(opt.available)} {opt.unit} · Landed cost: {money(opt.landedCost, opt.currency as "CDF" | "USD")}/unit
                        </div>
                      )}
                    </div>
                  );
                })}
                <button type="button" className="add-line" onClick={() => setLines((p) => [...p, { ...EMPTY_LINE }])}><Icon name="plus" size={15} stroke={2.2} />Add another product</button>
              </div>

              <div className="field-row" style={{ marginTop: 14 }}>
                <div className="fg"><label className="field-label">Reference (optional)</label><input className="field" value={reference} onChange={(e) => setReference(e.target.value)} /></div>
              </div>
              <label className="field-label" style={{ marginTop: 4 }}>Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Dispatch"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
