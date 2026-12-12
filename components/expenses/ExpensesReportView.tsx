import Link from "next/link";
import { fmtDate } from "@/lib/format";
import type { ExpenseStatementSection, ExpenseStatementExclusions, ExpenseStatementUnified } from "@/lib/expensesReport";
import StatementPaper, { statementAmount, statementClosing, type StatementPaperSection } from "@/components/shared/StatementPaper";

type Section = ExpenseStatementSection;
type Line = Section["lines"][number];

// An amount the statement cannot express in its own currency (recorded in the other one, with no
// saved rate and no Finance rate on its date): the Expense cell says so — an amount of the other
// currency is never shown as a figure here. The original is listed under the statement.
const noRateText = (l: Line) => (l.original ? "Missing exchange rate" : "—");
const originalText = (amount: number, currency: "CDF" | "USD") => `${statementAmount(amount, currency)} ${currency}`;

// The company statement in the shared paper's shape: BBF opens it, the running figure is the
// balance, the closing figure the current balance. A relabelling — no arithmetic.
const paperSection = (s: Section, from: string): StatementPaperSection => ({
  currency: s.currency, opening: { date: from, label: "BBF", running: s.broughtForward },
  lines: s.lines.map((l) => ({ id: l.id, date: l.date, description: l.description, amount: l.expense ?? 0, ...(l.expense === null ? { amountText: noRateText(l) } : {}), running: l.balance })),
  closing: s.currentBalance,
});

const closingText = (n: number, currency: "CDF" | "USD") => statementClosing({ closing: n, currency });

// The same statement as a flat table for CSV / Excel / PDF: BBF, the lines, then "Current bal".
// Expense = the transaction's amount, Balance = the running balance after it — the two columns are
// never two currencies. One currency (`sections[0]`): the four statement columns, every
// transaction expressed in that currency. "CDF & USD" (`unified`): still ONE table, each
// transaction once, with an Expense and a Balance column per currency — never a combined figure.
// `formatted` (the PDF) writes the figures exactly as the paper shows them ("23,000",
// "24,500.00 FC"); CSV / Excel keep plain numbers so the cells stay usable in a spreadsheet.
export function expenseStatementExport(sections: Section[], from: string, formatted = false, unified: ExpenseStatementUnified | null = null, exclusions?: ExpenseStatementExclusions) {
  if (unified) {
    const n = (v: number, cur: "CDF" | "USD") => (formatted ? statementAmount(v, cur) : v);
    const rows: (string | number)[][] = [
      [fmtDate(from), "BBF", "", "", n(unified.broughtForward.CDF, "CDF"), n(unified.broughtForward.USD, "USD")],
      ...unified.lines.map((l) => [fmtDate(l.date), l.description, l.currency === "CDF" ? n(l.expense, "CDF") : "", l.currency === "USD" ? n(l.expense, "USD") : "", n(l.balance.CDF, "CDF"), n(l.balance.USD, "USD")]),
      ["", "Current bal", "", "", formatted ? closingText(unified.currentBalance.CDF, "CDF") : unified.currentBalance.CDF, formatted ? closingText(unified.currentBalance.USD, "USD") : unified.currentBalance.USD],
    ];
    return { columns: ["Date", "Description", "Expense (CDF)", "Expense (USD)", "Balance (CDF)", "Balance (USD)"], rows, columnAlign: ["left", "left", "right", "right", "right", "right"] as ("left" | "right")[] };
  }
  const s = sections[0];
  // Everything left out for want of a rate is listed in the file too, in the Description column, so no export can read as complete when it is not.
  const missing = (exclusions?.unconverted?.items ?? []).map((m) => [fmtDate(m.date), `NOT INCLUDED — missing exchange rate: ${m.ref}, ${originalText(m.amount, m.currency)}`, "", ""]);
  const rows: (string | number)[][] = [
    [fmtDate(from), "BBF", "", formatted ? statementAmount(s.broughtForward, s.currency) : s.broughtForward],
    ...s.lines.map((l) => [fmtDate(l.date), l.description, l.expense === null ? noRateText(l) : formatted ? statementAmount(l.expense, s.currency) : l.expense, formatted ? statementAmount(l.balance, s.currency) : l.balance]),
    ...missing,
    ["", "Current bal", "", formatted ? closingText(s.currentBalance, s.currency) : s.currentBalance],
  ];
  return { columns: ["Date", "Description", "Expense", "Balance"], rows, columnAlign: ["left", "left", "right", "right"] as ("left" | "right")[] };
}

const STATUS_WORDS: Record<string, string> = { draft: "draft", submitted: "awaiting approval", rejected: "rejected", cancelled: "cancelled" };

// What the statement could not include, and why — so a missing figure explains itself. The status
// note is screen guidance (.no-print); the missing-rate list is part of the document and prints with
// it, because the balance above is incomplete without it.
function ExclusionNote({ x, currency }: { x: ExpenseStatementExclusions; currency?: string }) {
  const u = x.unconverted;
  return (
    <>
      {u && (
        <div className="exr-note" role="note" data-testid="missing-rates">
          <p><b>Missing exchange rate — {u.items.length} {u.items.length === 1 ? "amount is" : "amounts are"} NOT included in the {currency ?? ""} figures above.</b> No rate is saved on {u.items.length === 1 ? "it" : "them"} and Finance had no exchange rate on the date. No rate is assumed.</p>
          <div className="table-wrap">
            <table className="exr-statement">
              <thead><tr><th>Date</th><th>Record</th><th className="num">Original amount</th></tr></thead>
              <tbody>{u.items.map((m) => <tr key={`${m.kind}-${m.ref}-${m.date}`}><td>{fmtDate(m.date)}</td><td>{m.ref}</td><td className="num">{originalText(m.amount, m.currency)}</td></tr>)}</tbody>
              <tfoot>{(["CDF", "USD"] as const).filter((c) => u.items.some((m) => m.currency === c)).map((c) => <tr key={c}><td colSpan={2}>Total not included ({c})</td><td className="num">{originalText(u.items.filter((m) => m.currency === c).reduce((a, m) => a + m.amount, 0), c)}</td></tr>)}</tfoot>
            </table>
          </div>
          <p className="no-print"><Link href="/finance">Check the Finance exchange-rate history →</Link></p>
        </div>
      )}
      {!!x.financeRated && <p className="exr-note">{x.financeRated} {x.financeRated === 1 ? "amount has" : "amounts have"} no saved rate and {x.financeRated === 1 ? "is" : "are"} converted at the Finance exchange rate in force on {x.financeRated === 1 ? "its" : "their"} date.</p>}
      {x.notApproved.length > 0 && <p className="exr-note no-print" role="note">Recorded in this period but not listed: {x.notApproved.map((n) => `${n.count} ${STATUS_WORDS[n.status] ?? n.status}`).join(", ")} — only approved expenses move the balance.</p>}
    </>
  );
}

// "CDF & USD": ONE table, each transaction once. An expense fills the Expense cell of the
// currency it was recorded in and moves that currency's balance; the other balance is carried
// forward. Two closing lines — the balances are never added together.
function UnifiedTable({ u, from }: { u: ExpenseStatementUnified; from: string }) {
  return (
    <section className="exr-section" aria-label="CDF and USD statement">
      <div className="table-wrap">
        <table className="exr-statement exr-statement-dual">
          <thead><tr><th>Date</th><th>Description</th><th className="num">Expense (CDF)</th><th className="num">Expense (USD)</th><th className="num">Balance (CDF)</th><th className="num">Balance (USD)</th></tr></thead>
          <tbody>
            <tr className="exr-bbf"><td>{fmtDate(from)}</td><td>BBF</td><td className="num">—</td><td className="num">—</td><td className="num">{statementAmount(u.broughtForward.CDF, "CDF")}</td><td className="num">{statementAmount(u.broughtForward.USD, "USD")}</td></tr>
            {u.lines.map((l) => (
              <tr key={l.id}><td>{fmtDate(l.date)}</td><td>{l.description}</td>
                <td className="num">{l.currency === "CDF" ? statementAmount(l.expense, "CDF") : ""}</td><td className="num">{l.currency === "USD" ? statementAmount(l.expense, "USD") : ""}</td>
                <td className="num">{statementAmount(l.balance.CDF, "CDF")}</td><td className="num">{statementAmount(l.balance.USD, "USD")}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="exr-current"><span>Current bal (CDF)</span><b>{closingText(u.currentBalance.CDF, "CDF")}</b></div>
      <div className="exr-current exr-current-next"><span>Current bal (USD)</span><b>{closingText(u.currentBalance.USD, "USD")}</b></div>
    </section>
  );
}

// Finance → Expenses → Expenses Report on the shared statement paper (components/shared/
// StatementPaper.tsx): header (category / date / currency — no branch: this is the company
// statement), then ONE table: the BBF line, every approved expense with the running balance, and
// the current balance. Every figure arrives computed (lib/expensesReport.ts); this component only
// names the columns. Server component.
export default function ExpensesReportView({ sections, unified, exclusions, from, categoryName, currencyLabel, dateLabel, companyName }: {
  sections: ExpenseStatementSection[]; unified?: ExpenseStatementUnified | null; exclusions?: ExpenseStatementExclusions; from: string; categoryName: string; currencyLabel: string; dateLabel: string; companyName: string;
}) {
  return (
    <StatementPaper
      companyName={companyName} title="Expense report"
      meta={[{ label: "Expense category", value: categoryName }, { label: "Date", value: dateLabel }, { label: "Currency", value: currencyLabel }]}
      sections={unified ? [] : sections.slice(0, 1).map((s) => paperSection(s, from))}
      amountLabel="Expense" runningLabel="Balance" closingLabel="Current bal" plainColumnHeads
    >
      {unified && <UnifiedTable u={unified} from={from} />}
      {exclusions && <ExclusionNote x={exclusions} currency={unified ? undefined : sections[0]?.currency} />}
    </StatementPaper>
  );
}
