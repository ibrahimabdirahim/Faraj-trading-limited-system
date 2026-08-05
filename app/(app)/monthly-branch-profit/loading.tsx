import { PageHeaderSkeleton, ChartSkeleton, TableSkeleton } from "@/components/shared/LoadingSkeletons";

export default function Loading() {
  return (
    <>
      <PageHeaderSkeleton />
      <div style={{ marginBottom: 16 }}><ChartSkeleton height={220} /></div>
      <TableSkeleton columns={7} />
    </>
  );
}
