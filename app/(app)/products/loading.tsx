import { PageHeaderSkeleton, KpiGridSkeleton, TableSkeleton } from "@/components/shared/LoadingSkeletons";

export default function Loading() {
  return (
    <>
      <PageHeaderSkeleton />
      <div style={{ marginBottom: 16 }}><KpiGridSkeleton /></div>
      <TableSkeleton columns={7} />
    </>
  );
}
