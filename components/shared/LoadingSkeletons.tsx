// Loading-skeleton primitives — was components/dashboard/DashboardSkeletons.tsx (the Dashboard's
// only consumer originally); promoted here, app-wide, for every route group's new `loading.tsx`
// (Phase E). Purely presentational, built on the same `.skel`/`.skel-line`/`.skel-card` CSS
// classes the Dashboard already relies on — no new CSS needed.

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

// A plain 3-equal-column grid of ChartSkeletons — used by any page loading 3 side-by-side charts
// (e.g. app/(app)/branches/loading.tsx). Inline grid styling, not tied to any one page's own
// layout classes, since this is a shared component with more than one caller.
export function ChartsRowSkeleton() {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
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

// New: a generic table skeleton (rows x columns of skeleton cells) — every list-page
// `loading.tsx` composes this with PageHeaderSkeleton below.
export function TableSkeleton({ rows = 8, columns = 6 }: { rows?: number; columns?: number }) {
  return (
    <div className="card table-wrap">
      <table>
        <thead>
          <tr>{Array.from({ length: columns }).map((_, i) => (
            <th key={i}><div className="skel skel-line" style={{ width: 60, height: 10 }} /></th>
          ))}</tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }).map((_, r) => (
            <tr key={r}>
              {Array.from({ length: columns }).map((_, c) => (
                <td key={c}><div className="skel skel-line" style={{ width: c === 0 ? "80%" : "50%" }} /></td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// New: a page-header skeleton — title/subtitle/action-button placeholders, matching
// PageHeader's layout, for the very top of a `loading.tsx` fallback.
export function PageHeaderSkeleton() {
  return (
    <div className="page-head">
      <div>
        <div className="skel skel-line" style={{ width: 180, height: 22 }} />
        <div className="skel skel-line" style={{ width: 260, height: 12, marginTop: 8 }} />
      </div>
      <div className="head-actions"><div className="skel skel-line" style={{ width: 100, height: 34, borderRadius: 9 }} /></div>
    </div>
  );
}
