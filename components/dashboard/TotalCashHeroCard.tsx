import { Coins, Wallet } from "lucide-react";
import { fmt } from "@/lib/format";
import DualCurrencyStat from "./DualCurrencyStat";

export default function TotalCashHeroCard({
  todayCdf, todayUsd, overallCdf, overallUsd,
}: {
  todayCdf: number; todayUsd: number; overallCdf: number; overallUsd: number;
}) {
  return (
    <>
      <DualCurrencyStat
        icon={<Coins size={17} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Cash Collected Today"
        cdf={fmt(todayCdf)} usd={`$${fmt(todayUsd)}`}
      />

      {/* This figure is purely a sum of approved Daily Report revenue — it only ever grows as
          new reports are submitted, and is never reduced by expenses or supplier payments
          (see getOverallCashCollected in lib/metrics.ts). Shown here so it can be visually
          compared against Available Cash, which *does* fall as money goes out. */}
      <DualCurrencyStat
        icon={<Wallet size={17} />} iconBg="var(--cdf-soft)" iconColor="var(--cdf)" label="Total Collected · All Time"
        cdf={fmt(overallCdf)} usd={`$${fmt(overallUsd)}`}
      />
    </>
  );
}
