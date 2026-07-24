// Suspense fallbacks shown while the dashboard's heavier data-bearing sections stream in
// (see app/(app)/page.tsx). Purely presentational — no data, no logic — sized to roughly
// match the real widgets so the layout doesn't jump once they resolve.

export function CashCardSkeleton() {
  return (
    <div className="card skel-card fade-in-up" style={{ minWidth: 260 }}>
      <div className="skel skel-line" style={{ width: "50%", height: 14 }} />
      <div className="skel skel-line" style={{ width: "70%", height: 26, marginTop: 14 }} />
      <div className="skel skel-line" style={{ width: "40%" }} />
    </div>
  );
}

export function CashStackSkeleton({ showTotalCashCollected, showAvailableCash }: { showTotalCashCollected: boolean; showAvailableCash: boolean }) {
  return (
    <div className="cash-hero-stack">
      {showTotalCashCollected && <CashCardSkeleton />}
      {showAvailableCash && <CashCardSkeleton />}
    </div>
  );
}

export function BranchRankingSkeleton() {
  return (
    <div className="card skel-card">
      <div className="skel skel-line" style={{ width: 140, height: 16 }} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 10, marginTop: 14 }}>
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="skel" style={{ height: 108, borderRadius: 14 }} />
        ))}
      </div>
    </div>
  );
}

export function TodaySummarySkeleton({ cardCount }: { cardCount: number }) {
  return (
    <div className="kpi-grid-v2">
      {Array.from({ length: cardCount }).map((_, i) => (
        <div key={i} className="card skel-card">
          <div className="skel skel-line" style={{ width: 90, height: 11 }} />
          <div className="skel skel-line" style={{ width: "60%", height: 22, marginTop: 10 }} />
          <div className="skel skel-line" style={{ width: "80%" }} />
        </div>
      ))}
    </div>
  );
}

export function ActivitySkeleton() {
  return (
    <div style={{ padding: "4px 18px 18px" }}>
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} style={{ display: "flex", gap: 12, alignItems: "center", padding: "10px 0" }}>
          <div className="skel" style={{ width: 32, height: 32, borderRadius: "50%", flexShrink: 0 }} />
          <div style={{ flex: 1 }}>
            <div className="skel skel-line" style={{ width: "60%" }} />
            <div className="skel skel-line" style={{ width: "30%", height: 9 }} />
          </div>
        </div>
      ))}
    </div>
  );
}
