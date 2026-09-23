import Link from "next/link";
import Icon from "@/components/shared/Icon";
import { compact } from "@/lib/format";
import type { Section, BranchManagerPerformance } from "@/lib/branchManagerDashboard";
import { WidgetError } from "./WidgetErrorBoundary";

// Informational only — the four bars are this month's own paid/given/dispatched/settled totals
// from getBranchesWithGoodsBalances (the same fold the balance uses), CDF only, never summed into
// any new figure.
export default function BranchPerformanceChart({ performance, branchActive }: { performance: Section<BranchManagerPerformance>; branchActive: boolean }) {
  return (
    <div className="card bm-panel">
      <div className="bm-panel-head"><h3>Branch Performance <span className="bm-muted">({performance.ok ? performance.data.month : "This Month"})</span></h3><Link href="/branch-manager/transactions" className="bm-link">View report →</Link></div>
      {!performance.ok ? <WidgetError /> : (() => {
        const bars = [
          { label: "Payments", value: performance.data.paidCdf, tone: "good" },
          { label: "Cash Given", value: performance.data.givenCdf, tone: "info" },
          { label: "Dispatches", value: performance.data.dispatchedCdf, tone: "warn" },
          { label: "Settlements", value: performance.data.settledCdf, tone: "purple" },
        ];
        // Bar height is a clamped magnitude for geometry only; the label is the signed value.
        const max = Math.max(1, ...bars.map((b) => b.value));
        const empty = bars.every((b) => b.value === 0);
        return (
          <>
            {empty ? <div className="bm-empty">No transactions recorded this month yet.</div> : (
              <div className="bm-bars">
                {bars.map((b) => (
                  <div key={b.label} className="bm-bar-col">
                    <div className="bm-bar-val num">{compact(b.value)}</div>
                    <div className="bm-bar-track"><div className={`bm-bar tone-${b.tone}`} style={{ height: `${Math.max(4, Math.round((Math.max(0, b.value) / max) * 100))}%` }} /></div>
                    <div className="bm-bar-label">{b.label}</div>
                  </div>
                ))}
              </div>
            )}
            <div className="bm-note">
              <Icon name="chart" size={18} />
              <div><b>{branchActive ? "Your branch is active!" : "This branch is inactive."}</b><div className="bm-muted">Keep up the great work. Every report, every transaction moves us forward.</div></div>
            </div>
          </>
        );
      })()}
    </div>
  );
}
