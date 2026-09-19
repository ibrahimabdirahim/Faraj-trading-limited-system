import {
  getBranchMetrics, getBranchesWithGoodsBalances, getBranchComparison, getBranchGoodsOutstandingTrend,
  resolveDateRange,
} from "@/lib/metrics";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { fmt } from "@/lib/format";
import { withPerf } from "@/lib/perfMonitor";
import { getConfiguredTimezone } from "@/lib/timezone";
import Icon from "@/components/shared/Icon";
import ValuationForm from "@/components/branches/ValuationForm";
import NewReportButton from "@/components/daily-reports/NewReportButton";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import SummaryCard from "@/components/shared/SummaryCard";
import BranchAccountsTabs from "@/components/branches/accounts/BranchAccountsTabs";
import BranchOutstandingTrendChart from "@/components/branches/BranchOutstandingTrendChart";
import BranchOutstandingByCurrencyPanel from "@/components/branches/BranchOutstandingByCurrencyPanel";
import BranchRiskPanel, { type RiskGroup } from "@/components/branches/BranchRiskPanel";
import BranchPerformanceOverviewTable, { type BranchOverviewRow } from "@/components/branches/BranchPerformanceOverviewTable";

export const dynamic = "force-dynamic";

// Score >= 85 / >= 65 / below are the EXACT same thresholds getBranchMetrics already uses for
// its "Excellent / Healthy / At risk" health ring — just relabeled Low/Medium/High here, not a
// second risk calculation.
function riskLevel(score: number): "High" | "Medium" | "Low" {
  return score >= 85 ? "Low" : score >= 65 ? "Medium" : "High";
}

export default async function BranchesPage() {
  const { user, allowed } = await checkPageAccess("branches", "view");
  if (!allowed) return <AccessDenied module="Branches" />;
  const [canCreateValuation, canCreateReport, tz] = await Promise.all([
    hasPermission(user.id, "inventory", "create"),
    hasPermission(user.id, "daily-reports", "create"),
    getConfiguredTimezone(),
  ]);

  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const branchIds = access.allBranches ? undefined : access.branchIds;
  const today = resolveDateRange("today", tz);

  const [metrics, goodsBalances, comparison, trend] = await withPerf("navigation:branches", () => Promise.all([
    getBranchMetrics(branchIds),
    getBranchesWithGoodsBalances(branchIds),
    getBranchComparison(today.from, today.to, branchIds),
    getBranchGoodsOutstandingTrend(branchIds),
  ]));

  const goodsBalanceById = new Map(goodsBalances.map((b) => [b.id, b]));
  const trendById = new Map(comparison.map((c) => [c.id, c.trendPct]));

  const rows: BranchOverviewRow[] = metrics.map((m) => {
    const gb = goodsBalanceById.get(m.id);
    return {
      id: m.id, name: m.name, color: m.color, manager: m.manager, rank: m.rank,
      cashCdf: m.cashCdf, cashUsd: m.cashUsd,
      balanceCdf: gb?.balanceCdf ?? 0, balanceUsd: gb?.balanceUsd ?? 0,
      lastReport: m.lastReport,
      trendPct: trendById.get(m.id) ?? 0,
      riskLevel: riskLevel(m.score),
    };
  });

  const totalOutstandingCdf = goodsBalances.reduce((a, b) => a + b.balanceCdf, 0);
  const totalOutstandingUsd = goodsBalances.reduce((a, b) => a + b.balanceUsd, 0);
  const todaysCollectionsCdf = metrics.reduce((a, m) => a + m.cashCdf, 0);

  const riskGroups: RiskGroup[] = (["High", "Medium", "Low"] as const).map((level) => {
    const inGroup = rows.filter((r) => r.riskLevel === level);
    return { level, count: inGroup.length, branchNames: inGroup.map((r) => r.name) };
  });
  const attentionCount = riskGroups.find((g) => g.level === "High")?.count ?? 0;

  return (
    <>
      <PageHeader
        title="Branches"
        subtitle={`${metrics.length} active locations · Overall branch performance`}
        actions={<>{canCreateValuation && <ValuationForm branches={metrics.map((m) => ({ id: m.id, name: m.name }))} tz={tz} />}{canCreateReport && <NewReportButton />}</>}
      />
      <BranchAccountsTabs />

      <div className="kpi-grid-v2 dash" style={{ marginBottom: 12 }}>
        <SummaryCard icon={<Icon name="building" size={15} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Total Branches" compact>
          <div className="kpi-val num">{metrics.length}</div>
          <div className="kpi-second"><span className="sm">Active locations</span></div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="coins" size={15} />} iconBg="var(--cdf-soft)" iconColor="var(--cdf)" label="Total Outstanding — CDF" compact>
          <div className="kpi-val num" style={{ color: totalOutstandingCdf < 0 ? "var(--crit)" : undefined }}>{fmt(totalOutstandingCdf)}</div>
          <div className="kpi-second"><span className="sm">Across all branches</span></div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="finance" size={15} />} iconBg="var(--usd-soft)" iconColor="var(--usd)" label="Total Outstanding — USD" compact>
          <div className="kpi-val num" style={{ color: totalOutstandingUsd < 0 ? "var(--crit)" : undefined }}>${fmt(totalOutstandingUsd, 2)}</div>
          <div className="kpi-second"><span className="sm">Across all branches</span></div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="alert" size={15} />} iconBg="var(--crit-soft)" iconColor="var(--crit)" label="Requiring Attention" compact>
          <div className="kpi-val num">{attentionCount}</div>
          <div className="kpi-second"><span className="sm">High-risk branches</span></div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="trophy" size={15} />} iconBg="var(--good-soft)" iconColor="var(--good)" label="Today's Collections" compact>
          <div className="kpi-val num">{fmt(todaysCollectionsCdf)}</div>
          <div className="kpi-second"><span className="sm">CDF collected</span></div>
        </SummaryCard>
      </div>

      <div className="branch-ov-panels" style={{ marginBottom: 12 }}>
        <BranchOutstandingTrendChart series={trend} />
        <BranchOutstandingByCurrencyPanel cdf={totalOutstandingCdf} usd={totalOutstandingUsd} />
        <BranchRiskPanel groups={riskGroups} />
      </div>

      <BranchPerformanceOverviewTable rows={rows} canViewDetail />
    </>
  );
}
