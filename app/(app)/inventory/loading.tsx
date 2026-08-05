import { PageHeaderSkeleton, KpiGridSkeleton, ChartSkeleton } from "@/components/shared/LoadingSkeletons";

export default function Loading() {
  return (
    <>
      <PageHeaderSkeleton />
      <div style={{ marginBottom: 16 }}><KpiGridSkeleton /></div>
      <div className="grid" style={{ gridTemplateColumns: "1.5fr 1fr", gap: 16 }}>
        <ChartSkeleton height={260} />
        <ChartSkeleton height={260} />
      </div>
    </>
  );
}
