import { fmtDate } from "@/lib/format";
import type { ExpenseStatementSection, ExpenseStatementExclusions } from "@/lib/expensesReport";
import StatementPaper, { statementAmount, statementClosing, type StatementPaperSection } from "@/components/shared/StatementPaper";

// The company statement in the shared paper's shape: BBF opens it, the running figure is the
// balance, the closing figure the canonical current balance. A relabelling — no arithmetic.
const paperSection = (s: ExpenseStatementSection, from: string): StatementPaperSection => ({
  currency: s.currency, opening: { date: from, label: "BBF", running: s.broughtForward },
  lines: s.lines.map((l) => ({ id: l.id, date: l.date, description: l.description, amount: l.expense, running: l.balance })),
  closing: s.currentBalance,
});

// The same statement as a flat table for CSV / Excel / PDF: BBF, the lines, then "Current bal".
// One currency = the four statement columns; two currencies = the two statements one after the
// other with a Currency column, each keeping its own balance (never a combined figure).
// `formatted` (the PDF) writes the figures exactly as the paper shows them ("23,000",
// "24,500.00 FC"); CSV / Excel keep plain numbers so the cells stay usable in a spreadsheet.
export function expenseStatementExport(sections: ExpenseStatementSection[], from: string, formatted = false) {
  const single = sections.length === 1 ? sections[0] : null;
  const columns = single ? ["Date", "Description", `Expense (${single.currency})`, `Balance (${single.currency})`] : ["Date", "Description", "Currency", "Expense", "Balance"];
  const cur = (s: ExpenseStatementSection) => (single ? [] : [s.currency]);
  const rows: (string | number)[][] = sections.flatMap((s) => [
    [fmtDate(from), "BBF", ...cur(s), "", formatted ? statementAmount(s.broughtForward, s.currency) : s.broughtForward],
    ...s.lines.map((l) => [fmtDate(l.date), l.description, ...cur(s), ...(formatted ? [statementAmount(l.expense, s.currency), statementAmount(l.balance, s.currency)] : [l.expense, l.balance])]),
    ["", "Current bal", ...cur(s), "", formatted ? statementClosing({ closing: s.currentBalance, currency: s.currency }) : s.currentBalance],
  ]);
  const columnAlign: ("left" | "right")[] = single ? ["left", "left", "right", "right"] : ["left", "left", "left", "right", "right"];
  return { columns, rows, columnAlign };
}

const STATUS_WORDS: Record<string, string> = { draft: "draft", submitted: "awaiting approval", rejected: "rejected", cancelled: "cancelled" };

// Records of this category / branch / period that are NOT statement lines, and why — so a
// statement that shows only its BBF line explains itself. Screen only (.no-print): it is guidance
// about the filters, not part of the accounting document.
function ExclusionNote({ x }: { x: ExpenseStatementExclusions }) {
  const parts: string[] = [];
  if (x.notApproved.length > 0) parts.push(`${x.notApproved.map((n) => `${n.count} ${STATUS_WORDS[n.status] ?? n.status}`).join(", ")} — only approved expenses move the balance`);
  if (x.otherCurrency) parts.push(`${x.otherCurrency.count} approved in ${x.otherCurrency.currency} — choose ${x.otherCurrency.currency} or "CDF & USD" to see them`);
  if (parts.length === 0) return null;
  return <p className="exr-note no-print" role="note">Recorded in this period but not listed: {parts.join(" · ")}.</p>;
}

// Finance → Expenses → Expenses Report on the shared statement paper (components/shared/
// StatementPaper.tsx): header (category / date / currency — no branch: this is the company statement), then per currency the BBF line (the
// balance brought forward to the statement's first day), the approved expenses with their running
// balance, and the current balance. Every figure arrives computed (lib/expensesReport.ts); this
// component only names the columns. Server component.
export default function ExpensesReportView({ sections, exclusions, from, categoryName, currencyLabel, dateLabel, companyName }: {
  sections: ExpenseStatementSection[]; exclusions?: ExpenseStatementExclusions; from: string; categoryName: string; currencyLabel: string; dateLabel: string; companyName: string;
}) {
  return (
    <StatementPaper
      companyName={companyName} title="Expense report"
      meta={[{ label: "Expense category", value: categoryName }, { label: "Date", value: dateLabel }, { label: "Currency", value: currencyLabel }]}
      sections={sections.map((s) => paperSection(s, from))}
      amountLabel="Expense" runningLabel="Balance" closingLabel="Current bal"
    >
      {exclusions && <ExclusionNote x={exclusions} />}
    </StatementPaper>
  );
}
