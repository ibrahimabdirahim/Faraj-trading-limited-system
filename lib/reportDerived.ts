// Pure, presentation-layer derivations from already-centralized report figures — never a new
// calculation of revenue/profit/expenses themselves (those stay in lib/metrics.ts's
// getBranchComparison, the single source), only arithmetic ON numbers that function already
// returns. Deliberately NOT added as a column to any ReportTable (see branchTable in
// lib/reports.ts) — this keeps exported PDF/Excel/CSV byte-identical to what they were before
// the Reports Center redesign; margin is a preview-only, on-screen figure.
export function profitMarginPct(revenueCdf: number, profitCdf: number): number {
  return revenueCdf > 0 ? (profitCdf / revenueCdf) * 100 : 0;
}
