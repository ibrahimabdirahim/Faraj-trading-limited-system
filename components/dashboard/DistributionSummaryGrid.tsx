import { Truck, PackageCheck, Clock, Warehouse } from "lucide-react";
import { fmt } from "@/lib/format";
import StatCard from "./StatCard";
import type { DistributionDashboardSummary } from "@/lib/distribution";

export default function DistributionSummaryGrid({ summary }: { summary: DistributionDashboardSummary }) {
  return (
    <>
      <StatCard icon={<Truck size={17} />} iconBg="var(--cdf-soft)" iconColor="var(--cdf)" label="Distributed Today">
        <div className="kpi-val num">{fmt(summary.distributedTodayQty)}<span className="unit">units</span></div>
        <div className="kpi-second"><span className="sm">sent to branches today</span></div>
      </StatCard>

      <StatCard icon={<PackageCheck size={17} />} iconBg="var(--good-soft)" iconColor="var(--good)" label="Received Today">
        <div className="kpi-val num">{fmt(summary.receivedTodayQty)}<span className="unit">units</span></div>
        <div className="kpi-second"><span className="sm">confirmed by branches today</span></div>
      </StatCard>

      <StatCard icon={<Clock size={17} />} iconBg="var(--warn-soft)" iconColor="var(--warn)" label="Pending Confirmations">
        <div className="kpi-val num">{summary.pendingConfirmationsCount}</div>
        <div className="kpi-second"><span className="sm">{summary.pendingConfirmationsCount > 0 ? "awaiting branch confirmation" : "nothing outstanding"}</span></div>
      </StatCard>

      <StatCard icon={<Warehouse size={17} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Warehouse Stock">
        <div className="kpi-val num">{fmt(summary.warehouseStockTotal)}<span className="unit">units</span></div>
        <div className="kpi-second"><span className="sm">available across all warehouses</span></div>
      </StatCard>
    </>
  );
}
