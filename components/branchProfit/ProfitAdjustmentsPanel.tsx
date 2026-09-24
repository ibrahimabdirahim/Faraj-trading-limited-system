"use client";
import { useMemo, useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmt, todayInZone } from "@/lib/format";
import { MONTH_NAMES } from "@/lib/branchPerformanceReport";
import type { ProfitAdjustmentBatchRow } from "@/lib/branchProfitAdjustment";
import { summarizeProfitAdjustments, type CurrencyPair } from "@/lib/profitAdjustmentMath";
import ProfitAdjustmentForm from "./ProfitAdjustmentForm";
import ProfitAdjustmentHistory from "./ProfitAdjustmentHistory";

type Branch = { id: string; name: string };

function PairCard({ icon, accent, label, pair, sub }: { icon: string; accent: string; label: string; pair: CurrencyPair; sub?: string }) {
  const color = (n: number) => (n < 0 ? "var(--crit)" : undefined);
  return (
    <div className="report-kpi-card">
      <span className="report-kpi-ico" style={{ background: `color-mix(in srgb, ${accent} 16%, transparent)`, color: accent }}><Icon name={icon} size={16} /></span>
      <div className="report-kpi-body">
        <div className="report-kpi-label">{label}</div>
        <div className="report-kpi-value" style={{ color: color(pair.cdf) }}>{pair.cdf > 0 ? "+" : ""}{fmt(pair.cdf)} <span style={{ fontSize: 10.5, fontWeight: 600 }}>CDF</span></div>
        <div className="report-kpi-sub" style={{ color: color(pair.usd) }}>{pair.usd > 0 ? "+" : ""}{fmt(pair.usd)} <span style={{ fontWeight: 600 }}>USD</span>{sub ? ` · ${sub}` : ""}</div>
      </div>
    </div>
  );
}

// The "Profit Adjustments" tab: what management adjustments exist for one reporting month —
// summary cards (net, branches adjusted, deductions, additions — all via the one canonical
// summarizeProfitAdjustments), the Apply Deduction / Add Adjustment actions, and that month's
// recent submissions. All figures come from the same server-loaded adjustment rows the table's
// own calculation uses; nothing is recomputed differently here.
export default function ProfitAdjustmentsPanel({ batches, branches, canCreate, canEdit, canDelete, tz }: {
  batches: ProfitAdjustmentBatchRow[]; branches: Branch[]; canCreate: boolean; canEdit: boolean; canDelete: boolean; tz: string;
}) {
  const [y0, m0] = todayInZone(tz).split("-").map(Number);
  const [month, setMonth] = useState(m0);
  const [year, setYear] = useState(y0);
  const years = Array.from({ length: 6 }, (_, i) => y0 - 4 + i);
  const monthBatches = useMemo(() => batches.filter((b) => b.month === month && b.year === year), [batches, month, year]);
  const summary = useMemo(() => summarizeProfitAdjustments(monthBatches.flatMap((b) => b.lines.map((l) => ({ amount: l.amount, currency: l.currency, branchId: l.branchId })))), [monthBatches]);

  return (
    <>
      <div className="card" style={{ padding: 14, marginBottom: 14 }}>
        <div className="card-head" style={{ padding: 0, marginBottom: 10, flexWrap: "wrap" }}>
          <div><h3 style={{ fontSize: 14 }}>Profit Adjustments</h3><div className="sub">Management adjustments applied to monthly branch profit without changing operational accounting.</div></div>
          <div style={{ display: "flex", gap: 8, marginLeft: "auto", alignItems: "center", flexWrap: "wrap" }}>
            <select className="field" style={{ width: "auto" }} value={month} onChange={(e) => setMonth(Number(e.target.value))} aria-label="Month">
              {MONTH_NAMES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
            </select>
            <select className="field" style={{ width: "auto" }} value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">
              {years.map((yy) => <option key={yy} value={yy}>{yy}</option>)}
            </select>
            {canCreate && <ProfitAdjustmentForm branches={branches} tz={tz} label="Apply Deduction" icon="trendDown" primary initialType="deduction" initialMonth={month} initialYear={year} />}
            {canCreate && <ProfitAdjustmentForm branches={branches} tz={tz} label="Add Adjustment" icon="plus" initialType="addition" initialMonth={month} initialYear={year} />}
          </div>
        </div>
        <div className="report-kpi-grid" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))" }}>
          <PairCard icon="transfer" accent="var(--brand)" label={`Total Adjustments — ${MONTH_NAMES[month - 1].slice(0, 3)} ${year}`} pair={summary.net} sub={`${summary.count} line${summary.count === 1 ? "" : "s"}`} />
          <div className="report-kpi-card">
            <span className="report-kpi-ico" style={{ background: "color-mix(in srgb, var(--info) 16%, transparent)", color: "var(--info)" }}><Icon name="branch" size={16} /></span>
            <div className="report-kpi-body"><div className="report-kpi-label">Branches Adjusted</div><div className="report-kpi-value">{summary.branchesAdjusted} <span style={{ fontSize: 10.5, fontWeight: 600 }}>of {branches.length}</span></div><div className="report-kpi-sub">{monthBatches.length} submission{monthBatches.length === 1 ? "" : "s"}</div></div>
          </div>
          <PairCard icon="trendDown" accent="var(--crit)" label="Total Deductions" pair={summary.deductions} />
          <PairCard icon="trendUp" accent="var(--good)" label="Total Additions" pair={summary.additions} />
        </div>
      </div>
      <ProfitAdjustmentHistory batches={monthBatches} branches={branches} canEdit={canEdit} canDelete={canDelete} tz={tz} title={`Recent Profit Adjustments — ${MONTH_NAMES[month - 1]} ${year}`} />
    </>
  );
}
