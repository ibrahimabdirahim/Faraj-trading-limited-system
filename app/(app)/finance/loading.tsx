import { PageHeaderSkeleton, KpiGridSkeleton, ChartSkeleton } from "@/components/shared/LoadingSkeletons";

export default function Loading() {
  return (
    <>
      <PageHeaderSkeleton />
      <div style={{ marginBottom: 16 }}><KpiGridSkeleton /></div>
      <div className="grid" style={{ gridTemplateColumns: "1.6fr 1fr", gap: 16 }}>
        <ChartSkeleton height={220} />
        <ChartSkeleton height={220} />
      </div>
    </>
  );
}
