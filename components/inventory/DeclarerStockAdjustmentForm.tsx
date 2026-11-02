"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createDeclarerStockAdjustment, getDeclarerStockQuantityAction } from "@/app/actions";
import { fmtQty, todayInZone } from "@/lib/format";
import { DECLARER_ADJUSTMENT_REASONS, DECLARER_ADJUSTMENT_NOTES_MAX, declarerAdjustmentError, signedAdjustmentQuantity } from "@/lib/declarerStockAdjustment";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Declarer = { id: string; name: string };
const parsePositive = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// Declarer Stock Adjustment (2026-11-02): increase or decrease one declarer's stock of one product. Two steps — fill in, then CONFIRM the before → after quantities —
// and the server (createDeclarerStockAdjustment) re-validates everything under the declarer's stock lock; the live "on hand" figure here is only a preview.
export default function DeclarerStockAdjustmentForm({ declarers, products, tz }: { declarers: Declarer[]; products: ProductOption[]; tz: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"form" | "confirm">("form");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [declarerId, setDeclarerId] = useState(declarers[0]?.id ?? "");
  const [productId, setProductId] = useState("");
  const [productName, setProductName] = useState("");
  const [direction, setDirection] = useState<"increase" | "decrease">("decrease");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [date, setDate] = useState(todayInZone(tz));
  const [notes, setNotes] = useState("");
  // Live on-hand quantity for the selected declarer + product — the same figure every Declarer Stock screen shows. Kept with the key it was fetched for, so a
  // result for a previous selection is never shown against the current one.
  const [fetched, setFetched] = useState<{ key: string; data: { available: number; unit: string; productName: string } } | null>(null);
  const stockKey = `${declarerId}:${productId}`;
  const onHand = fetched && fetched.key === stockKey && declarerId && productId ? fetched.data : null;
  useEffect(() => {
    if (!open || !declarerId || !productId) return;
    let cancelled = false;
    getDeclarerStockQuantityAction(declarerId, productId)
      .then((r) => { if (!cancelled) setFetched({ key: `${declarerId}:${productId}`, data: r }); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [open, declarerId, productId]);

  const qty = parsePositive(quantity);
  const signed = qty > 0 ? signedAdjustmentQuantity(direction, qty) : 0;
  const after = onHand ? onHand.available + signed : null;
  const fields = { declarerId, productId, direction, quantity: qty, reason, notes, date };
  const problem = declarerAdjustmentError(fields, onHand?.available ?? Number.POSITIVE_INFINITY, onHand?.productName || productName || "this product", onHand?.unit ?? "units");
  const declarerName = declarers.find((d) => d.id === declarerId)?.name ?? "";

  function reset() {
    setStep("form"); setDeclarerId(declarers[0]?.id ?? ""); setProductId(""); setProductName(""); setDirection("decrease"); setQuantity(""); setReason(""); setDate(todayInZone(tz)); setNotes(""); setFetched(null); setError(null);
  }
  function close() { if (!saving) { setOpen(false); reset(); } }
  function review() { setError(null); if (problem) { setError(problem); return; } if (!onHand) { setError("Loading the quantity on hand — try again in a moment."); return; } setStep("confirm"); }

  async function save() {
    setError(null); setSaving(true);
    try {
      const res = await createDeclarerStockAdjustment({ declarerId, productId, direction, quantity: qty, reason, notes, date });
      if (res.ok) {
        setOpen(false); reset();
        toast("Declarer stock adjusted", `${declarerName} · ${onHand?.productName ?? productName} ${signed > 0 ? "+" : ""}${fmtQty(signed)}`);
        router.refresh();
      } else { setError(res.error ?? "Could not record this adjustment."); setStep("form"); }
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again."); setStep("form");
    } finally { setSaving(false); }
  }

  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)}><Icon name="transfer" className="ico" size={15} />Stock Adjustment</button>
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
          <div className="modal" style={{ maxWidth: 560 }} role="dialog" aria-modal="true" aria-label="Declarer stock adjustment">
            <div className="modal-head"><Icon name="transfer" size={20} stroke={2} /><h3>{step === "form" ? "Declarer Stock Adjustment" : "Confirm Adjustment"}</h3>
              <button type="button" className="close" aria-label="Close" disabled={saving} onClick={close}><Icon name="x" size={18} /></button></div>
            {step === "form" ? (
              <div className="modal-body">
                <p style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 12 }}>Corrects the quantity of a declarer&apos;s stock only — no purchase, payment, expense, cash or Central Stock record is changed. It is saved in the adjustment history and can&apos;t be edited afterwards (correct a mistake with an opposite adjustment).</p>
                <div className="field-row">
                  <div className="fg"><label className="field-label">Declarer</label>
                    <select className="field" value={declarerId} onChange={(e) => setDeclarerId(e.target.value)}>
                      {declarers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                    </select></div>
                  <div className="fg"><label className="field-label">Product</label>
                    <ProductQuickEntry products={products} value={{ productId: productId || null, productName }} onChange={(v) => { setProductId(v.productId ?? ""); setProductName(v.productName); }} canCreateProduct={false} requireSelection /></div>
                </div>
                {productId && <div className="notice" style={{ margin: "6px 0 10px" }}><Icon name="info" className="ico" size={15} /><div>{onHand ? <>On hand now: <b>{fmtQty(onHand.available)}</b> {onHand.unit}</> : "Loading the quantity on hand…"}</div></div>}
                <div className="field-row">
                  <div className="fg"><label className="field-label">Adjustment</label>
                    <div style={{ display: "flex", gap: 14, alignItems: "center", height: 40 }}>
                      <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="radio" name="dsa-direction" checked={direction === "increase"} onChange={() => setDirection("increase")} />Increase stock</label>
                      <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="radio" name="dsa-direction" checked={direction === "decrease"} onChange={() => setDirection("decrease")} />Decrease stock</label>
                    </div></div>
                  <div className="fg" style={{ maxWidth: 170 }}><label className="field-label">Quantity</label>
                    <input className="field num" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder="e.g. 5" /></div>
                </div>
                {after !== null && qty > 0 && <div style={{ fontSize: 12.5, marginBottom: 8, color: after < 0 ? "var(--crit)" : "var(--muted)" }}>After this adjustment: <b>{fmtQty(after)}</b> {onHand?.unit}{after < 0 ? " — not allowed, Declarer Stock cannot go negative" : ""}</div>}
                <div className="field-row">
                  <div className="fg"><label className="field-label">Reason</label>
                    <select className="field" value={reason} onChange={(e) => setReason(e.target.value)}>
                      <option value="">Select a reason…</option>
                      {DECLARER_ADJUSTMENT_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
                    </select></div>
                  <div className="fg" style={{ maxWidth: 190 }}><label className="field-label">Adjustment date</label>
                    <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /></div>
                </div>
                <label className="field-label">Notes {reason === "Other" ? <span style={{ color: "var(--crit)" }}>*</span> : "(optional)"}</label>
                <textarea className="field" rows={3} maxLength={DECLARER_ADJUSTMENT_NOTES_MAX} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What happened and how the quantity was verified" />
                {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
              </div>
            ) : (
              <div className="modal-body">
                <p style={{ fontSize: 13, marginBottom: 10 }}>Please confirm. This is recorded in the stock history and cannot be edited or deleted afterwards.</p>
                <div className="review-block">
                  <div className="review-line"><span className="rl">Declarer</span><span className="rv">{declarerName}</span></div>
                  <div className="review-line"><span className="rl">Product</span><span className="rv">{onHand?.productName || productName}</span></div>
                  <div className="review-line"><span className="rl">Adjustment</span><span className="rv num" style={{ color: signed < 0 ? "var(--crit)" : "var(--good)", fontWeight: 700 }}>{signed > 0 ? "+" : ""}{fmtQty(signed)} {onHand?.unit}</span></div>
                  <div className="review-line"><span className="rl">Quantity on hand</span><span className="rv num">{fmtQty(onHand?.available ?? 0)} → <b>{fmtQty(after ?? 0)}</b> {onHand?.unit}</span></div>
                  <div className="review-line"><span className="rl">Reason</span><span className="rv">{reason}</span></div>
                  <div className="review-line"><span className="rl">Date</span><span className="rv">{date}</span></div>
                  {notes.trim() && <div className="review-line"><span className="rl">Notes</span><span className="rv" style={{ whiteSpace: "pre-wrap" }}>{notes.trim()}</span></div>}
                </div>
                {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
              </div>
            )}
            <div className="modal-foot">
              {step === "form"
                ? <><button type="button" className="btn" onClick={close}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" onClick={review}>Review adjustment</button></>
                : <><button type="button" className="btn" disabled={saving} onClick={() => setStep("form")}>Back</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Confirm adjustment"}</button></>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
