import { PageHeaderSkeleton, KpiGridSkeleton, ChartsRowSkeleton, TableSkeleton } from "@/components/shared/LoadingSkeletons";

export default function Loading() {
  return (
    <>
      <PageHeaderSkeleton />
      <div className="skel skel-line" style={{ width: 320, height: 30, marginBottom: 12 }} />
      <div style={{ marginBottom: 12 }}><KpiGridSkeleton /></div>
      <div style={{ marginBottom: 12 }}><ChartsRowSkeleton /></div>
      <TableSkeleton rows={6} columns={9} />
    </>
  );
}
