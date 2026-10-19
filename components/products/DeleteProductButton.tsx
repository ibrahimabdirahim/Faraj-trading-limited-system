"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { deleteProduct, getProductDeletionPreview, setProductStatus, type ProductDeletionPreview } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

// "Delete Product" (2026-10-19) — one dialog for Products and Central Stock rows. It first asks the
// server what referencing records exist (getProductDeletionPreview) and then is honest about the
// outcome: a product nothing references can be permanently deleted (own-password confirmation, like
// every other hard delete); a product with stock or transaction history is PROTECTED — the dialog lists
// exactly what references it and offers the supported alternative, marking it Inactive (the existing
// lifecycle status), which hides it from pickers while every record stays intact. The server enforces
// all of it again (deleteProduct / setProductStatus); nothing here is the guard.
export default function DeleteProductButton({ product, canMarkInactive }: { product: { id: string; name: string; status: string }; canMarkInactive: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<ProductDeletionPreview | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // State is reset by the open handler (below), never inside the effect — the effect only fetches.
  const openDialog = () => { setPreview(null); setError(null); setPassword(""); setOpen(true); };
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getProductDeletionPreview(product.id)
      .then((p) => { if (!cancelled) setPreview(p); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; if (!cancelled) setError("Could not load this product's details. Please try again."); });
    return () => { cancelled = true; };
  }, [open, product.id]);

  const run = async (fn: () => Promise<{ ok: boolean; error?: string }>, done: string) => {
    setBusy(true); setError(null);
    try {
      const res = await fn();
      if (res.ok) { setOpen(false); toast(done, product.name); router.refresh(); }
      else setError(res.error ?? "Something went wrong.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally { setBusy(false); }
  };

  return (
    <>
      <button type="button" className="icon-btn" title="Delete product" aria-label="Delete product" onClick={openDialog}><Icon name="trash" size={15} /></button>
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 460 }} role="dialog" aria-modal="true" aria-labelledby={`del-prod-${product.id}`}>
            <div className="modal-head"><Icon name="trash" size={20} stroke={2} /><h3 id={`del-prod-${product.id}`}>Delete {product.name}?</h3>
              <button type="button" className="close" onClick={() => setOpen(false)} aria-label="Close"><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              {!preview && !error && <p style={{ fontSize: 13, color: "var(--muted)" }}>Checking what references this product…</p>}
              {preview && preview.ok && preview.deletable && (
                <>
                  <p style={{ fontSize: 13 }}>No purchase, sale, dispatch, settlement, stock receipt, movement, price change, branch price or opening quantity references <b>{preview.name}</b>. Deleting it removes the catalogue entry permanently — this cannot be undone.</p>
                  <div style={{ marginTop: 12 }}>
                    <label className="field-label" htmlFor={`del-prod-pw-${product.id}`}>Confirm your password to proceed</label>
                    <input id={`del-prod-pw-${product.id}`} className="field" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && password && !busy) run(() => deleteProduct(product.id, password), "Product deleted"); }} autoFocus />
                  </div>
                </>
              )}
              {preview && preview.ok && !preview.deletable && (
                <>
                  <p style={{ fontSize: 13 }}><b>{preview.name}</b> can&apos;t be deleted: deleting it would break stock history and the transactions that mention it. It is referenced by:</p>
                  <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: 13 }}>
                    {preview.blockers.map((b) => <li key={b.label}>{b.label}: <b>{Number.isInteger(b.count) ? b.count : b.count.toFixed(2)}</b></li>)}
                  </ul>
                  <p style={{ fontSize: 13, marginTop: 10 }}>{preview.status === "Inactive" ? "It is already marked Inactive, so it no longer appears in product pickers; every record that mentions it stays intact." : "The supported alternative is to mark it Inactive: it disappears from product pickers while every record stays intact."}</p>
                </>
              )}
              {preview && !preview.ok && <p style={{ fontSize: 13 }}>{preview.error}</p>}
              {error && <p role="alert" style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10, whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{error}</p>}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" />
              {preview && preview.ok && preview.deletable && <button type="button" className="btn btn-primary" disabled={busy || !password} onClick={() => run(() => deleteProduct(product.id, password), "Product deleted")}>{busy ? "Deleting…" : "Delete product"}</button>}
              {preview && preview.ok && !preview.deletable && canMarkInactive && preview.status !== "Inactive" && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run(() => setProductStatus(product.id, "Inactive"), "Product marked Inactive")}>{busy ? "Saving…" : "Mark Inactive"}</button>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
