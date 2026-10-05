import { fmtDate } from "@/lib/format";
import type { ExpenseStatementSection } from "@/lib/expensesReport";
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

// Finance → Expenses → Expenses Report on the shared statement paper (components/shared/
// StatementPaper.tsx): header (category / date / branch), then per currency the BBF line, the
// approved expenses with their running balance, and the current balance. Every figure arrives
// computed (lib/expensesReport.ts); this component only names the columns. Server component.
export default function ExpensesReportView({ sections, from, categoryName, branchName, dateLabel, companyName }: {
  sections: ExpenseStatementSection[]; from: string; categoryName: string; branchName?: string; dateLabel: string; companyName: string;
}) {
  return (
    <StatementPaper
      companyName={companyName} title="Expense report"
      meta={[{ label: "expense category", value: categoryName }, { label: "Date", value: dateLabel }, ...(branchName ? [{ label: "Branch", value: branchName }] : [])]}
      sections={sections.map((s) => paperSection(s, from))}
      amountLabel="Expense" runningLabel="Balance" closingLabel="Current bal"
    />
  );
}
