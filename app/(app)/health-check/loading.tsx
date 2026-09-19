import { PageHeaderSkeleton, ChartsRowSkeleton } from "@/components/shared/LoadingSkeletons";

export default function Loading() {
  return (
    <>
      <PageHeaderSkeleton />
      <ChartsRowSkeleton />
    </>
  );
}
