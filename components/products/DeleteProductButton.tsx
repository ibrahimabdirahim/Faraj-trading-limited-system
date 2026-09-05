"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { getProductDeletionPreview, deleteProduct, updateProduct, type ProductDependencyPreview } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const CONFIRM_PHRASE = "DELETE PRODUCT";

type Product = {
  id: string; name: string; categoryId: string | null; baseCost: number; currency: string; unit: string; barcode: string | null; status: string;
};

// Admin-only permanent product deletion — mirrors DeleteBranchButton exactly (same reasoning: the
// button being hidden is convenience, not the security boundary — getProductDeletionPreview/
// deleteProduct/updateProduct all independently re-check admin-tier + "products:delete"/"edit").
//
// Two distinct outcomes after the preview loads:
// - The product has ANY inventory/transaction record (see app/actions.ts's exhaustive dependency
//   check) -> permanent deletion is refused; the only action offered is marking it Inactive
//   (reuses the existing updateProduct action and the product's own already-editable Status
//   field — no new "active" concept needed, unlike Branch, which had none before).
// - The product is genuinely unused -> the real "type DELETE PRODUCT to confirm" flow.
export default function DeleteProductButton({ product, visible }: { product: Product; visible: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<ProductDependencyPreview | null>(null);
  const [phrase, setPhrase] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!visible) return null;

  function close() {
    setOpen(false); setPreview(null); setPhrase(""); setError(null);
  }

  async function openModal() {
    setOpen(true); setLoading(true); setError(null);
    try {
      const res = await getProductDeletionPreview(product.id);
      if (res.ok) setPreview(res.preview);
      else setError(res.error);
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Could not load product details. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  async function handleMarkInactive() {
    setSubmitting(true); setError(null);
    try {
      const res = await updateProduct({
        id: product.id, name: product.name, categoryId: product.categoryId ?? undefined,
        baseCost: product.baseCost, currency: product.currency, unit: product.unit, barcode: product.barcode ?? undefined,
        status: "Inactive",
      });
      if (!res.ok) { setError(res.error ?? "Unable to update product."); return; }
      toast("Product marked Inactive", product.name);
      close();
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Unable to update product. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete() {
    setSubmitting(true); setError(null);
    try {
      const res = await deleteProduct(product.id, phrase);
      if (!res.ok) { setError(res.error); return; }
      toast("Product deleted successfully", product.name);
      close();
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Unable to delete product. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <button className="icon-btn" title="Delete product" aria-label="Delete product" onClick={openModal}>
        <Icon name="trash" size={15} style={{ color: "var(--crit)" }} />
      </button>
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !submitting) close(); }}>
          <div className="modal" style={{ maxWidth: 460 }}>
            <div className="modal-head">
              <Icon name="trash" size={20} stroke={2} style={{ color: "var(--crit)" }} />
              <h3>Delete Product</h3>
              <button className="close" onClick={close} disabled={submitting}><Icon name="x" size={18} /></button>
            </div>
            <div className="modal-body">
              {loading && <p style={{ fontSize: 13.5, color: "var(--muted)" }}>Checking for related records…</p>}

              {!loading && preview && preview.hasDependents && (
                <>
                  <p style={{ fontSize: 13.5 }}>
                    <b>{preview.productName}</b> cannot be permanently deleted — it has inventory or transaction
                    records linked to it. Deleting it would risk losing real business history, so Faraj OS blocks
                    this instead of removing that data silently.
                  </p>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "4px 16px", fontSize: 12.5, color: "var(--text-2)", margin: "10px 0", padding: "10px 12px", background: "var(--surface-2)", borderRadius: 10 }}>
                    {preview.dependents.map((d) => (
                      <div key={d.label} style={{ display: "contents" }}>
                        <div>{d.label}</div><div style={{ textAlign: "right", fontWeight: 600 }}>{d.count}</div>
                      </div>
                    ))}
                  </div>
                  <p style={{ fontSize: 13, color: "var(--muted)" }}>
                    {preview.productStatus !== "Inactive"
                      ? "You can mark this product Inactive instead — it will stop appearing as an active catalogue item, while all of its transaction history stays intact."
                      : "This product is already marked Inactive."}
                  </p>
                  {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 8 }}>{error}</p>}
                </>
              )}

              {!loading && preview && !preview.hasDependents && (
                <>
                  <p style={{ fontSize: 13.5 }}>
                    You are about to permanently delete <b>{preview.productName}</b>. This product has no recorded
                    inventory or transaction history, so deletion is allowed — but this action is <b>permanent and
                    cannot be undone</b>.
                  </p>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
                    <label className="field-label">Type <code>{CONFIRM_PHRASE}</code> to confirm</label>
                    <input className="field" value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder={CONFIRM_PHRASE} autoFocus />
                  </div>
                  {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
                </>
              )}

              {!loading && !preview && error && <p style={{ color: "var(--crit)", fontSize: 12.5 }}>{error}</p>}
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={close} disabled={submitting}>Cancel</button>
              <div className="spacer" />
              {!loading && preview && preview.hasDependents && preview.productStatus !== "Inactive" && (
                <button className="btn" style={{ background: "var(--warn)", color: "#fff", borderColor: "var(--warn)" }} onClick={handleMarkInactive} disabled={submitting}>
                  {submitting ? "Working…" : "Mark Inactive"}
                </button>
              )}
              {!loading && preview && !preview.hasDependents && (
                <button className="btn" style={{ background: "var(--crit)", color: "#fff", borderColor: "var(--crit)" }} disabled={submitting || phrase !== CONFIRM_PHRASE} onClick={handleDelete}>
                  {submitting ? "Deleting…" : "Delete Product"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
