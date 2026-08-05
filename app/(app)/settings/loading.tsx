import { PageHeaderSkeleton } from "@/components/shared/LoadingSkeletons";

export default function Loading() {
  return (
    <>
      <PageHeaderSkeleton />
      <div className="grid" style={{ gridTemplateColumns: "1fr 1fr", gap: 16 }}>
        <div className="card skel-card" style={{ height: 220 }} />
        <div className="card skel-card" style={{ height: 220 }} />
      </div>
    </>
  );
}
