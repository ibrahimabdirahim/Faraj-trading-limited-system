"use client";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { getProductStockStatsAction } from "@/app/actions";
import { fmt } from "@/lib/format";
import type { ProductStockStats } from "@/lib/distribution";

export default function ProductDetailModal({ productId, productName, onClose }: { productId: string; productName: string; onClose: () => void }) {
  const [detail, setDetail] = useState<ProductStockStats | null>(null);

  useEffect(() => {
    let cancelled = false;
    getProductStockStatsAction(productId).then((d) => { if (!cancelled) setDetail(d); });
    return () => { cancelled = true; };
  }, [productId]);

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 560 }}>
        <div className="modal-head"><Icon name="box" size={20} stroke={2} /><h3>{productName}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body" style={{ maxHeight: "70vh", overflowY: "auto" }}>
          {!detail ? (
            <div style={{ color: "var(--muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>Loading…</div>
          ) : (
            <>
              <div className="review-block">
                <div className="review-line"><span className="rl">Opening Quantity</span><span className="rv num">{fmt(detail.openingQuantity)}</span></div>
                <div className="review-line"><span className="rl">Total Warehouse Quantity</span><span className="rv num">{fmt(detail.totalWarehouseQty)}</span></div>
                <div className="review-line"><span className="rl">Total Movements</span><span className="rv num">{fmt(detail.totalMovements)}</span></div>
              </div>

              <label className="field-label">Warehouse breakdown</label>
              {detail.warehouseBreakdown.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>No warehouse branch configured.</div>
              ) : (
                <div className="review-block">
                  {detail.warehouseBreakdown.map((w) => (
                    <div className="review-line" key={w.branchId}><span className="rl">{w.branchName}</span><span className="rv num">{fmt(w.available)}</span></div>
                  ))}
                </div>
              )}

              <label className="field-label">Current branch stock (lifetime received)</label>
              {detail.currentBranchStock.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>No stock recorded at any branch yet.</div>
              ) : (
                <div className="review-block">
                  {detail.currentBranchStock.map((b) => (
                    <div className="review-line" key={b.branchId}><span className="rl">{b.branchName}</span><span className="rv num">{fmt(b.stockQty)}</span></div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
        <div className="modal-foot"><button className="btn btn-primary" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
