import { Receipt, CalendarDays, Clock, Wallet } from "lucide-react";
import { fmt } from "@/lib/format";
import StatCard from "./StatCard";
import type { ExpenseManagementDashboardSummary } from "@/lib/expenses";

export default function ExpenseManagementSummaryGrid({
  summary, availableCashCdf, availableCashUsd,
}: {
  summary: ExpenseManagementDashboardSummary; availableCashCdf: number; availableCashUsd: number;
}) {
  return (
    <>
      <StatCard icon={<Receipt size={17} />} iconBg="var(--crit-soft)" iconColor="var(--crit)" label="Expenses Today">
        <div className="kpi-val num">{fmt(summary.todayCdf)}<span className="unit">CDF</span></div>
        <div className="kpi-second"><span className="sm">${fmt(summary.todayUsd)} USD</span></div>
      </StatCard>

      <StatCard icon={<CalendarDays size={17} />} iconBg="var(--warn-soft)" iconColor="var(--warn)" label="Expenses This Month">
        <div className="kpi-val num">{fmt(summary.monthCdf)}<span className="unit">CDF</span></div>
        <div className="kpi-second"><span className="sm">${fmt(summary.monthUsd)} USD</span></div>
      </StatCard>

      <StatCard icon={<Clock size={17} />} iconBg="var(--cdf-soft)" iconColor="var(--cdf)" label="Pending Approvals">
        <div className="kpi-val num">{summary.pendingApprovalCount}</div>
        <div className="kpi-second"><span className="sm">{summary.pendingApprovalCount > 0 ? "awaiting a decision" : "nothing outstanding"}</span></div>
      </StatCard>

      <StatCard icon={<Wallet size={17} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Remaining Available Cash">
        <div className="kpi-val num">{fmt(availableCashCdf)}<span className="unit">CDF</span></div>
        <div className="kpi-second"><span className="sm">${fmt(availableCashUsd)} USD</span></div>
      </StatCard>
    </>
  );
}
