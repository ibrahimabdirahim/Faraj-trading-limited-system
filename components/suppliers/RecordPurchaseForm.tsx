"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createSupplierPurchase, updateSupplierPurchase, getCurrentExchangeRateForForm, getCentralStockAvailabilityAction } from "@/app/actions";
import { resizeToDataUrl } from "@/lib/image";
import { fmt, todayInZone, money } from "@/lib/format";
import { calculateLineTotal } from "@/lib/calc";
import { convertOneWay } from "@/lib/currencySettlementMath";
import { reexpressPurchaseDraft } from "@/lib/purchaseDraftCurrency";
import { defaultLastPurchasePriceIn } from "@/lib/productDefaultPrice";
import SupplierSelect from "./SupplierSelect";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";
import TransportSection, { EMPTY_TRANSPORT_DRAFT, transportDraftFrom, type ExistingTransport, type TransportDraft } from "./TransportSection";
import { lineTransportPerUnit } from "@/lib/lineTransport";
import TransactionProductLines, { type TransactionLine, EMPTY_TRANSACTION_LINE, transactionInventoryValue } from "./TransactionProductLines";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import DateFieldError from "@/components/shared/DateFieldError";

type Supplier = { id: string; name: string };
type Declarer = { id: string; name: string };
type GoodsReceiptOption = { id: string; supplierId: string; date: string; branchName: string; declarerId?: string | null };
// productName is always the source of truth, typed or picked — never required to match the
// Products table, UNLESS a declarer is selected (see below): Declarer Stock only ever tracks
// registered products, so a real productId becomes required on every real line at that point.
// declarationFee is per-unit, only shown/used once a declarer is selected — see
// SupplierPurchaseLine.declarationFee's own schema comment for the full Supplier-vs-Declarer split.
type PurchaseLine = TransactionLine;
type Purchase = {
  id: string; version: number; supplierId: string; date: string; invoiceNumber: string; totalAmount: number; currency: string; notes: string;
  dueDate: string | null; attachment: string | null; goodsReceiptId: string | null; exchangeRate: number | null; declarerId: string | null;
  lines: { productId: string | null; productName: string; quantity: number; unitCost: number; declarationFee: number; transportCost?: number }[];
  transports?: ExistingTransport[];
};

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const EMPTY_LINE: PurchaseLine = EMPTY_TRANSACTION_LINE;

export default function RecordPurchaseForm({ suppliers, declarers = [], goodsReceipts, purchase, products = [], canCreateProduct = false, canRecordTransport = false, tz }: {
  suppliers: Supplier[]; declarers?: Declarer[]; goodsReceipts: GoodsReceiptOption[]; purchase?: Purchase; products?: ProductOption[]; canCreateProduct?: boolean; canRecordTransport?: boolean; tz: string;
}) {
  const router = useRouter();
  const editing = !!purchase;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState(purchase?.supplierId ?? suppliers[0]?.id ?? "");
  const [declarerId, setDeclarerId] = useState(purchase?.declarerId ?? "");
  const [date, setDate] = useState(purchase?.date ?? todayInZone(tz));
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
  // Transport identity only (transporter + currency). The COST is each line's own transportCost;
  // their sum is saved as one separate Transport obligation, never part of `amount`.
  const [transportDraft, setTransportDraft] = useState<TransportDraft>(transportDraftFrom(purchase?.transports, purchase?.currency ?? "CDF"));
  const [lines, setLines] = useState<PurchaseLine[]>(
    purchase?.lines.length
      // Saved LINE amounts reload as per-unit figures (amount ÷ quantity, lineTransportPerUnit) —
      // re-saving an untouched line stores the same amount; a changed quantity recomputes it.
      ? purchase.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: String(l.quantity), unitCost: String(l.unitCost), declarationFee: l.declarationFee ? String(l.declarationFee) : "", transportPerUnit: l.transportCost ? String(lineTransportPerUnit(l.transportCost, l.quantity)) : "" }))
      : [{ ...EMPTY_LINE }]
  );
  // Own copy of the product catalogue, seeded from the `products` prop, so a product quick-
  // created in one line row is immediately selectable in every other row without a page refetch.
  const [productList, setProductList] = useState<ProductOption[]>(products);
  // CENTRAL STOCK ON HAND (2026-10-29): the canonical per-product Central Stock quantity (the Goods Dispatch form's figure), fetched when the
  // form opens, shown under each chosen product as information only — a purchase adds stock, so it never gates anything here.
  const [central, setCentral] = useState<Record<string, number> | null | "error">(null);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getCentralStockAvailabilityAction().then((m) => { if (!cancelled) setCentral(m); }).catch((err) => { if (isNextRedirectError(err)) throw err; if (!cancelled) setCentral("error"); });
    return () => { cancelled = true; };
  }, [open]);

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
  const hasDeclarer = !!declarerId;

  // 2026-09-20 "Goods Dispatch and Supplier Purchases must show prices in selected currency" —
  // switching currency now reconverts every already-typed amount (Amount, each line's Unit Cost)
  // using the SAME exchange-rate utility (convertOneWay) the rest of this form already relies on,
  // so the real value is preserved and just re-expressed in the new currency — never a new FX
  // formula, and this only ever touches the live in-progress draft, never a saved purchase (which
  // keeps its own stored currency/exchangeRate/totalAmount forever, exactly as before).
  // Silently does nothing if no exchange rate is entered yet — there's nothing safe to convert by.
  function handleCurrencyChange(newCurrency: string) {
    if (newCurrency === currency) return;
    // Amount, every line's Unit Cost AND every line's per-unit Declaration Fee move together (lib/purchaseDraftCurrency.ts) — the Declarer Total is Σ qty × fee in THIS currency, so a fee left at
    // its old number would only have its label changed. With no rate nothing is converted (nothing safe to convert by).
    const next = reexpressPurchaseDraft({ amount, lines }, currency as "CDF" | "USD", newCurrency as "CDF" | "USD", rateNum || null);
    if (next.converted) { setAmount(next.amount); setLines(next.lines); }
    setCurrency(newCurrency);
  }

  // LAST PURCHASE PRICE AUTOFILL (owner decision, 2026-10-17): when a row's PRODUCT changes, its unit
  // price defaults to that product's most recent eligible purchase price (lastPurchasePrice on the
  // options — getPurchaseProductOptions: latest non-voided line with a real unit cost), expressed in
  // this form's currency at this form's own rate (defaultLastPurchasePriceIn); no eligible history, or
  // the other currency with no rate → the field is emptied, never left holding the previous product's
  // number. Only a product change triggers this — typing a price, a quantity, a fee, adding or removing
  // a row (the length guard) never overwrites what the user typed. The options are loaded with the
  // page, so there is no request that could land late and fill the wrong product's price.
  function autofillChangedProducts(next: PurchaseLine[]): PurchaseLine[] {
    if (next.length !== lines.length) return next;
    return next.map((l, i) => {
      if (!l.productId || lines[i]?.productId === l.productId) return l;
      const product = productList.find((p) => p.id === l.productId);
      const price = defaultLastPurchasePriceIn(product, currency as "CDF" | "USD", rateNum);
      return { ...l, unitCost: price != null ? String(price) : "" };
    });
  }

  function updateLines(incoming: PurchaseLine[]) {
    const next = autofillChangedProducts(incoming);
    setLines(next);
    setError(null);
    const total = next.reduce((a, l) => a + calculateLineTotal(parseNum(l.quantity), parseNum(l.unitCost)), 0);
    if (total > 0) setAmount(String(total));
  }

  // A row counts as "started" the moment any field has content — a fully blank trailing row is
  // never an error. Once a declarer is selected, every started row also needs a real productId
  // — Declarer Stock has no free-text concept (see ProductQuickEntry's requireSelection below).
  function validateLines(): string | null {
    for (const l of lines) {
      const hasName = l.productName.trim().length > 0;
      const hasQtyText = l.quantity.trim().length > 0;
      if (!hasName && !hasQtyText) continue;
      if (!hasName) return "Enter a product or description for every line item.";
      if (!hasQtyText || parseNum(l.quantity) <= 0) return "Quantity must be greater than 0 for every line item.";
      if (hasDeclarer && !l.productId) return "Select a registered product for every line — Declarer Stock can't track free-text items.";
    }
    if (hasDeclarer && !lines.some((l) => l.productName.trim() && parseNum(l.quantity) > 0)) return "Add at least one product line for a declarer-routed purchase.";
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
    setSupplierId(suppliers[0]?.id ?? ""); setDeclarerId(""); setDate(todayInZone(tz)); setInvoiceNumber(""); setAmount(""); setCurrency("CDF"); setExchangeRate(""); setNotes("");
    setDueDate(""); setAttachment(""); setGoodsReceiptId(""); setLines([{ ...EMPTY_LINE }]); setTransportDraft(EMPTY_TRANSPORT_DRAFT);
  }

  async function save() {
    setError(null);
    if (!supplierId) { setError("Supplier is required."); return; }
    if (hasDeclarer && goodsReceiptId) { setError("A purchase can be linked to a goods receipt or routed through a declarer, not both."); return; }

    const lineError = validateLines();
    if (lineError) { setError(lineError); return; }

    const totalAmount = parseNum(amount);
    if (!totalAmount) { setError("Supplier and amount are required."); return; }

    setSaving(true);
    try {
      const input = {
        supplierId, date, invoiceNumber, totalAmount, currency, notes,
        exchangeRate: rateNum > 0 ? rateNum : undefined,
        dueDate: dueDate || undefined, attachment: attachment || undefined, goodsReceiptId: hasDeclarer ? undefined : (goodsReceiptId || undefined),
        declarerId: declarerId || undefined,
        // Always sent by a user who can record transport (even at 0, so clearing the lines clears
        // the obligation); never sent otherwise, which leaves saved allocations untouched.
        transport: canRecordTransport ? { transporterName: transportDraft.transporterName.trim(), currency: transportDraft.currency } : undefined,
        lines: lines.filter((l) => l.productName.trim() && parseNum(l.quantity) > 0).map((l) => ({ productId: l.productId || undefined, productName: l.productName.trim(), quantity: parseNum(l.quantity), unitCost: parseNum(l.unitCost), declarationFee: hasDeclarer ? parseNum(l.declarationFee) : undefined, transportPerUnit: canRecordTransport ? parseNum(l.transportPerUnit ?? "") : undefined })),
      };
      const res = editing ? await updateSupplierPurchase({ id: purchase.id, version: purchase.version, ...input }) : await createSupplierPurchase(input);
      if (!res.ok) { setError(res.error ?? "Could not save purchase."); return; }

      setOpen(false);
      if (!editing) reset();
      toast(editing ? "Purchase updated" : "Purchase recorded", invoiceNumber || undefined);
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
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          {/* Widened (2026-09-07) — this modal is a Purchase's only detail/edit view (there's no
              separate read-only one), and its line-items table benefits from the extra room;
              .modal-lg also caps it at 90vh with a fixed header/footer and a scrollable body, so
              the form fits the viewport instead of pushing the footer buttons off-screen. Still
              shrinks naturally on small viewports via .modal-lg's own responsive max-width.
              Layout only — no field, validation, or save logic changed. */}
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="finance" size={20} stroke={2} />
              <div className="ws-title"><h3>{editing ? "Edit Purchase" : "Record Purchase"}</h3></div>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            {/* 2026-10-06 "professional lined-table form design": .txf (app/globals.css) lays this body out as
                section cards with compact rectangular fields and a square-cell product grid — the same
                classes Declarer Dispatch uses. Presentation only: every field, calculation and the save
                logic below are untouched. */}
            <div className="modal-body txf">
              <section className="txf-section">
              <div className="txf-section-head"><h4>Purchase Information</h4></div>
              {/* Supplier / Declarer / Purchase Date side by side — matches Goods Received's own
                  header row exactly (§1/§14/§15 of the 2026-09-12 UI-consistency ticket). Supplier
                  and Declarer are two independent parties (§3/§8) — never combined into one field. */}
              <div className="field-row txf-grid">
                <div className="fg"><label className="field-label">Supplier</label>
                  <SupplierSelect suppliers={suppliers} value={supplierId} onChange={(id) => { setSupplierId(id); setGoodsReceiptId(""); }} placeholder="No suppliers yet" />
                </div>
                <div className="fg">
                  <label className="field-label">Declarer</label>
                  <select className="field" value={declarerId} onChange={(e) => { setDeclarerId(e.target.value); if (e.target.value) setGoodsReceiptId(""); }}>
                    <option value="">No Declarer</option>
                    {declarers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Purchase date</label>
                  <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
              </div>
              <div className="txf-help">
                {hasDeclarer
                  ? "This purchase's goods will land in Declarer Stock, not Central Stock, until dispatched."
                  : declarers.length === 0
                    ? "No declarers yet — add one from Suppliers → Declarers if this purchase needs customs/import clearance."
                    : "Declarer is optional — leave as “No Declarer” and this purchase's goods go straight to Central Stock, exactly as before."}
              </div>

              <div className="field-row txf-grid">
                <div className="fg"><label className="field-label">Invoice number</label><input className="field" value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} /></div>
                <div className="fg" style={{ maxWidth: 170 }}><label className="field-label">Due date (optional)</label>
                  <input type="date" className="field num" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></div>
                {!hasDeclarer && (
                  <div className="fg"><label className="field-label">Link to Goods Received (optional)</label>
                    <select
                      className="field" value={goodsReceiptId}
                      onChange={(e) => {
                        setGoodsReceiptId(e.target.value);
                        // §8: don't make the user manually re-enter a Declarer already recorded on
                        // the receipt being linked — a helpful default only, still fully editable.
                        const linked = matchingReceipts.find((g) => g.id === e.target.value);
                        if (linked?.declarerId && !declarerId) setDeclarerId(linked.declarerId);
                      }}
                    >
                      <option value="">Not linked</option>
                      {matchingReceipts.map((g) => <option key={g.id} value={g.id}>{g.date} · {g.branchName}</option>)}
                    </select>
                  </div>
                )}
              </div>

              </section>

              {canRecordTransport && <TransportSection existing={purchase?.transports} />}

              <section className="txf-section">
              <TransactionProductLines
                lines={lines}
                onChange={updateLines}
                products={productList}
                onProductCreated={(p) => setProductList((prev) => [...prev, p])}
                canCreateProduct={canCreateProduct}
                requireProductSelection={hasDeclarer}
                currency={currency as "CDF" | "USD"}
                priceMode="editable"
                declarationMode={hasDeclarer ? "editable" : "hidden"}
                addLabel="Add Product"
                // 2026-09-20 "Redesign the Transport form" — Purchase-only opt-in (Goods
                // Received/Sales never pass these, so their own tables render unchanged): each
                // line's own Value is also shown converted into the other currency via the SAME
                // canonical convertOneWay this form's own "Converted Value" preview below already
                // uses, never a second FX formula.
                showConvertedValue
                exchangeRate={rateNum || null}
                transportMode={canRecordTransport ? "editable" : "hidden"}
                transportCurrency={transportDraft.currency}
                availableStock={central}
              />
              <div className="txf-help" style={{ margin: "10px 0 0" }}>
                {hasDeclarer
                  ? "Price only feeds the Supplier's own account — the Declaration column goes to the Declarer's account instead, never the Supplier's."
                  : "Line items are optional — the Amount below can also be entered directly with no product breakdown."}
              </div>

              </section>

              <section className="txf-section">
              <div className="txf-section-head"><h4>Amount &amp; Currency</h4></div>
              <div className="field-row txf-amount">
                <div className="fg"><label className="field-label">Amount (Supplier)</label>
                  <div className="cur-input"><span className="pre">{currency === "USD" ? "$" : "FC"}</span><input className="num" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" /></div></div>
                <div className="fg" style={{ maxWidth: 130 }}><label className="field-label">Currency</label>
                  <select className="field" value={currency} onChange={(e) => handleCurrencyChange(e.target.value)}><option>CDF</option><option>USD</option></select></div>
              </div>
              {/* §6: three SEPARATE totals — never a single blended figure that reads as if it
                  all belongs to the Supplier. Supplier Total is the Supplier's own account, Declarer
                  Total the Declarer's, Transport Total the transporter's own obligation
                  (lib/lineTransport.ts) — and Inventory Value is what the stock cost to land:
                  goods + declaration + transport (transactionInventoryValue, THE one formula the
                  table's own footer also shows). 2026-09-26: transport was missing from this figure
                  (190,000 goods + 10,000 declaration + 10,000 transport must read 210,000, not
                  200,000). Shown once a Declarer is selected or transport can be recorded; with
                  neither, Inventory = Supplier Amount exactly (§5), so the block stays hidden. */}
              {(hasDeclarer || canRecordTransport) && lines.some((l) => l.productName.trim() && parseNum(l.quantity) > 0) && (() => {
                const iv = transactionInventoryValue(lines, hasDeclarer ? "editable" : "hidden", canRecordTransport ? "editable" : "hidden", transportDraft.currency, currency as "CDF" | "USD", rateNum || null);
                return (
                  <div className="review-block" style={{ marginTop: 8 }}>
                    <div className="review-line"><span className="rl">Supplier Total</span><span className="rv num">{money(iv.goods, currency as "CDF" | "USD")}</span></div>
                    {hasDeclarer && <div className="review-line"><span className="rl">Declarer Total</span><span className="rv num">{money(iv.declaration, currency as "CDF" | "USD")}</span></div>}
                    {canRecordTransport && <div className="review-line"><span className="rl">Transport Total</span><span className="rv num">{money(iv.transport, transportDraft.currency)}</span></div>}
                    <div className="review-line"><span className="rl" style={{ fontWeight: 700 }}>Inventory Value</span><span className="rv num" style={{ fontWeight: 700 }}>{iv.inventoryValue != null ? money(iv.inventoryValue, currency as "CDF" | "USD") : "—"}</span></div>
                    <div className="t-sub" style={{ padding: "4px 0 6px" }}>
                      Inventory Value = Supplier Total{hasDeclarer ? " + Declarer Total" : ""}{canRecordTransport ? " + Transport Total" : ""}. Each is owed to a different party — transport is its own Transport obligation and is never added to the Supplier amount.
                      {iv.inventoryValue == null && " Enter the exchange rate to express the transport in the purchase currency."}
                    </div>
                  </div>
                );
              })()}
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

              </section>

              <section className="txf-section">
              <div className="txf-section-head"><h4>Additional Information</h4></div>
              <div className="field-row txf-additional">
                <div className="fg">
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
                  <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Enter notes (optional)…" />
                </div>
              </div>
              </section>
              {error && <p role="alert" style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10, whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Record purchase"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
