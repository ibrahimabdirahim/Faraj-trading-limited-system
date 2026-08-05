import { PageHeaderSkeleton } from "@/components/shared/LoadingSkeletons";

export default function Loading() {
  return (
    <>
      <PageHeaderSkeleton />
      <div className="grid branch-grid">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="card skel-card" style={{ height: 168 }}>
            <div className="skel skel-line" style={{ width: "50%", height: 16 }} />
            <div className="skel skel-line" style={{ width: "70%", marginTop: 12 }} />
            <div className="skel skel-line" style={{ width: "40%" }} />
          </div>
        ))}
      </div>
    </>
  );
}
