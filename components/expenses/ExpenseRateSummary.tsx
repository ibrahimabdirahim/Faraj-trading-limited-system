import Link from "next/link";
import { fmt, fmtDate } from "@/lib/format";
import type { ExpenseConversion } from "@/lib/expenseCurrency";

// One expense's rate on its details page and printed voucher: the original amount, the saved rate, where the rate came from and the equivalent in the
// other currency — or a clear Missing Exchange Rate warning. Display only; `conversion` comes from the one service (lib/expenseCurrency.ts).
export default function ExpenseRateSummary({ conversion: c, savedRate, print = false }: { conversion: ExpenseConversion; savedRate: number | null; print?: boolean }) {
  const amount = (n: number, cur: "CDF" | "USD") => `${fmt(n, cur === "USD" ? 2 : 0)} ${cur}`;
  const source = c.source === "saved" ? "Saved Rate" : c.source === "finance-historical" ? `Finance Historical Rate (in force since ${fmtDate(c.financeRateDay!)})` : "Missing Rate";
  return (
    <div style={{ marginTop: print ? 0 : 14, fontSize: 12.5 }} data-testid="expense-rate-summary">
      <div><b>Original amount:</b> {amount(c.originalAmount, c.originalCurrency)} · <b>Saved rate:</b> {savedRate ? `1 USD = ${fmt(savedRate)} CDF` : "none"}</div>
      {c.value === null ? (
        <div style={{ color: "var(--crit, #b91c1c)", fontWeight: 650, marginTop: 4 }} role="alert">
          Missing exchange rate — no rate is saved on this expense and Finance had no exchange rate on {fmtDate(c.date)}, so there is no {c.target} equivalent.
          {!print && <> <Link href="/finance">Check the Finance exchange-rate history</Link></>}
        </div>
      ) : (
        <div style={{ marginTop: 4 }}><b>{c.target} equivalent:</b> {amount(c.value, c.target)} · <b>Rate source:</b> {source}{c.source === "finance-historical" && <> · 1 USD = {fmt(c.rate!)} CDF</>}</div>
      )}
    </div>
  );
}
