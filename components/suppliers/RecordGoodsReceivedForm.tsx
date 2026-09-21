"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createGoodsReceipt, updateGoodsReceipt } from "@/app/actions";
import { resizeToDataUrl } from "@/lib/image";
import { todayInZone } from "@/lib/format";
import SupplierSelect from "./SupplierSelect";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";
import TransactionProductLines, { type TransactionLine, EMPTY_TRANSACTION_LINE, parseLineNum } from "./TransactionProductLines";
import { isNextRedirectError } from "@/lib/nextRedirect";

type Supplier = { id: string; name: string };
type Declarer = { id: string; name: string };
type Branch = { id: string; name: string };
// Candidates for "Link to Purchase" (2026-09-12) — a purchase's own real Price/Declaration data,
// carried along so the table can show it read-only once linked, never re-derived or re-entered.
// A GoodsReceipt has no cost/fee concept of its own (StockReceipt itself has none — see
// getWarehouseStockMaps' own comment in lib/distribution.ts): outside of a linked Purchase, the
// product table only ever has Product/Qty, exactly as before this ticket.
export type PurchaseLinkOption = {
  id: string; supplierId: string; invoiceNumber: string; date: string; goodsReceiptId: string | null;
  // The linked purchase's OWN currency and stored rate — read-only, so its Price/Value here are
  // labelled in the currency they were really recorded in (optional: older callers omit them).
  currency?: string; exchangeRate?: number | null;
  lines: { productId: string | null; productName: string; quantity: number; unitCost: number; declarationFee: number }[];
};
type EditingReceipt = {
  id: string; supplierId: string; branchId: string; date: string; note: string; attachment: string | null; declarerId: string | null;
  linkedPurchaseId: string | null;
  lines: { productId: string; productName: string; quantity: number }[];
};

export default function RecordGoodsReceivedForm({
  suppliers, declarers = [], branches, products, purchases = [], receipt, trigger, canCreateProduct = false, tz,
}: {
  suppliers: Supplier[]; declarers?: Declarer[]; branches: Branch[]; products: ProductOption[]; purchases?: PurchaseLinkOption[]; receipt?: EditingReceipt; trigger?: React.ReactNode;
  canCreateProduct?: boolean; tz: string;
}) {
  const router = useRouter();
  const editing = !!receipt;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState(receipt?.supplierId ?? "");
  const [declarerId, setDeclarerId] = useState(receipt?.declarerId ?? "");
  const [branchId, setBranchId] = useState(receipt?.branchId ?? branches[0]?.id ?? "");
  const [date, setDate] = useState(receipt?.date ?? todayInZone(tz));
  const [reference, setReference] = useState(receipt?.note ?? "");
  const [attachment, setAttachment] = useState(receipt?.attachment ?? "");
  const [linkPurchaseId, setLinkPurchaseId] = useState(receipt?.linkedPurchaseId ?? "");
  const [lines, setLines] = useState<TransactionLine[]>(
    receipt?.lines.length
      ? receipt.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: String(l.quantity), unitCost: "", declarationFee: "" }))
      : [{ ...EMPTY_TRANSACTION_LINE }]
  );
  // Own copy of the product catalogue, seeded from the `products` prop, so a product quick-
  // created in one line row is immediately selectable in every other row without a page refetch.
  const [productList, setProductList] = useState<ProductOption[]>(products);

  // A purchase already linked to a DIFFERENT receipt is excluded — mirrors
  // applyGoodsReceiptPurchaseLink's own server-side check exactly, so the dropdown never offers
  // something the save would reject anyway.
  const matchingPurchases = useMemo(
    () => purchases.filter((p) => p.supplierId === supplierId && (!p.goodsReceiptId || p.goodsReceiptId === receipt?.id)),
    [purchases, supplierId, receipt?.id]
  );
  const linkedPurchase = useMemo(() => matchingPurchases.find((p) => p.id === linkPurchaseId) ?? null, [matchingPurchases, linkPurchaseId]);
  const hasDeclarer = !!declarerId;

  function reset() {
    setSupplierId(""); setDeclarerId(""); setBranchId(branches[0]?.id ?? ""); setDate(todayInZone(tz)); setReference(""); setAttachment("");
    setLinkPurchaseId(""); setLines([{ ...EMPTY_TRANSACTION_LINE }]);
  }

  // §5: selecting a purchase auto-loads its Supplier/Declarer/Products — the user is never forced
  // to re-enter information the linked Purchase already has. Quantity still defaults to the
  // Purchase's own invoiced quantity but stays fully editable — the physical count received can
  // genuinely differ from what was invoiced.
  function onLinkPurchase(id: string) {
    setLinkPurchaseId(id);
    const p = matchingPurchases.find((x) => x.id === id);
    if (!p) return;
    if (p.lines.length > 0) {
      setLines(p.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: String(l.quantity), unitCost: String(l.unitCost), declarationFee: String(l.declarationFee) })));
    }
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) { toast("Invalid file", "Please choose an image file", "err"); return; }
    const dataUrl = await resizeToDataUrl(file);
    setAttachment(dataUrl);
  }

  async function save() {
    setError(null);
    const startedLines = lines.filter((l) => l.productName.trim() || l.quantity.trim());
    const unresolved = startedLines.some((l) => !l.productId);
    if (unresolved) { setError("Select or create a matching product for every row — free text alone isn't enough here, since this updates real inventory."); return; }
    const validLines = lines.filter((l) => l.productId && parseLineNum(l.quantity) > 0);
    if (!supplierId || !branchId || validLines.length === 0) { setError("Supplier, branch and at least one product/quantity are required."); return; }
    setSaving(true);
    try {
      const input = {
        supplierId, branchId, date, note: reference, attachment: attachment || undefined,
        declarerId: declarerId || undefined,
        linkPurchaseId: linkPurchaseId || undefined,
        lines: validLines.map((l) => ({ productId: l.productId as string, quantity: parseLineNum(l.quantity) })),
      };
      const res = editing ? await updateGoodsReceipt({ ...input, id: receipt.id }) : await createGoodsReceipt(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Goods receipt updated" : "Goods received recorded", "Inventory updated");
        router.refresh();
      } else setError(res.error ?? "Could not record goods received.");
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
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Record goods received</button>
      )}
      {open && (
        <div className="overlay overlay-lg" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          {/* .modal-lg — same wide, scroll-body/fixed-footer layout as Record Purchase (2026-09-12
              UI-consistency ticket, §1/§15): the two forms must look like the same component. */}
          <div className="modal modal-lg">
            <div className="modal-head"><Icon name="inventory" size={20} stroke={2} /><h3>{editing ? "Edit Goods Received" : "Record Goods Received"}</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              {/* Supplier / Declarer / Received Date — identical column layout to Record Purchase's
                  own header row. Declarer here stays purely informational/traceability (see
                  GoodsReceipt.declarerId's own schema comment) — never fed into Declarer Stock or
                  Declarer accounting, unlike a Purchase's own declarerId. */}
              <div className="field-row">
                <div className="fg"><label className="field-label">Supplier</label>
                  <SupplierSelect suppliers={suppliers} value={supplierId} onChange={(id) => { setSupplierId(id); setLinkPurchaseId(""); }} />
                </div>
                <div className="fg">
                  <label className="field-label">Declarer</label>
                  <select className="field" value={declarerId} onChange={(e) => setDeclarerId(e.target.value)}>
                    <option value="">No Declarer</option>
                    {declarers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Received date</label>
                  <input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>
              </div>

              <div className="field-row">
                <div className="fg"><label className="field-label">Branch</label>
                  <select className="field" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                    {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
                <div className="fg"><label className="field-label">Reference / Invoice (optional)</label>
                  <input className="field" value={reference} onChange={(e) => setReference(e.target.value)} /></div>
                {matchingPurchases.length > 0 && (
                  <div className="fg"><label className="field-label">Link to Purchase (optional)</label>
                    <select className="field" value={linkPurchaseId} onChange={(e) => onLinkPurchase(e.target.value)}>
                      <option value="">Not linked</option>
                      {matchingPurchases.map((p) => <option key={p.id} value={p.id}>{p.invoiceNumber || p.date} · {p.date}</option>)}
                    </select>
                  </div>
                )}
              </div>

              <TransactionProductLines
                lines={lines}
                onChange={setLines}
                products={productList}
                onProductCreated={(p) => setProductList((prev) => [...prev, p])}
                canCreateProduct={canCreateProduct}
                requireProductSelection
                currency={(linkedPurchase?.currency ?? "CDF") as "CDF" | "USD"}
                exchangeRate={linkedPurchase?.exchangeRate ?? null}
                priceMode={linkedPurchase ? "readonly" : "hidden"}
                declarationMode={linkedPurchase && hasDeclarer ? "readonly" : "hidden"}
                addLabel="Add Product"
                quantityLabel="Qty Received"
              />
              <div style={{ fontSize: 11.5, color: "var(--muted)", margin: "8px 0 0" }}>
                {linkedPurchase
                  ? "Price/Declaration/Cost/Value shown here come from the linked Purchase — edit them from Record Purchase instead. Quantity can still be adjusted to match what was physically received."
                  : "Link this receipt to a Purchase above to see Price/Declaration/Cost/Value — Goods Received on its own has no cost data of its own."}
              </div>

              <label className="field-label" style={{ marginTop: 14 }}>Delivery note / invoice image (optional)</label>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                {attachment && <img src={attachment} alt="Attachment" style={{ width: 46, height: 46, objectFit: "cover", borderRadius: 8, border: "1px solid var(--border)" }} />}
                <label className="btn" style={{ cursor: "pointer" }}>
                  <Icon name="camera" className="ico" size={15} />{attachment ? "Change image" : "Upload image"}
                  <input type="file" accept="image/*" hidden onChange={onFile} />
                </label>
              </div>
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Record goods received"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
