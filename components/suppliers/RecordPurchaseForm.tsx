"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createDeclaration, createSupplierPurchase, updateSupplierPurchase, getCurrentExchangeRateForForm } from "@/app/actions";
import { resizeToDataUrl } from "@/lib/image";
import { fmt, fmtDateInput } from "@/lib/format";
import { calculateLineTotal } from "@/lib/calc";
import { convertOneWay } from "@/lib/currencySettlementMath";
import SupplierSelect from "./SupplierSelect";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Supplier = { id: string; name: string };
type GoodsReceiptOption = { id: string; supplierId: string; date: string; branchName: string };
// productName is always the source of truth, typed or picked — never required to match the
// Products table. productId is an optional link to a registered product, set only via
// ProductQuickEntry (search/select/quick-create); selecting or creating one never creates a
// Product record beyond that link (same standard as every other product-entry field in the app).
// A Declaration Purchase line is a shortcut into the existing, fully-independent Declaration
// feature (customs/duties/freight — "a SEPARATE financial obligation... never derived from, or
// propagated to, any GoodsReceipt/SupplierPurchase amount", see Declaration's own schema
// comment) — not a real PurchaseLine. It never touches this purchase's own totalAmount/lines,
// never creates a StockReceipt (purely financial, zero inventory effect), and always creates a
// brand-new Declaration via the exact same createDeclaration used by the Declarations page and
// by Goods Received's own inline "+ Create New Declaration" flow. No `quantity` field — the
// Declaration model has no quantity concept anywhere in its schema.
// exchangeRate is purely informational (2026-09-03) — never affects totalAmount, never blended,
// see the Declaration's own equivalent schema comment. Passed straight through to createDeclaration.
type DeclarationLineData = { number: string; productName: string; value: string; currency: "CDF" | "USD"; notes: string; exchangeRate: string };
// A line is EITHER a normal product line OR a Declaration Purchase, never both — `declaration`
// set means the productId/productName/quantity/unitCost fields below are ignored entirely.
type PurchaseLine = { productId: string | null; productName: string; quantity: string; unitCost: string; declaration: DeclarationLineData | null };
type Purchase = {
  id: string; version: number; supplierId: string; date: string; invoiceNumber: string; totalAmount: number; currency: string; notes: string;
  dueDate: string | null; attachment: string | null; goodsReceiptId: string | null; exchangeRate: number | null;
  lines: { productId: string | null; productName: string; quantity: number; unitCost: number }[];
};

const today = () => fmtDateInput(new Date());
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const EMPTY_LINE: PurchaseLine = { productId: null, productName: "", quantity: "", unitCost: "", declaration: null };
const EMPTY_DECLARATION: DeclarationLineData = { number: "", productName: "", value: "", currency: "CDF", notes: "", exchangeRate: "" };

export default function RecordPurchaseForm({ suppliers, goodsReceipts, purchase, products = [], canCreateProduct = false }: {
  suppliers: Supplier[]; goodsReceipts: GoodsReceiptOption[]; purchase?: Purchase; products?: ProductOption[]; canCreateProduct?: boolean;
}) {
  const router = useRouter();
  const editing = !!purchase;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState(purchase?.supplierId ?? suppliers[0]?.id ?? "");
  const [date, setDate] = useState(purchase?.date ?? today());
  const [invoiceNumber, setInvoiceNumber] = useState(purchase?.invoiceNumber ?? "");
  const [amount, setAmount] = useState(purchase ? String(purchase.totalAmount) : "");
  const [currency, setCurrency] = useState(purchase?.currency ?? "CDF");
  // Never affects the entered totalAmount/currency themselves (2026-09-03) — but as of
  // 2026-09-09, this rate DOES drive Supplier Outstanding's cross-currency effect: the purchase
  // now also reduces the OTHER currency via this exact stored rate (see settlePurchases in
  // lib/metrics.ts), never today's current rate, and never fabricated when left blank.
  const [exchangeRate, setExchangeRate] = useState(purchase?.exchangeRate ? String(purchase.exchangeRate) : "");
  const [notes, setNotes] = useState(purchase?.notes ?? "");
  const [dueDate, setDueDate] = useState(purchase?.dueDate ?? "");
  const [attachment, setAttachment] = useState(purchase?.attachment ?? "");
  const [goodsReceiptId, setGoodsReceiptId] = useState(purchase?.goodsReceiptId ?? "");
  const [lines, setLines] = useState<PurchaseLine[]>(
    purchase?.lines.length
      ? purchase.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: String(l.quantity), unitCost: String(l.unitCost), declaration: null }))
      : [{ ...EMPTY_LINE }]
  );
  // Own copy of the product catalogue, seeded from the `products` prop, so a product quick-
  // created in one line row is immediately selectable in every other row without a page refetch.
  const [productList, setProductList] = useState<ProductOption[]>(products);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getCurrentExchangeRateForForm()
      .then((r) => { if (!cancelled && !exchangeRate && r.currentRate) setExchangeRate(String(r.currentRate)); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const matchingReceipts = useMemo(() => goodsReceipts.filter((g) => g.supplierId === supplierId), [goodsReceipts, supplierId]);
  const rateNum = parseNum(exchangeRate);
  const amountNum = parseNum(amount);
  const convertedAmount = amountNum > 0 ? convertOneWay(amountNum, currency as "CDF" | "USD", rateNum || null) : null;

  function updateLines(next: PurchaseLine[]) {
    setLines(next);
    setError(null);
    // Declaration Purchase lines never contribute here — their own value belongs to a separate
    // Declaration, never to this purchase's own amount (see the type's own comment above).
    const total = next.filter((l) => !l.declaration).reduce((a, l) => a + calculateLineTotal(parseNum(l.quantity), parseNum(l.unitCost)), 0);
    if (total > 0) setAmount(String(total));
  }

  // A row counts as "started" the moment any field has content — a fully blank trailing row is
  // never an error. No product lookup here at all — productName is free text. Only ever called
  // with normal (non-declaration) lines — those validate separately, in save() below.
  function validateLines(normalLines: PurchaseLine[]): string | null {
    for (const l of normalLines) {
      const hasName = l.productName.trim().length > 0;
      const hasQtyText = l.quantity.trim().length > 0;
      if (!hasName && !hasQtyText) continue;
      if (!hasName) return "Enter a product or description for every line item.";
      if (!hasQtyText || parseNum(l.quantity) <= 0) return "Quantity must be greater than 0 for every line item.";
    }
    return null;
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) { toast("Invalid file", "Please choose an image file", "err"); return; }
    const dataUrl = await resizeToDataUrl(file);
    setAttachment(dataUrl);
  }

  function reset() {
    setSupplierId(suppliers[0]?.id ?? ""); setDate(today()); setInvoiceNumber(""); setAmount(""); setCurrency("CDF"); setExchangeRate(""); setNotes("");
    setDueDate(""); setAttachment(""); setGoodsReceiptId(""); setLines([{ ...EMPTY_LINE }]);
  }

  async function save() {
    setError(null);
    if (!supplierId) { setError("Supplier is required."); return; }

    const normalLines = lines.filter((l) => !l.declaration);
    // "Started" the same way a normal row is — any field touched counts, a fully blank trailing
    // declaration row is never an error.
    const declLines = lines
      .map((l) => l.declaration)
      .filter((d): d is DeclarationLineData => !!d && (d.number.trim() !== "" || d.productName.trim() !== "" || d.value.trim() !== "" || d.notes.trim() !== ""));
    for (const d of declLines) {
      if (!d.number.trim()) { setError("Enter a declaration number for every Declaration Purchase line."); return; }
      if (!Number.isFinite(parseNum(d.value)) || parseNum(d.value) <= 0) { setError("Declaration Purchase value must be greater than zero."); return; }
    }

    const lineError = validateLines(normalLines);
    if (lineError) { setError(lineError); return; }

    const totalAmount = parseNum(amount);
    // Editing an existing purchase always saves it (its own amount is already real); creating
    // one only saves a SupplierPurchase when there's actually a real amount to record — a form
    // used only to log Declaration Purchase(s) never forces an unrelated invoice into existence.
    const savingPurchase = editing || totalAmount > 0;
    if (savingPurchase && !totalAmount) { setError("Supplier and amount are required."); return; }
    if (!savingPurchase && declLines.length === 0) { setError("Add a purchase amount, a line item, or a Declaration Purchase."); return; }

    setSaving(true);
    try {
      // Each Declaration Purchase always creates a brand-new Declaration (never edits/reuses an
      // existing one from here) — the exact same createDeclaration the Declarations page and
      // Goods Received's own inline "+ Create New Declaration" flow already use. Declarations are
      // their own independent ledger (see the type's own comment above), so these are created
      // regardless of whether the purchase itself ends up saved below.
      for (const d of declLines) {
        const dRate = parseNum(d.exchangeRate);
        const res = await createDeclaration({
          declarationNumber: d.number.trim(), supplierId, date, reference: d.productName.trim(),
          currency: d.currency, totalAmount: parseNum(d.value), notes: d.notes,
          exchangeRate: dRate > 0 ? dRate : undefined,
        });
        if (!res.ok) { setError(res.error ?? "Could not create the declaration."); return; }
      }

      if (savingPurchase) {
        const input = {
          supplierId, date, invoiceNumber, totalAmount, currency, notes,
          exchangeRate: rateNum > 0 ? rateNum : undefined,
          dueDate: dueDate || undefined, attachment: attachment || undefined, goodsReceiptId: goodsReceiptId || undefined,
          lines: normalLines.filter((l) => l.productName.trim() && parseNum(l.quantity) > 0).map((l) => ({ productId: l.productId || undefined, productName: l.productName.trim(), quantity: parseNum(l.quantity), unitCost: parseNum(l.unitCost) })),
        };
        const res = editing ? await updateSupplierPurchase({ id: purchase.id, version: purchase.version, ...input }) : await createSupplierPurchase(input);
        if (!res.ok) { setError(res.error ?? "Could not save purchase."); return; }
      }

      setOpen(false);
      if (!editing) reset();
      toast(
        editing ? "Purchase updated" : savingPurchase ? "Purchase recorded" : "Declaration recorded",
        savingPurchase ? invoiceNumber || undefined : declLines.map((d) => d.number).join(", ")
      );
      router.refresh();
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
        <button type="button" className="icon-btn" title="Edit purchase" aria-label="Edit purchase" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Record purchase</button>
      )}
      {open && (
        <div className="overlay overlay-lg" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          {/* Widened (2026-09-07) — this modal is a Purchase's only detail/edit view (there's no
              separate read-only one), and its line-items table benefits from the extra room;
              .modal-lg also caps it at 90vh with a fixed header/footer and a scrollable body, so
              the form fits the viewport instead of pushing the footer buttons off-screen. Still
              shrinks naturally on small viewports via .modal-lg's own responsive max-width.
              Layout only — no field, validation, or save logic changed. */}
          <div className="modal modal-lg">
            <div className="modal-head"><Icon name="finance" size={20} stroke={2} /><h3>{editing ? "Edit Purchase" : "Record Purchase"}</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Supplier</label>
                  <SupplierSelect suppliers={suppliers} value={supplierId} onChange={(id) => { setSupplierId(id); setGoodsReceiptId(""); }} placeholder="No suppliers yet" />
                </div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Purchase date</label>
                  <input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Invoice number</label><input className="field" value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} /></div>
                <div className="fg" style={{ maxWidth: 170 }}><label className="field-label">Due date (optional)</label>
                  <input type="date" className="field num" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></div>
              </div>

              {matchingReceipts.length > 0 && (
                <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Link to goods received (optional)</label>
                  <select className="field" value={goodsReceiptId} onChange={(e) => setGoodsReceiptId(e.target.value)}>
                    <option value="">Not linked</option>
                    {matchingReceipts.map((g) => <option key={g.id} value={g.id}>{g.date} · {g.branchName}</option>)}
                  </select>
                </div>
              )}

              <label className="field-label">Line items (optional)</label>
              <div style={{ marginTop: 4 }}>
                {lines.some((l) => !l.declaration) && (
                  <div className="pl-line-row pl-line-head">
                    <div>PRODUCT / DESCRIPTION</div><div>QTY</div><div>UNIT COST</div><div />
                  </div>
                )}
                <div className="pl-line-rows-scroll">
                  {lines.map((l, i) =>
                    l.declaration ? (
                      <div key={i} className="card" style={{ padding: 10, marginBottom: 8, background: "var(--surface-2)" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
                          <Icon name="file" size={14} stroke={2.2} style={{ color: "var(--info)" }} />
                          <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--info)" }}>Declaration Purchase</span>
                          <div className="spacer" />
                          <button
                            type="button" className="btn" style={{ padding: "3px 8px", fontSize: 11.5 }}
                            onClick={() => setLines(lines.map((x, j) => j === i ? { ...x, declaration: null, productId: null, productName: "", quantity: "", unitCost: "" } : x))}
                          >
                            Switch back to Product
                          </button>
                          <button type="button" className="rm-line" onClick={() => setLines(lines.filter((_, j) => j !== i))}><Icon name="x" size={15} /></button>
                        </div>
                        <div className="field-row">
                          <div className="fg"><label className="field-label">Declaration Number</label>
                            <input className="field" placeholder="e.g. DEC-2026-001" value={l.declaration.number}
                              onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, declaration: { ...x.declaration!, number: e.target.value } } : x))} /></div>
                          <div className="fg"><label className="field-label">Product Name</label>
                            <input className="field" placeholder="e.g. Cement 50kg" value={l.declaration.productName}
                              onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, declaration: { ...x.declaration!, productName: e.target.value } } : x))} /></div>
                        </div>
                        <div className="field-row">
                          <div className="fg"><label className="field-label">Purchase Value</label>
                            <div className="cur-input"><span className="pre">{l.declaration.currency === "USD" ? "$" : "FC"}</span>
                              <input className="num" inputMode="numeric" placeholder="0" value={l.declaration.value}
                                onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, declaration: { ...x.declaration!, value: e.target.value } } : x))} /></div></div>
                          <div className="fg" style={{ maxWidth: 130 }}><label className="field-label">Currency</label>
                            <select className="field" value={l.declaration.currency}
                              onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, declaration: { ...x.declaration!, currency: e.target.value as "CDF" | "USD" } } : x))}>
                              <option value="CDF">CDF</option><option value="USD">USD</option>
                            </select></div>
                        </div>
                        {parseNum(l.declaration.value) > 0 && (
                          <div className="field-row">
                            <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                              <div className="cur-input"><span className="pre">FC/$</span>
                                <input className="num" inputMode="numeric" placeholder="e.g. 3000" value={l.declaration.exchangeRate}
                                  onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, declaration: { ...x.declaration!, exchangeRate: e.target.value } } : x))} /></div></div>
                            <div className="fg"><label className="field-label">Converted Value ({l.declaration.currency === "USD" ? "CDF" : "USD"})</label>
                              <div className="cur-input" style={{ opacity: 0.75 }}>
                                <span className="pre">{l.declaration.currency === "USD" ? "FC" : "$"}</span>
                                <input
                                  className="num" readOnly disabled
                                  value={(() => {
                                    const c = convertOneWay(parseNum(l.declaration.value), l.declaration.currency, parseNum(l.declaration.exchangeRate) || null);
                                    return c ? fmt(c, l.declaration.currency === "USD" ? 0 : 2) : "0";
                                  })()}
                                />
                              </div>
                            </div>
                          </div>
                        )}
                        <label className="field-label">Notes</label>
                        <textarea className="field" rows={2} placeholder="Optional" value={l.declaration.notes}
                          onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, declaration: { ...x.declaration!, notes: e.target.value } } : x))} />
                      </div>
                    ) : (
                      <div key={i} className="pl-line-row">
                        <ProductQuickEntry
                          products={productList}
                          value={{ productId: l.productId, productName: l.productName }}
                          onChange={(v) => updateLines(lines.map((x, j) => j === i ? { ...x, productId: v.productId, productName: v.productName } : x))}
                          onProductCreated={(p) => setProductList((prev) => [...prev, p])}
                          canCreateProduct={canCreateProduct}
                          placeholder="e.g. Bunga, Cement, Diesel…"
                          onDeclarationPurchase={() => setLines(lines.map((x, j) => j === i ? { ...x, declaration: { ...EMPTY_DECLARATION } } : x))}
                        />
                        <input className="field num" placeholder="Qty" value={l.quantity} onChange={(e) => updateLines(lines.map((x, j) => j === i ? { ...x, quantity: e.target.value } : x))} />
                        <input className="field num" placeholder="Unit cost" value={l.unitCost} onChange={(e) => updateLines(lines.map((x, j) => j === i ? { ...x, unitCost: e.target.value } : x))} />
                        <button type="button" className="rm-line" onClick={() => updateLines(lines.filter((_, j) => j !== i))}><Icon name="x" size={15} /></button>
                      </div>
                    )
                  )}
                </div>
                <button type="button" className="add-line" onClick={() => setLines([...lines, { ...EMPTY_LINE }])}><Icon name="plus" size={15} stroke={2.2} />Add line item</button>
                {lines.some((l) => !l.declaration && l.productName.trim() && parseNum(l.quantity) > 0) && (
                  <div style={{ fontSize: 11.5, color: "var(--muted)", margin: "6px 0 0" }}>
                    Line items total: {fmt(lines.filter((l) => !l.declaration).reduce((a, l) => a + calculateLineTotal(parseNum(l.quantity), parseNum(l.unitCost)), 0))} — auto-filled into Amount below, still editable.
                  </div>
                )}
              </div>

              <div className="field-row" style={{ marginTop: 14 }}>
                <div className="fg"><div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>AMOUNT</div>
                  <div className="cur-input"><span className="pre">{currency === "USD" ? "$" : "FC"}</span><input className="num" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" /></div></div>
                <div className="fg" style={{ maxWidth: 130 }}><label className="field-label">Currency</label>
                  <select className="field" value={currency} onChange={(e) => setCurrency(e.target.value)}><option>CDF</option><option>USD</option></select></div>
              </div>
              {amountNum > 0 && (
                <div className="field-row" style={{ marginTop: 4 }}>
                  <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                    <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} placeholder="e.g. 3000" /></div></div>
                  <div className="fg"><label className="field-label">Converted Value ({currency === "USD" ? "CDF" : "USD"})</label>
                    <div className="cur-input" style={{ opacity: 0.75 }}>
                      <span className="pre">{currency === "USD" ? "FC" : "$"}</span>
                      <input className="num" value={convertedAmount ? fmt(convertedAmount, currency === "USD" ? 0 : 2) : "0"} readOnly disabled />
                    </div>
                  </div>
                </div>
              )}

              <div className="field-row" style={{ marginTop: 14, alignItems: "flex-start" }}>
                <div className="fg" style={{ maxWidth: 220 }}>
                  <label className="field-label">Invoice image (optional)</label>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    {attachment && <img src={attachment} alt="Invoice" style={{ width: 40, height: 40, objectFit: "cover", borderRadius: 8, border: "1px solid var(--border)" }} />}
                    <label className="btn" style={{ cursor: "pointer" }}>
                      <Icon name="camera" className="ico" size={15} />{attachment ? "Change image" : "Upload image"}
                      <input type="file" accept="image/*" hidden onChange={onFile} />
                    </label>
                  </div>
                </div>
                <div className="fg">
                  <label className="field-label">Notes</label>
                  <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
                </div>
              </div>
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Record purchase"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
