import { ClipboardList, Receipt, PackageCheck, HandCoins } from "lucide-react";
import { fmt, MASKED_AMOUNT } from "@/lib/format";
import StatCard from "./StatCard";

export default function TodaySummaryGrid({
  submitted, totalBranches, totals, expenseCount, productsReceived, supplierPayments, canViewFinance, canViewSuppliers,
}: {
  submitted: number; totalBranches: number;
  totals: { cashCdf: number; cashUsd: number; expCdf: number; expUsd: number; profitCdf: number };
  expenseCount: number;
  productsReceived: { totalQty: number; productCount: number; deliveries: number };
  supplierPayments: { cdf: number; usd: number };
  canViewFinance: boolean; canViewSuppliers: boolean;
}) {
  const pending = Math.max(0, totalBranches - submitted);

  return (
    <>
      <StatCard icon={<ClipboardList size={17} />} iconBg="var(--warn-soft)" iconColor="var(--warn)" label="Pending Reports">
        <div className="kpi-val num">{pending}</div>
        <div className="kpi-second"><span className="sm">{pending > 0 ? "awaiting submission" : "nothing outstanding"}</span></div>
      </StatCard>

      <StatCard icon={<Receipt size={17} />} iconBg="var(--crit-soft)" iconColor="var(--crit)" label="Today's Expenses">
        {canViewFinance ? (
          <>
            <div className="kpi-val num">{fmt(totals.expCdf)}<span className="unit">CDF</span></div>
            <div className="kpi-second"><span className="sm">${fmt(totals.expUsd)} USD · {expenseCount} expense{expenseCount === 1 ? "" : "s"} recorded</span></div>
          </>
        ) : (
          <div className="kpi-val num">{MASKED_AMOUNT}</div>
        )}
      </StatCard>

      <StatCard icon={<HandCoins size={17} />} iconBg="var(--cdf-soft)" iconColor="var(--cdf)" label="Today's Supplier Payments">
        {canViewSuppliers ? (
          <>
            <div className="kpi-val num">{fmt(supplierPayments.cdf)}<span className="unit">CDF</span></div>
            <div className="kpi-second"><span className="sm">${fmt(supplierPayments.usd)} USD approved today</span></div>
          </>
        ) : (
          <div className="kpi-val num">{MASKED_AMOUNT}</div>
        )}
      </StatCard>

      <StatCard icon={<PackageCheck size={17} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Goods Received Today">
        <div className="kpi-val num">{fmt(productsReceived.totalQty)}<span className="unit">units</span></div>
        <div className="kpi-second"><span className="sm">{productsReceived.productCount} product{productsReceived.productCount === 1 ? "" : "s"} · {productsReceived.deliveries} deliver{productsReceived.deliveries === 1 ? "y" : "ies"}</span></div>
      </StatCard>
    </>
  );
}
