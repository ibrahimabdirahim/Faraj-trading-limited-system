import Icon from "@/components/shared/Icon";
import { branchKindLabel } from "@/lib/branchKindLabel";
import StatusBadge from "@/components/shared/StatusBadge";
import { fmt, fmtDate } from "@/lib/format";
import type { BranchTransactionRow } from "@/lib/branchManagerDashboard";
import { kindStyle } from "./LatestActivityPanel";

// Mobile transaction cards (≤640px, see .bm-tx-cards) — the SAME rows the desktop table renders,
// never a second fetch. Each card is a native <details>: the chevron opens the record's own
// reference / business date / status / recorded-time, so the indicator always leads somewhere real.
export default function TransactionCards({ rows }: { rows: BranchTransactionRow[] }) {
  return (
    <div className="bm-tx-cards">
      {rows.map((r) => {
        const s = kindStyle(r.kind);
        const amount = [r.amountCdf ? `${fmt(r.amountCdf)} CDF` : "", r.amountUsd ? `$${fmt(r.amountUsd, 2)}` : ""].filter(Boolean).join(" + ") || "—";
        return (
          <details key={`${r.kind}-${r.id}`} className="bm-tx-card">
            <summary>
              <span className={`bm-act-ico tone-${s.tone}`}><Icon name={s.icon} size={16} /></span>
              <span className="bm-tx-card-main">
                <span className="bm-tx-card-title">{branchKindLabel(r.kind)}</span>
                <span className="bm-tx-card-sub">{r.reference}</span>
                <span className="bm-tx-card-sub">{fmtDate(r.date)}</span>
              </span>
              <span className="bm-tx-card-side">
                <span className="bm-tx-card-amt num">{amount}</span>
                <StatusBadge status={r.statusTone} tone={r.statusTone} label={r.status} />
              </span>
              <Icon name="chevronDown" size={16} className="bm-tx-card-chev" />
            </summary>
            <div className="bm-tx-card-detail">
              <div><span>Reference</span><b style={{ fontFamily: "var(--mono)" }}>{r.reference}</b></div>
              <div><span>Business date</span><b>{fmtDate(r.date)}</b></div>
              <div><span>Status</span><b>{r.status}</b></div>
              <div><span>Recorded</span><b>{r.relative}</b></div>
            </div>
          </details>
        );
      })}
    </div>
  );
}
