"use client";
import { useState } from "react";
import { compact, fmt, MASKED_AMOUNT } from "@/lib/format";
import type { BranchComparisonRow } from "@/lib/metrics";
import BranchDetailDrawer from "./BranchDetailDrawer";

type Row = Omit<BranchComparisonRow, "revenueCdf" | "revenueUsd"> & { revenueCdf: number | null; revenueUsd: number | null };

function scoreColor(score: number): string {
  if (score >= 85) return "var(--good)";
  if (score >= 65) return "var(--info)";
  if (score >= 40) return "var(--warn)";
  return "var(--crit)";
}

// Real ranking table (Rank / Branch / Cash Collected / Products Received / Performance % /
// Trend) — "Products Received" rather than "sold": this app has no units-sold tracking at the
// branch level (Daily Reports record cash collected only), so productsReceivedQty (already
// computed in getBranchComparison) is the closest real number, not a fabricated one.
export default function TopBranchesTable({ rows, label, canViewBranchDetail }: { rows: Row[]; label: string; canViewBranchDetail: boolean }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const ranked = [...rows].sort((a, b) => b.performanceScore - a.performanceScore);

  return (
    <>
      <div className="card" style={{ padding: 12, height: "100%", display: "flex", flexDirection: "column" }}>
        <div className="card-head" style={{ padding: 0, marginBottom: 6, flex: "none" }}>
          <div><h3 style={{ fontSize: 13 }}>Top Performing Branches</h3><div className="sub" style={{ fontSize: 10.5 }}>{label}</div></div>
        </div>

        {ranked.length === 0 ? (
          <div style={{ color: "var(--muted)", fontSize: 12, padding: "10px 0" }}>No active branches yet.</div>
        ) : (
          <div className="dash-panel-scroll table-wrap">
            <table className="dash-table">
              <thead>
                <tr>
                  <th>#</th><th>Branch</th><th>Cash</th><th>Received</th><th>Perf.</th><th>Trend</th>
                </tr>
              </thead>
              <tbody>
                {ranked.map((r, i) => {
                  const color = scoreColor(r.performanceScore);
                  const trendUp = r.trendPct >= 0;
                  return (
                    <tr
                      key={r.id}
                      style={canViewBranchDetail ? { cursor: "pointer" } : undefined}
                      onClick={() => { if (canViewBranchDetail) setOpenId(r.id); }}
                    >
                      <td className="num">{i + 1}</td>
                      <td className="t-name">
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <span style={{ width: 7, height: 7, borderRadius: 2, background: r.color, display: "inline-block", flexShrink: 0 }} />
                          {r.name}
                        </span>
                      </td>
                      <td className="num">{r.revenueCdf === null ? MASKED_AMOUNT : compact(r.revenueCdf)}</td>
                      <td className="num">{r.productsReceivedQty ? fmt(r.productsReceivedQty) : "—"}</td>
                      <td className="num"><b style={{ color }}>{r.performanceScore}</b></td>
                      <td className="num" style={{ color: trendUp ? "var(--good)" : "var(--crit)" }}>
                        {trendUp ? "▲" : "▼"} {Math.abs(r.trendPct).toFixed(0)}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {canViewBranchDetail && (
        <BranchDetailDrawer branchId={openId} branchName={rows.find((r) => r.id === openId)?.name ?? ""} onClose={() => setOpenId(null)} />
      )}
    </>
  );
}
