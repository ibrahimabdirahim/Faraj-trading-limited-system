import Link from "next/link";
import { branchKindLabel } from "@/lib/branchKindLabel";
import Icon from "@/components/shared/Icon";
import { fmt } from "@/lib/format";
import type { Section, BranchTransactionRow } from "@/lib/branchManagerDashboard";
import { WidgetError } from "./WidgetErrorBoundary";

const KIND_STYLE: Record<BranchTransactionRow["kind"], { icon: string; tone: string }> = {
  "Branch Payment": { icon: "coins", tone: "warn" }, "Goods Dispatch": { icon: "truck", tone: "info" }, "Give Cash": { icon: "upload", tone: "good" },
  "Goods Settlement": { icon: "inventory", tone: "cdf" }, "Expense": { icon: "coins", tone: "crit" }, "Branch Expense": { icon: "alert", tone: "crit" }, "Branch-to-Branch Payment": { icon: "transfer", tone: "info" }, "Daily Report": { icon: "report", tone: "purple" }, "Attributed Payment": { icon: "coins", tone: "info" },
};
export const kindStyle = (k: BranchTransactionRow["kind"]) => KIND_STYLE[k];

const amountText = (r: BranchTransactionRow) => [r.amountCdf ? `${fmt(r.amountCdf)} CDF` : "", r.amountUsd ? `$${fmt(r.amountUsd, 2)}` : ""].filter(Boolean).join(" + ");

export default function LatestActivityPanel({ activity }: { activity: Section<BranchTransactionRow[]> }) {
  return (
    <div className="card bm-panel">
      <div className="bm-panel-head"><h3>Latest Activity</h3><Link href="/branch-manager/transactions" className="bm-link">View all →</Link></div>
      {!activity.ok ? <WidgetError /> : activity.data.length === 0 ? (
        <div className="bm-empty">No recent activity</div>
      ) : (
        <ul className="bm-activity">
          {activity.data.map((r) => {
            const s = kindStyle(r.kind);
            return (
              <li key={`${r.kind}-${r.id}`}>
                <span className={`bm-act-ico tone-${s.tone}`}><Icon name={s.icon} size={16} /></span>
                <div className="bm-act-body">
                  <div className="bm-act-title">{r.kind === "Daily Report" ? "Daily Report Submitted" : branchKindLabel(r.kind)}</div>
                  <div className="bm-act-sub">{r.reference}{amountText(r) ? ` · ${amountText(r)}` : ""}</div>
                </div>
                <div className="bm-act-time">{r.relative} <i className={`bm-dot tone-${r.statusTone}`} /></div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
