import { KpiGridSkeleton, ChartsRowSkeleton } from "@/components/shared/LoadingSkeletons";

// Dashboard's own route-segment loading state (2026-09-16 "Live Interaction & Performance
// Optimization"; moved from app/(app)/loading.tsx to here 2026-09-19 when the Dashboard itself
// moved from app/(app)/page.tsx to app/(app)/dashboard/page.tsx for the public landing page —
// see that ticket's own comment in app/page.tsx) — DashboardPage (page.tsx) awaits its own
// top-level Promise.all before returning anything (settings/overview/permission checks), so
// without this, clicking into the Dashboard showed nothing until that whole batch resolved. This
// is a coarse approximation of the KPI row + 3-panel analytics row, not a redesign — the moment
// real data is ready, the actual page (with its own further-nested Suspense boundaries for Top
// Branches/Recent Activity) replaces this.
export default function Loading() {
  return (
    <>
      <div style={{ marginBottom: 12 }}><KpiGridSkeleton /></div>
      <ChartsRowSkeleton />
    </>
  );
}
