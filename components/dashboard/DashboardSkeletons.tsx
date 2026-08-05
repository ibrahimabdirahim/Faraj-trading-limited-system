// Suspense fallbacks shown while the dashboard's heavier data-bearing sections stream in
// (see app/(app)/page.tsx). Purely presentational — no data, no logic — sized to roughly
// match the real widgets so the layout doesn't jump once they resolve.

export function KpiGridSkeleton() {
  return (
    <div className="kpi-grid-v2">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="card skel-card">
          <div className="skel skel-line" style={{ width: 90, height: 11 }} />
          <div className="skel skel-line" style={{ width: "60%", height: 22, marginTop: 10 }} />
          <div className="skel skel-line" style={{ width: "80%" }} />
        </div>
      ))}
    </div>
  );
}

export function ChartSkeleton({ height = 320 }: { height?: number }) {
  return (
    <div className="card skel-card">
      <div className="skel skel-line" style={{ width: 160, height: 14 }} />
      <div className="skel" style={{ height, borderRadius: 12, marginTop: 14 }} />
    </div>
  );
}

// The loading fallback for the Dashboard's combined-chunk chart bundle (see DashboardCharts.tsx)
// — 3 ChartSkeletons in the same grid the real charts render into, so there's no layout jump
// once the single dynamic-imported chunk resolves.
export function ChartsRowSkeleton() {
  return (
    <div className="dash-fit-charts">
      <ChartSkeleton /><ChartSkeleton /><ChartSkeleton />
    </div>
  );
}

export function BranchRankingSkeleton() {
  return (
    <div className="card skel-card">
      <div className="skel skel-line" style={{ width: 140, height: 16 }} />
      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 14 }}>
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="skel" style={{ height: 66, borderRadius: 14 }} />
        ))}
      </div>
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
