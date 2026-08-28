import Icon from "@/components/shared/Icon";
import { fmt } from "@/lib/format";
import NegativeBalanceBadge from "@/components/shared/NegativeBalanceBadge";

// CDF and USD are never combined into one number or one proportional slice anywhere in this app
// (no stored exchange rate to do it honestly with) — a donut splitting "123,450,000" vs "18,650"
// by raw magnitude would silently imply a comparison that doesn't exist and would visually erase
// USD. Two clear, separately-scaled figures side by side is the accurate compact alternative the
// spec itself allows ("a clean donut OR compact visual").
export default function BranchOutstandingByCurrencyPanel({ cdf, usd }: { cdf: number; usd: number }) {
  return (
    <div className="report-chart-card compact" style={{ justifyContent: "center" }}>
      <div className="report-section-title"><Icon name="coins" size={13} />Outstanding by Currency</div>
      <div style={{ display: "flex", flexDirection: "column", gap: 14, flex: 1, justifyContent: "center" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ width: 34, height: 34, borderRadius: 9, display: "grid", placeItems: "center", background: "var(--cdf-soft)", color: "var(--cdf)", flex: "none" }}>
            <Icon name="coins" size={16} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 10.5, color: "var(--muted)", fontWeight: 600 }}>CDF</div>
            {/* cdf/usd now use the POSITIVE-means-owed convention (see foldBranchGoodsBalance in
                lib/metrics.ts) — flag positive (owed) as the noteworthy state. */}
            <div className={`num ${cdf < 0 ? "negative" : ""}`} style={{ fontSize: 16, fontWeight: 750, color: cdf > 0 ? "var(--crit)" : "var(--text)" }}>
              {fmt(cdf)}{cdf < 0 && <NegativeBalanceBadge />}
            </div>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ width: 34, height: 34, borderRadius: 9, display: "grid", placeItems: "center", background: "var(--usd-soft)", color: "var(--usd)", flex: "none" }}>
            <Icon name="finance" size={16} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 10.5, color: "var(--muted)", fontWeight: 600 }}>USD</div>
            <div className="num" style={{ fontSize: 16, fontWeight: 750, color: usd < 0 ? "var(--crit)" : "var(--text)" }}>
              ${fmt(usd, 2)}{usd < 0 && <NegativeBalanceBadge />}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
