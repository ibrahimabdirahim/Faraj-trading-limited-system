import { PageHeaderSkeleton, ChartSkeleton } from "@/components/shared/LoadingSkeletons";

export default function Loading() {
  return (
    <>
      <PageHeaderSkeleton />
      <ChartSkeleton height={420} />
    </>
  );
}
