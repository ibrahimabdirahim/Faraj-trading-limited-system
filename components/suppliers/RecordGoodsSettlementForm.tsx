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
// The financial value is the whole point of this line, entered directly — never quantity ×
// unit price. Quantity is optional and purely informational/record-keeping: it's never checked
// against stock and never deducts inventory on approval (see app/actions.ts's settlementLineData).
type SettlementLine = { productId: string; quantity: string; value: string };
type Settlement = {
  id: string; supplierId: string; branchId: string; date: string; currency: string; notes: string;
  lines: { productId: string; quantity: number | null; value: number }[];
};

const today = () => new Date().toISOString().slice(0, 10);
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
// Reformats the raw typed digits with thousands separators on every keystroke (e.g. "5000000"
// -> "5,000,000") so the full amount is always visible, never truncated behind the currency
// prefix — parseNum above already strips commas back out again at save time.
const formatTyped = (raw: string): string => {
  const digits = raw.replace(/[^0-9]/g, "");
  return digits ? Number(digits).toLocaleString("en-US") : "";
};
const EMPTY_LINE: SettlementLine = { productId: "", quantity: "", value: "" };

// A searchable, existing-products-only picker for one line's Product field — mirrors
// ReportWizard's inline product search (same prod-picker-* classes/behavior), but deliberately
// has NO "add new product" escape hatch: this form can never create a product, only reference
// one that already exists in the catalogue, and shows a clear message when a typed name matches
// nothing instead.
function ProductPicker({ products, value, onChange }: { products: Product[]; value: string; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selectedName = products.find((p) => p.id === value)?.name ?? "";
  const filtered = products.filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div style={{ position: "relative" }}>
      <input
        className="field"
        placeholder="Search product…"
        value={open ? query : selectedName}
        onFocus={() => { setOpen(true); setQuery(""); }}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") { setOpen(false); (e.target as HTMLInputElement).blur(); } }}
        onBlur={() => setOpen(false)}
      />
      {open && (
        <div className="prod-picker-menu" style={{ position: "absolute", zIndex: 5, width: "100%" }}>
          {filtered.length === 0 && (
            <div className="prod-picker-empty">{query.trim() ? "Product not found. Please add this product first." : "No products in the catalogue yet"}</div>
          )}
          {filtered.map((p) => (
            <div key={p.id} className="prod-picker-item" onMouseDown={(e) => { e.preventDefault(); onChange(p.id); setOpen(false); }}>{p.name}</div>
          ))}
        </div>
      )}
    </div>
  );
}

// A supplier takes physical goods instead of a cash payment — the agreed value of those goods
// reduces their outstanding balance directly (see app/actions.ts's approveSupplierGoodsSettlement).
// The form's whole point is to make that financial effect obvious before saving: pick a
// supplier, see their live outstanding balance immediately (from the same canonical balance
// function every other Supplier screen uses — never a second formula), enter each product's
// agreed value directly, and see the resulting balance after settlement update live.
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
    settlement?.lines.length ? settlement.lines.map((l) => ({ productId: l.productId, quantity: l.quantity !== null ? String(l.quantity) : "", value: formatTyped(String(l.value)) })) : [{ ...EMPTY_LINE }]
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
    const validLines = lines.filter((l) => l.productId && parseNum(l.value) > 0);
    if (!supplierId || !branchId) { setError("Supplier and branch are required."); return; }
    if (validLines.length === 0) { setError("Add at least one product with a settlement value."); return; }
    setSaving(true);
    try {
      const input = {
        supplierId, branchId, date, currency, notes,
        lines: validLines.map((l) => ({ productId: l.productId, quantity: l.quantity.trim() ? parseNum(l.quantity) : undefined, value: parseNum(l.value) })),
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
          <div className="modal" style={{ maxWidth: 640 }}>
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
                  <div className="gs-line-row gs-line-head">
                    <div>PRODUCT</div><div>QTY (optional)</div><div>VALUE ({currency})</div><div />
                  </div>
                  {lines.map((l, i) => (
                    <div key={i} className="gs-line-row">
                      <ProductPicker products={products} value={l.productId} onChange={(id) => setLines(lines.map((x, j) => j === i ? { ...x, productId: id } : x))} />
                      <input className="field num" placeholder="Qty" title="Optional — record-keeping only, never used to calculate value or affect inventory" value={l.quantity} onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, quantity: e.target.value } : x))} />
                      <div className="cur-input">
                        <span className="pre">{currency === "USD" ? "$" : "FC"}</span>
                        <input className="num" inputMode="numeric" style={{ textAlign: "right" }} value={l.value} onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, value: formatTyped(e.target.value) } : x))} placeholder="0" />
                      </div>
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
