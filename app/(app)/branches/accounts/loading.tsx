import { PageHeaderSkeleton, KpiGridSkeleton, TableSkeleton } from "@/components/shared/LoadingSkeletons";

export default function Loading() {
  return (
    <>
      <PageHeaderSkeleton />
      <div style={{ marginBottom: 12 }}><KpiGridSkeleton /></div>
      <TableSkeleton columns={7} />
    </>
  );
}
