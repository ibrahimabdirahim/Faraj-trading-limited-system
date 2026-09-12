"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createBranchGoodsSettlement, updateBranchGoodsSettlement, getBranchStockOptionsAction } from "@/app/actions";
import { fmt, fmtDateInput, unitMoney } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Branch = { id: string; name: string };
type StockOption = { productId: string; productName: string; unit: string; available: number; unitCost: number; currency: string };
type Line = { productId: string; quantity: string };
type EditingSettlement = {
  id: string; version: number; branchId: string; date: string; currency: string; notes: string;
  lines: { productId: string | null; productName: string; quantity: number; unitCost: number }[];
};

const today = () => fmtDateInput(new Date());
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const EMPTY_LINE: Line = { productId: "", quantity: "" };

// Branch Stock -> Central Stock, the ONE path that returns physical goods out of Branch Stock
// (2026-09-13, mirrors DeclarerDispatchForm's exact stock-validated line UX) — deliberately no
// destination picker at all (always THE canonical Central Branch, resolved server-side). Every
// line's product comes from THIS branch's own current Branch Stock (see
// getBranchStockOptionsAction) — never a free product search, since a branch can only ever return
// what it's actually holding. Unlike Supplier Goods Settlement (a purely financial record with an
// optional, free-text line-item section), this is a real inventory movement with a required,
// stock-validated product picker.
export default function RecordBranchGoodsSettlementForm({ branches, settlement, trigger }: {
  branches: Branch[]; settlement?: EditingSettlement; trigger?: React.ReactNode;
}) {
  const router = useRouter();
  const editing = !!settlement;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [branchId, setBranchId] = useState(settlement?.branchId ?? branches[0]?.id ?? "");
  const [date, setDate] = useState(settlement?.date ?? today());
  const [notes, setNotes] = useState(settlement?.notes ?? "");
  const [lines, setLines] = useState<Line[]>(
    settlement?.lines.length ? settlement.lines.map((l) => ({ productId: l.productId ?? "", quantity: String(l.quantity) })) : [{ ...EMPTY_LINE }]
  );
  const [options, setOptions] = useState<{ branchId: string; rows: StockOption[] } | null>(null);

  useEffect(() => {
    if (!open || !branchId) return;
    let cancelled = false;
    // getBranchStockRowsForBranches already returns every product (even at 0) — unlike Declarer
    // Stock, there's no "missing from the list entirely" case to special-case for an edited
    // settlement's own referenced products (see getBranchStockOptions' own comment).
    getBranchStockOptionsAction(branchId)
      .then((rows) => {
        if (cancelled) return;
        setOptions({ branchId, rows });
      })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [open, branchId]);

  const rows = options?.branchId === branchId ? options.rows : null;

  function updateLine(i: number, patch: Partial<Line>) {
    setLines((p) => p.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  }

  // Client-side stock check (§4 of the 2026-09-13 spec) — purely a fast, immediate-feedback
  // mirror of the SAME rule the server enforces authoritatively (checkBranchGoodsSettlementStock
  // in lib/distribution.ts); `rows`/`opt.available` here is the identical figure that function
  // reads, just possibly a few seconds stale by the time Submit is actually clicked. This can
  // never be the real gate — see createBranchGoodsSettlement/updateBranchGoodsSettlement's own
  // server-side re-check for why a stale browser snapshot must never be trusted alone.
  const exceedingLine = (l: Line): StockOption | null => {
    if (!l.productId || !rows) return null;
    const qty = parseNum(l.quantity);
    if (qty <= 0) return null;
    const opt = rows.find((r) => r.productId === l.productId);
    return opt && qty > opt.available ? opt : null;
  };
  const hasExceedingLine = lines.some((l) => exceedingLine(l) !== null);

  function reset() {
    setBranchId(branches[0]?.id ?? ""); setDate(today()); setNotes(""); setLines([{ ...EMPTY_LINE }]);
  }

  async function save() {
    setError(null);
    const validLines = lines.filter((l) => l.productId && parseNum(l.quantity) > 0);
    if (!branchId || validLines.length === 0) { setError("Branch and at least one product/quantity are required."); return; }
    for (const l of validLines) {
      const over = exceedingLine(l);
      if (over) { setError(`Insufficient Branch Stock for ${over.productName}. Available: ${fmt(over.available)} ${over.unit}.`); return; }
    }
    setSaving(true);
    try {
      const input = {
        branchId, date, currency: "CDF", notes,
        lines: validLines.map((l) => {
          const opt = rows?.find((r) => r.productId === l.productId);
          return { productId: l.productId, productName: opt?.productName ?? "", quantity: parseNum(l.quantity) };
        }),
      };
      const res = editing ? await updateBranchGoodsSettlement({ ...input, id: settlement.id, version: settlement.version }) : await createBranchGoodsSettlement(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Settlement updated" : "Settlement created as draft", "Submit it for approval when ready");
        router.refresh();
      } else setError(res.error ?? "Could not save settlement.");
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
      ) : editing ? (
        <button className="icon-btn" title="Edit settlement" aria-label="Edit settlement" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="truck" className="ico" size={16} />Goods Settlement</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 640 }}>
            <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>{editing ? "Edit Goods Settlement" : "Goods Settlement"}</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Branch</label>
                  <select className="field" value={branchId} onChange={(e) => { setBranchId(e.target.value); setLines([{ ...EMPTY_LINE }]); }}>
                    {branches.length === 0 && <option value="">No branches available</option>}
                    {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
                <div className="fg" style={{ maxWidth: 150 }}><label className="field-label">Date</label>
                  <input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>
              </div>

              <div className="notice" style={{ background: "var(--surface-2)", borderColor: "var(--border)" }}>
                <Icon name="info" className="ico" size={16} />
                <div>Goods return from Branch Stock to Central Stock — pure inventory movement, no payment or accounting effect is created here.</div>
              </div>

              <label className="field-label" style={{ marginTop: 10 }}>Products &amp; quantity</label>
              <div style={{ marginTop: 4 }}>
                {lines.map((l, i) => {
                  const opt = rows?.find((r) => r.productId === l.productId);
                  const over = exceedingLine(l);
                  return (
                    <div key={i} className="card" style={{ padding: 10, marginBottom: 8, background: "var(--surface-2)", ...(over ? { borderColor: "var(--crit)" } : {}) }}>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 110px 30px", gap: 8, alignItems: "center" }}>
                        <select className="field" value={l.productId} onChange={(e) => updateLine(i, { productId: e.target.value })} disabled={!rows}>
                          <option value="">{rows ? "Select product…" : "Loading branch stock…"}</option>
                          {(rows ?? []).filter((r) => r.available > 0 || r.productId === l.productId).map((r) => (
                            <option key={r.productId} value={r.productId}>{r.productName} — {fmt(r.available)} {r.unit} available</option>
                          ))}
                        </select>
                        <input className="field num" placeholder="Qty" value={l.quantity} onChange={(e) => updateLine(i, { quantity: e.target.value })} style={over ? { borderColor: "var(--crit)", color: "var(--crit)" } : undefined} />
                        <button type="button" className="rm-line" onClick={() => setLines((p) => p.filter((_, j) => j !== i))}><Icon name="x" size={15} /></button>
                      </div>
                      {over ? (
                        <div style={{ fontSize: 11.5, color: "var(--crit)", marginTop: 6, fontWeight: 600 }}>
                          Insufficient Branch Stock. Available: {fmt(over.available)} {over.unit} — requested {fmt(parseNum(l.quantity))} {over.unit}.
                        </div>
                      ) : opt && (
                        <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>
                          Available Branch Stock: {fmt(opt.available)} {opt.unit} · Unit Cost: {unitMoney(opt.unitCost, opt.currency as "CDF" | "USD")}/unit
                        </div>
                      )}
                    </div>
                  );
                })}
                <button type="button" className="add-line" onClick={() => setLines((p) => [...p, { ...EMPTY_LINE }])}><Icon name="plus" size={15} stroke={2.2} />Add Product</button>
              </div>

              <label className="field-label" style={{ marginTop: 14 }}>Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving || hasExceedingLine} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Save as Draft"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
