import { PiggyBank } from "lucide-react";
import { fmt } from "@/lib/format";
import DualCurrencyStat from "./DualCurrencyStat";

// Available Cash — the company's current spendable cash, a single running balance (NOT a
// "today" figure — it carries forward every day). Equals Overall Cash Collected minus every
// approved Supplier Payment and approved Expense ever recorded (see lib/metrics.ts
// getAvailableCash, the one canonical source for this number). Deliberately never subtracted
// from Overall Cash Collected itself — that figure must always stay a pure "money received" number.
export default function AvailableCashCard({
  cdf, usd,
}: {
  cdf: number; usd: number;
}) {
  return (
    <DualCurrencyStat
      icon={<PiggyBank size={17} />} iconBg="var(--good-soft)" iconColor="var(--good)" label="Available Cash"
      cdf={`${cdf < 0 ? "-" : ""}${fmt(Math.abs(cdf))}`}
      usd={`${usd < 0 ? "-$" : "$"}${fmt(Math.abs(usd))}`}
      cdfNegative={cdf < 0} usdNegative={usd < 0}
    />
  );
}
