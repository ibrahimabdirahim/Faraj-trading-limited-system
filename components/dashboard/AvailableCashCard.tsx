import { PiggyBank } from "lucide-react";
import { fmt, MASKED_AMOUNT } from "@/lib/format";
import DualCurrencyStat from "./DualCurrencyStat";

// Available Cash — the company's current spendable cash, a single running balance (NOT a
// "today" figure — it carries forward every day). Equals Overall Cash Collected minus every
// approved Supplier Payment and approved Expense ever recorded (see lib/metrics.ts
// getAvailableCash, the one canonical source for this number). Deliberately never subtracted
// from Overall Cash Collected itself — that figure must always stay a pure "money received" number.
export default function AvailableCashCard({
  cdf, usd, masked,
}: {
  cdf: number; usd: number; masked?: boolean;
}) {
  return (
    <DualCurrencyStat
      icon={<PiggyBank size={17} />} iconBg="var(--good-soft)" iconColor="var(--good)" label="Available Cash"
      cdf={masked ? MASKED_AMOUNT : `${cdf < 0 ? "-" : ""}${fmt(Math.abs(cdf))}`}
      usd={masked ? MASKED_AMOUNT : `${usd < 0 ? "-$" : "$"}${fmt(Math.abs(usd))}`}
      cdfNegative={!masked && cdf < 0} usdNegative={!masked && usd < 0}
    />
  );
}
