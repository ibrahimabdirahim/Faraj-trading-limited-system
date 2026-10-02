import Icon from "@/components/shared/Icon";
import { money } from "@/lib/format";
import type { Section, BranchManagerKpis } from "@/lib/branchManagerDashboard";
import { WidgetError } from "./WidgetErrorBoundary";

// Current Balance — CDF and USD as two separate cards (2026-10-02 "Branch Manager mobile UI
// redesign"). Both figures are the loader's own `kpis.balanceCdf` / `kpis.balanceUsd`, i.e. the
// canonical branch balance (getBranchesWithGoodsBalances → foldBranchGoodsBalance, see
// lib/branchManagerDashboard.ts) — the same number Admin sees for this branch. Shown signed, as
// stored: no Math.abs, no rounding beyond display formatting, no second computation. The sign's
// meaning follows lib/accountSigns.ts (branch positive = the branch owes Head Office).
function meaning(n: number): string {
  if (n > 0) return "Branch owes Head Office";
  if (n < 0) return "Head Office owes branch";
  return "Settled";
}

function BalanceCard({ currency, value }: { currency: "CDF" | "USD"; value: number }) {
  return (
    <div className={`card bm-balance ${value < 0 ? "is-neg" : value > 0 ? "is-pos" : ""}`}>
      <div className="bm-balance-label"><Icon name="coins" size={14} /> Current Balance ({currency})</div>
      <div className="bm-balance-val num">{money(value, currency)}</div>
      <div className="bm-balance-sub">{meaning(value)}</div>
    </div>
  );
}

export default function BranchBalanceCards({ kpis }: { kpis: Section<BranchManagerKpis> }) {
  if (!kpis.ok) return <div className="bm-balance-row"><WidgetError /></div>;
  return (
    <div className="bm-balance-row">
      <BalanceCard currency="CDF" value={kpis.data.balanceCdf} />
      <BalanceCard currency="USD" value={kpis.data.balanceUsd} />
    </div>
  );
}
