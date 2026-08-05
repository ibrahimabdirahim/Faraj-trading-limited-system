import { PageHeaderSkeleton, TableSkeleton } from "@/components/shared/LoadingSkeletons";

export default function Loading() {
  return (
    <>
      <PageHeaderSkeleton />
      <TableSkeleton columns={8} rows={10} />
    </>
  );
}
