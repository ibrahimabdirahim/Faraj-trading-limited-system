import Icon from "@/components/shared/Icon";
import { money } from "@/lib/format";
import { formatLocalDate, formatLocalTime } from "@/lib/timezone";
import type { TransportCurrencyTotals, TransportOpeningBalanceRow } from "@/lib/transport";

// The Transport page's ONE glanceable summary (2026-09-22 redesign, §9/§18) — Opening Balance +
// Transport Costs − Transport Payments = Outstanding, as four connected tiles plus a plain-text
// breakdown row directly beneath them, so the arithmetic is legible without doing any mental math.
// Every figure is `totals` — the SAME foldTransportTotals (lib/transport.ts) the Obligations tab's
// own summary tiles and the Transport Report read; this component computes nothing itself. One
// block per currency (never a blended CDF+USD figure).
//
// 2026-09-26 "move Driver Opening Balance into the Driver Edit form": the Edit Opening Balance
// button that used to sit in this panel is REMOVED from here — driver-level opening balances are
// now edited on the Driver Edit form instead (a separate, per-driver figure — see
// DriverOpeningBalance's own schema comment). This panel's own COMPANY-WIDE
// TransportOpeningBalance figure, its accounting and its totals are all completely unchanged;
// only its in-app edit entry point moved out of this component. TransportOpeningBalanceForm and
// saveTransportOpeningBalance still exist and still work exactly as before — nothing was deleted
// — they are simply not rendered from here any more, so `openingBalances` below feeds this
// panel's own figures only, not an edit form.
export default function TransportBalanceSummary({ totals, openingBalances, tz }: {
  totals: TransportCurrencyTotals[]; openingBalances: TransportOpeningBalanceRow[]; tz: string;
}) {
  void openingBalances;
  const now = new Date();
  const lastUpdated = `${formatLocalDate(now, tz)}, ${formatLocalTime(now, tz)}`;

  return (
    <>
      {totals.map((t) => {
        return (
          <div key={t.currency} className="card" style={{ padding: "18px 20px", marginBottom: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
              <div>
                <h3 style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>Transport Balance Summary{totals.length > 1 ? ` (${t.currency})` : ""}</h3>
                <div className="sub" style={{ fontSize: 12.5, color: "var(--muted)" }}>Opening balance + transport costs − transport payments = outstanding balance</div>
              </div>
              <div style={{ fontSize: 11.5, color: "var(--muted)", whiteSpace: "nowrap" }}>Last updated: {lastUpdated}</div>
            </div>

            <div style={{ display: "flex", alignItems: "stretch", gap: 10, flexWrap: "wrap" }}>
              <SummaryTile icon="truck" iconBg="var(--surface-2)" iconColor="var(--muted)" label="Opening Balance" sub={`(${t.currency})`} value={money(t.openingBalance, t.currency)} desc="Amount owed to transporters before current activity" />
              <Connector symbol="+" />
              <SummaryTile icon="truck" iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Transport Costs" sub="(Obligations)" value={money(t.transportCost, t.currency)} desc="Total transport costs added during this period" />
              <Connector symbol="−" />
              <SummaryTile icon="download" iconBg="var(--good-soft)" iconColor="var(--good)" label="Transport Payments" value={money(t.paid, t.currency)} desc="Total payments made to transporters" />
              <Connector symbol="=" />
              <SummaryTile icon="history" iconBg="var(--crit-soft)" iconColor="var(--crit)" label="Outstanding Balance" value={money(t.outstanding, t.currency)} valueColor={t.outstanding > 0 ? "var(--crit)" : undefined} desc="Amount still owed to transporters" />
            </div>

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12, marginTop: 16, padding: "12px 16px", background: "var(--surface-2)", borderRadius: "var(--r-sm)" }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap", fontSize: 13 }}>
                <Breakdown value={money(t.openingBalance, t.currency)} label="Opening Balance" />
                <span style={{ color: "var(--muted)" }}>+</span>
                <Breakdown value={money(t.transportCost, t.currency)} label="Transport Costs" />
                <span style={{ color: "var(--muted)" }}>−</span>
                <Breakdown value={money(t.paid, t.currency)} label="Transport Payments" />
                <span style={{ color: "var(--muted)" }}>=</span>
                <Breakdown value={money(t.outstanding, t.currency)} label="Outstanding Balance" bold color={t.outstanding > 0 ? "var(--crit)" : undefined} />
              </div>
            </div>
          </div>
        );
      })}
    </>
  );
}

function SummaryTile({ icon, iconBg, iconColor, label, sub, value, valueColor, desc }: {
  icon: "truck" | "download" | "history"; iconBg: string; iconColor: string; label: string; sub?: string; value: string; valueColor?: string; desc: string;
}) {
  return (
    <div className="card" style={{ flex: "1 1 190px", padding: "14px 16px", display: "flex", gap: 12, alignItems: "flex-start", boxShadow: "none", border: "1px solid var(--border)" }}>
      <div className="kpi-ico" style={{ width: 36, height: 36, borderRadius: 10, background: iconBg, color: iconColor, flex: "none" }}><Icon name={icon} size={17} /></div>
      <div style={{ minWidth: 0 }}>
        <div className="kpi-label" style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>{label}{sub && <span style={{ color: "var(--faint)" }}>{sub}</span>}</div>
        <div className="kpi-val" style={{ fontSize: 19, color: valueColor }}>{value}</div>
        <div style={{ fontSize: 10.5, color: "var(--muted)", marginTop: 3, lineHeight: 1.3 }}>{desc}</div>
      </div>
    </div>
  );
}

function Connector({ symbol }: { symbol: string }) {
  return <div style={{ display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, fontWeight: 700, color: "var(--faint)", flex: "0 0 auto", padding: "0 2px" }}>{symbol}</div>;
}

function Breakdown({ value, label, bold, color }: { value: string; label: string; bold?: boolean; color?: string }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "baseline", gap: 5 }}>
      <span className="num" style={{ fontWeight: bold ? 700 : 650, color }}>{value}</span>
      <span style={{ fontSize: 11, color: "var(--muted)" }}>{label}</span>
    </span>
  );
}
