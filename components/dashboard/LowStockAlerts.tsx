import Link from "next/link";
import { AlertTriangle, PackageX } from "lucide-react";
import { fmt } from "@/lib/format";

type LowStockAlert = { productId: string; productName: string; unit: string; branchId: string; branchName: string; receivedQty: number; severity: "red" | "orange" };

// Reflects products manually flagged status="Low" (see getLowStockProducts in lib/metrics.ts).
// "Received" is cumulative stock ever received at that branch — this app has no branch-level
// stock-depletion tracking, so it's labeled honestly rather than implying it's live on-hand
// stock. Severity is status-based too: red when a flagged product has never been received
// anywhere, orange when it has — not a fabricated numeric threshold.
export default function LowStockAlerts({ alerts }: { alerts: LowStockAlert[] }) {
  if (!alerts.length) {
    return (
      <div className="timeline">
        <div className="timeline-item">
          <div className="timeline-ico" style={{ background: "var(--good-soft)", color: "var(--good)" }}><PackageX size={15} /></div>
          <div className="timeline-body"><div className="timeline-txt">No products currently marked low stock.</div></div>
        </div>
      </div>
    );
  }
  return (
    <div className="timeline">
      {alerts.map((a) => {
        const color = a.severity === "red" ? "var(--crit)" : "var(--warn)";
        const bg = a.severity === "red" ? "var(--crit-soft)" : "var(--warn-soft)";
        return (
          <Link className="timeline-item" href="/products" key={`${a.productId}-${a.branchId}`} style={{ textDecoration: "none", color: "inherit" }} title="View in Products">
            <div className="timeline-ico" style={{ background: bg, color }}><AlertTriangle size={15} /></div>
            <div className="timeline-body">
              <div className="timeline-txt"><b>{a.productName}</b> · {a.branchName}</div>
              <div className="timeline-time">Received: {fmt(a.receivedQty)} {a.unit}</div>
            </div>
            <span style={{ width: 8, height: 8, borderRadius: "50%", background: color, flexShrink: 0, alignSelf: "center", marginLeft: "auto" }} title={a.severity === "red" ? "Never received" : "Marked low"} />
          </Link>
        );
      })}
    </div>
  );
}
