"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createSupplierGoodsSettlement, updateSupplierGoodsSettlement, getSupplierBalanceForSettlement } from "@/app/actions";
import { fmt } from "@/lib/format";
import SupplierSelect from "./SupplierSelect";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Supplier = { id: string; name: string };
type Branch = { id: string; name: string };
type Product = { id: string; name: string; unit: string };
// `quantity` only feeds the exact inventory deduction on approval — it never multiplies against
// `value`. `value` is the agreed settlement amount for that product, entered directly.
type SettlementLine = { productId: string; quantity: string; value: string };
type Settlement = {
  id: string; supplierId: string; branchId: string; date: string; currency: string; notes: string;
  lines: { productId: string; quantity: number; value: number }[];
};

const today = () => new Date().toISOString().slice(0, 10);
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const EMPTY_LINE: SettlementLine = { productId: "", quantity: "", value: "" };

// A supplier takes physical goods instead of a cash payment — the agreed value of those goods
// reduces their outstanding balance directly (see app/actions.ts's approveSupplierGoodsSettlement).
// The form's whole point is to make that financial effect obvious before saving: pick a
// supplier, see their live outstanding balance immediately (from the same canonical balance
// function every other Supplier screen uses — never a second formula), enter each product's
// agreed value directly (no quantity × unit-price calculation anywhere), and see the resulting
// balance after settlement update live. Quantity is still captured per line, but only because
// approval needs an exact physical quantity to deduct from inventory — it's never used to
// derive or check the monetary value.
export default function RecordGoodsSettlementForm({ suppliers, branches, products, settlement }: {
  suppliers: Supplier[]; branches: Branch[]; products: Product[]; settlement?: Settlement;
}) {
  const router = useRouter();
  const editing = !!settlement;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState(settlement?.supplierId ?? suppliers[0]?.id ?? "");
  const [branchId, setBranchId] = useState(settlement?.branchId ?? branches[0]?.id ?? "");
  const [date, setDate] = useState(settlement?.date ?? today());
  const [currency, setCurrency] = useState(settlement?.currency ?? "CDF");
  const [notes, setNotes] = useState(settlement?.notes ?? "");
  const [lines, setLines] = useState<SettlementLine[]>(
    settlement?.lines.length ? settlement.lines.map((l) => ({ productId: l.productId, quantity: String(l.quantity), value: String(l.value) })) : [{ ...EMPTY_LINE }]
  );
  // Keyed by the supplierId it was fetched for, so a stale response can never be shown once the
  // user has already switched to a different supplier (the derived `balance`/`balanceLoading`
  // below discard it instead of a dedicated loading flag — same idiom as NewExpenseForm's
  // `loading` derivation, to avoid setting state synchronously inside the effect body).
  const [balanceData, setBalanceData] = useState<{ supplierId: string; balanceCdf: number; balanceUsd: number } | null>(null);

  useEffect(() => {
    if (!open || !supplierId) return;
    let cancelled = false;
    getSupplierBalanceForSettlement(supplierId)
      .then((b) => { if (!cancelled) setBalanceData({ supplierId, ...b }); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [open, supplierId]);

  const balance = balanceData?.supplierId === supplierId ? balanceData : null;
  const balanceLoading = open && !!supplierId && !balance;

  const totalValue = lines.reduce((a, l) => a + parseNum(l.value), 0);
  const currentBalanceInCurrency = balance ? (currency === "USD" ? balance.balanceUsd : balance.balanceCdf) : null;
  const balanceAfter = currentBalanceInCurrency !== null ? currentBalanceInCurrency - totalValue : null;
  const exceedsBalance = currentBalanceInCurrency !== null && totalValue > currentBalanceInCurrency;

  function reset() {
    setSupplierId(suppliers[0]?.id ?? ""); setBranchId(branches[0]?.id ?? ""); setDate(today()); setCurrency("CDF"); setNotes(""); setLines([{ ...EMPTY_LINE }]);
  }

  async function save() {
    setError(null);
    const validLines = lines.filter((l) => l.productId && parseNum(l.quantity) > 0 && parseNum(l.value) > 0);
    if (!supplierId || !branchId) { setError("Supplier and branch are required."); return; }
    if (validLines.length === 0) { setError("Add at least one line item with a product, quantity, and value."); return; }
    setSaving(true);
    try {
      const input = {
        supplierId, branchId, date, currency, notes,
        lines: validLines.map((l) => ({ productId: l.productId, quantity: parseNum(l.quantity), value: parseNum(l.value) })),
      };
      const res = editing ? await updateSupplierGoodsSettlement({ id: settlement.id, ...input }) : await createSupplierGoodsSettlement(input);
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
      {editing ? (
        <button className="icon-btn" title="Edit settlement" aria-label="Edit settlement" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      ) : (
        <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Goods Settlement</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 580 }}>
            <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>{editing ? "Edit Goods Settlement" : "Goods Settlement"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <label className="field-label">Supplier</label>
              <SupplierSelect suppliers={suppliers} value={supplierId} onChange={setSupplierId} placeholder="No suppliers yet" />

              <div style={{ marginTop: 10, marginBottom: 4 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".04em", marginBottom: 6 }}>CURRENT OUTSTANDING BALANCE</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
                    <div style={{ fontSize: 10.5, color: "var(--muted)" }}>CDF</div>
                    <div className="num" style={{ fontSize: 15, fontWeight: 700 }}>
                      {balanceLoading ? "…" : balance ? fmt(balance.balanceCdf) : "—"}
                    </div>
                  </div>
                  <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
                    <div style={{ fontSize: 10.5, color: "var(--muted)" }}>USD</div>
                    <div className="num" style={{ fontSize: 15, fontWeight: 700 }}>
                      {balanceLoading ? "…" : balance ? `$${fmt(balance.balanceUsd, 2)}` : "—"}
                    </div>
                  </div>
                </div>
              </div>

              <div className="field-row" style={{ marginTop: 14 }}>
                <div className="fg"><label className="field-label">Branch / Store</label>
                  <select className="field" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                    {branches.length === 0 && <option value="">No branches available</option>}
                    {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
                <div className="fg" style={{ maxWidth: 150 }}><label className="field-label">Date</label>
                  <input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>
                <div className="fg" style={{ maxWidth: 110 }}><label className="field-label">Currency</label>
                  <select className="field" value={currency} onChange={(e) => setCurrency(e.target.value)}><option>CDF</option><option>USD</option></select></div>
              </div>

              <label className="field-label" style={{ marginTop: 10 }}>Goods Taken</label>
              {products.length === 0 ? (
                <div className="notice" style={{ marginBottom: 12 }}><Icon name="info" className="ico" size={18} /><div>No products in the catalogue yet — add one before recording a goods settlement.</div></div>
              ) : (
                <div style={{ marginTop: 4 }}>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 70px 130px 30px", gap: 8, marginBottom: 4, fontSize: 10.5, color: "var(--muted)", fontWeight: 700, letterSpacing: ".03em" }}>
                    <div>PRODUCT</div><div>QTY</div><div>VALUE ({currency})</div><div />
                  </div>
                  {lines.map((l, i) => (
                    <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 70px 130px 30px", gap: 8, marginBottom: 8, alignItems: "center" }}>
                      <select className="field" value={l.productId} onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, productId: e.target.value } : x))}>
                        <option value="">Select product…</option>
                        {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                      <input className="field num" placeholder="Qty" title="Quantity taken — for inventory only, not used to calculate value" value={l.quantity} onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, quantity: e.target.value } : x))} />
                      <div className="cur-input"><span className="pre">{currency === "USD" ? "$" : "FC"}</span><input className="num" inputMode="numeric" value={l.value} onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, value: e.target.value } : x))} placeholder="0" /></div>
                      <button className="rm-line" onClick={() => setLines(lines.filter((_, j) => j !== i))}><Icon name="x" size={15} /></button>
                    </div>
                  ))}
                  <button className="add-line" onClick={() => setLines([...lines, { ...EMPTY_LINE }])}><Icon name="plus" size={15} stroke={2.2} />Add Product</button>
                </div>
              )}

              <div className="review-block" style={{ marginTop: 14 }}>
                <div className="review-line"><span className="rl">Total Goods Taken</span><span className="rv num">{fmt(totalValue)} {currency}</span></div>
                <div className="review-line"><span className="rl">Balance After Settlement</span><span className="rv num" style={{ fontWeight: 700 }}>{balanceAfter !== null ? `${fmt(balanceAfter)} ${currency}` : "—"}</span></div>
              </div>
              {exceedsBalance && (
                <div className="notice" style={{ borderColor: "var(--crit)", marginTop: 8 }}>
                  <Icon name="alert" className="ico" size={18} style={{ color: "var(--crit)" }} />
                  <div>Goods settlement exceeds the supplier&apos;s outstanding balance.</div>
                </div>
              )}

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
