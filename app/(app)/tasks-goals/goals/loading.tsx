import { PageHeaderSkeleton, KpiGridSkeleton } from "@/components/shared/LoadingSkeletons";

// GoalsBoard is a card grid, not a table — KpiGridSkeleton (a grid of skeleton cards) matches
// its actual layout shape more closely than TableSkeleton would.
export default function Loading() {
  return (
    <>
      <PageHeaderSkeleton />
      <KpiGridSkeleton />
    </>
  );
}
