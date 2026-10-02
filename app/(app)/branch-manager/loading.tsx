// Route-segment loading state for every /branch-manager/* page (2026-10-02 "Branch Manager mobile
// UI redesign"): each page awaits its own permission + branch resolution before rendering, so
// without this a tap on the bottom nav showed nothing until that batch resolved. A coarse
// header + four-tile + table skeleton in the shared .bm-* layout; the real page replaces it.
export default function Loading() {
  return (
    <div className="bm-page" aria-busy="true" aria-label="Loading">
      <div className="skel skel-line" style={{ width: 200, height: 24 }} />
      <div className="skel skel-line" style={{ width: 140, height: 14 }} />
      <div className="bm-qa-grid">{[0, 1, 2, 3].map((i) => <div key={i} className="card skel" style={{ height: 120 }} />)}</div>
      <div className="card skel" style={{ height: 220 }} />
    </div>
  );
}
