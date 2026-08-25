"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createSupplierGoodsSettlement, updateSupplierGoodsSettlement, getSupplierBalanceForSettlement } from "@/app/actions";
import { fmt } from "@/lib/format";
import { calculateLineTotal } from "@/lib/calc";
import SupplierSelect from "./SupplierSelect";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Supplier = { id: string; name: string };
type Branch = { id: string; name: string };
// Each line's financial value is Quantity × Unit Value — computed live here for display, but the
// server (app/actions.ts's settlementLineData) independently recalculates and stores the
// authoritative lineTotal; this component's total is never trusted as-is. Quantity and value are
// both required (same convention as Supplier Purchases' unitCost / Branch Dispatch's unitPrice).
// productName is always the source of truth, typed or picked — never required to match the
// Products table. productId is an optional link to a registered product, set only via
// ProductQuickEntry (search/select/quick-create); it never causes an inventory record to be
// created beyond that link.
type SettlementLine = { productId: string | null; productName: string; quantity: string; value: string };
type Settlement = {
  id: string; supplierId: string; branchId: string; date: string; currency: string; notes: string;
  lines: { productId: string | null; productName: string; quantity: number; value: number }[];
};

const today = () => new Date().toISOString().slice(0, 10);
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
// Preserves a leading "-" (unlike parseNum above, which strips signs — right for currency
// amounts, wrong for quantity, which must fail validation rather than silently become positive).
const parseQty = (s: string) => { const n = Number(s.replace(/[^0-9.-]/g, "")); return Number.isFinite(n) ? n : 0; };
// Reformats the raw typed digits with thousands separators on every keystroke (e.g. "5000000"
// -> "5,000,000") so the full amount is always visible, never truncated behind the currency
// prefix — parseNum above already strips commas back out again at save time.
const formatTyped = (raw: string): string => {
  const digits = raw.replace(/[^0-9]/g, "");
  return digits ? Number(digits).toLocaleString("en-US") : "";
};
const EMPTY_LINE: SettlementLine = { productId: null, productName: "", quantity: "", value: "" };

// A supplier takes physical goods instead of a cash payment — the agreed value of those goods
// (Quantity × Unit Value per product) reduces their outstanding balance directly (see
// app/actions.ts's approveSupplierGoodsSettlement). The form's whole point is to make that
// financial effect obvious before saving: pick a supplier, see their live outstanding balance
// immediately (from the same canonical balance function every other Supplier screen uses —
// never a second formula), enter each product's quantity and unit value, and see the resulting
// line/grand totals and balance after settlement update live.
export default function RecordGoodsSettlementForm({ suppliers, branches, settlement, products = [], canCreateProduct = false }: {
  suppliers: Supplier[]; branches: Branch[]; settlement?: Settlement; products?: ProductOption[]; canCreateProduct?: boolean;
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
    settlement?.lines.length ? settlement.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: String(l.quantity), value: formatTyped(String(l.value)) })) : [{ ...EMPTY_LINE }]
  );
  // Own copy of the product catalogue, seeded from the `products` prop, so a product quick-
  // created in one line row is immediately selectable in every other row without a page refetch.
  const [productList, setProductList] = useState<ProductOption[]>(products);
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

  const validLines = lines.filter((l) => l.productName.trim() && parseQty(l.quantity) > 0 && parseNum(l.value) > 0);
  // Total Goods Taken = SUM(quantity × unit value) — live preview only; the server independently
  // recomputes and stores the authoritative total, never trusting this value.
  const totalValue = validLines.reduce((a, l) => a + calculateLineTotal(parseQty(l.quantity), parseNum(l.value)), 0);
  const currentBalanceInCurrency = balance ? (currency === "USD" ? balance.balanceUsd : balance.balanceCdf) : null;
  const balanceAfter = currentBalanceInCurrency !== null ? currentBalanceInCurrency - totalValue : null;
  const exceedsBalance = currentBalanceInCurrency !== null && totalValue > currentBalanceInCurrency;

  function reset() {
    setSupplierId(suppliers[0]?.id ?? ""); setBranchId(branches[0]?.id ?? ""); setDate(today()); setCurrency("CDF"); setNotes(""); setLines([{ ...EMPTY_LINE }]);
    setError(null);
  }

  // A row counts as "started" the moment any field has content — a fully blank trailing row
  // (the ever-present "type here to add another") is never an error. No product lookup here at
  // all — productName is free text, never checked against the Products table.
  function validateLines(): string | null {
    for (const l of lines) {
      const hasName = l.productName.trim().length > 0;
      const hasQtyText = l.quantity.trim().length > 0;
      const hasValueText = l.value.trim().length > 0;
      if (!hasName && !hasQtyText && !hasValueText) continue;
      if (!hasName) return "Enter a product or description for every row.";
      if (!hasQtyText || parseQty(l.quantity) <= 0) return "Quantity must be greater than zero for every product.";
      if (!hasValueText || parseNum(l.value) <= 0) return "Unit value must be greater than zero for every product.";
    }
    return null;
  }

  async function save() {
    setError(null);
    if (!supplierId || !branchId) { setError("Supplier and branch are required."); return; }
    const lineError = validateLines();
    if (lineError) { setError(lineError); return; }
    if (validLines.length === 0) { setError("Add at least one product with a settlement value."); return; }
    setSaving(true);
    try {
      const input = {
        supplierId, branchId, date, currency, notes,
        lines: validLines.map((l) => ({ productId: l.productId || undefined, productName: l.productName.trim(), quantity: parseQty(l.quantity), value: parseNum(l.value) })),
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
              <div style={{ marginTop: 4 }}>
                <div className="gs-line-row gs-line-head">
                  <div>PRODUCT / DESCRIPTION</div><div>QTY</div><div>UNIT VALUE ({currency})</div><div>TOTAL</div><div />
                </div>
                <div className="gs-line-rows-scroll">
                  {lines.map((l, i) => {
                    const rowTotal = calculateLineTotal(parseQty(l.quantity), parseNum(l.value));
                    return (
                    <div key={i} className="gs-line-row">
                      <ProductQuickEntry
                        products={productList}
                        value={{ productId: l.productId, productName: l.productName }}
                        onChange={(v) => { setLines(lines.map((x, j) => j === i ? { ...x, productId: v.productId, productName: v.productName } : x)); setError(null); }}
                        onProductCreated={(p) => setProductList((prev) => [...prev, p])}
                        canCreateProduct={canCreateProduct}
                        placeholder="e.g. Bunga, Cement, Diesel…"
                      />
                      <input className="field num" placeholder="Qty" value={l.quantity} onChange={(e) => { setLines(lines.map((x, j) => j === i ? { ...x, quantity: e.target.value } : x)); setError(null); }} />
                      <div className="cur-input">
                        <span className="pre">{currency === "USD" ? "$" : "FC"}</span>
                        <input className="num" inputMode="numeric" style={{ textAlign: "right" }} value={l.value} onChange={(e) => { setLines(lines.map((x, j) => j === i ? { ...x, value: formatTyped(e.target.value) } : x)); setError(null); }} placeholder="0" />
                      </div>
                      <div className="num gs-line-total" title="Quantity × Unit Value — calculated, not editable">{rowTotal > 0 ? fmt(rowTotal) : "—"}</div>
                      <button className="rm-line" onClick={() => { setLines(lines.filter((_, j) => j !== i)); setError(null); }}><Icon name="x" size={15} /></button>
                    </div>
                    );
                  })}
                </div>
                <button className="add-line" onClick={() => setLines([...lines, { ...EMPTY_LINE }])}><Icon name="plus" size={15} stroke={2.2} />Add Product</button>
              </div>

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
