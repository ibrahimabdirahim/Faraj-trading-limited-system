import type { ReactNode } from "react";
import { fmt, fmtDate } from "@/lib/format";

// The accounting-statement "paper" (2026-10-05): title, label/value header, a rule, then per
// currency a four-column table (Date · Description · amount · running figure) and a closing line
// under a single rule / over a double rule. PRESENTATION ONLY — it knows nothing about where the
// figures come from. Two reports share it and share nothing else:
//   • Finance → Expenses → Expenses Report   — company expenses (lib/expensesReport.ts)
//   • Branch Manager → Expense → Expense Report — the branch's own records (lib/branchExpenseRecords.ts)
// Each caller computes its own lines, running figures and closing amount and names its own
// columns; this file adds, converts and reads nothing. Styles: the .exr-* block in globals.css.
// When printed, everything else on the page is .no-print and the company name appears above the title.
export type StatementPaperSection = {
  currency: "CDF" | "USD";
  // The first line when the statement starts from a figure (e.g. BBF) — its amount cell stays empty.
  opening?: { date: string; label: string; running: number };
  // `amountText` replaces the formatted amount when the caller has something else to say in that
  // cell (an amount it cannot express in this statement's currency).
  lines: { id: string; date: string; description: string; amount: number; amountText?: string; running: number }[];
  closing: number;
};

// CDF is shown in whole francs and USD to the cent in the lines; the closing figure always
// carries two decimals and its unit ("21,500.00 FC"), like a hand-kept ledger's last line.
export const statementAmount = (n: number, cur: "CDF" | "USD") => fmt(n, cur === "USD" ? 2 : 0);
export const statementClosing = (s: Pick<StatementPaperSection, "closing" | "currency">) => `${fmt(s.closing, 2)} ${s.currency === "USD" ? "USD" : "FC"}`;

export default function StatementPaper({ companyName, title, meta, sections, amountLabel, runningLabel, closingLabel, plainColumnHeads, emptyText, children }: {
  companyName: string; title: string; meta: { label: string; value: string }[]; sections: StatementPaperSection[];
  amountLabel: string; runningLabel: string; closingLabel: string;
  // Head the two amount columns with their labels alone ("Expense", "Balance") instead of
  // "Expense (CDF)": the columns are WHAT HAPPENED and THE BALANCE AFTER IT, not two currencies.
  // The currency is then named once per statement — in the meta header and the closing line, and
  // above each table when two currencies are shown.
  plainColumnHeads?: boolean;
  // Shown as the only row of a section that has neither an opening line nor any line.
  emptyText?: string;
  // Anything the caller prints under the statements, inside the paper (a note, a breakdown).
  children?: ReactNode;
}) {
  return (
    <div className="card exr-paper">
      <div className="exr-company print-only">{companyName}</div>
      <h2 className="exr-title">{title}</h2>
      <dl className="exr-meta">
        {meta.map((m) => <div key={m.label} className="exr-meta-row"><dt>{m.label}</dt><dd>{m.value}</dd></div>)}
      </dl>
      {sections.map((s) => (
        <section key={s.currency} className="exr-section" aria-label={`${s.currency} statement`}>
          {plainColumnHeads && sections.length > 1 && <h3 className="exr-section-cur">{s.currency}</h3>}
          <div className="table-wrap">
            <table className="exr-statement">
              <thead><tr><th>Date</th><th>Description</th><th className="num">{plainColumnHeads ? amountLabel : `${amountLabel} (${s.currency})`}</th><th className="num">{plainColumnHeads ? runningLabel : `${runningLabel} (${s.currency})`}</th></tr></thead>
              <tbody>
                {s.opening && <tr className="exr-bbf"><td>{fmtDate(s.opening.date)}</td><td>{s.opening.label}</td><td className="num">—</td><td className="num">{statementAmount(s.opening.running, s.currency)}</td></tr>}
                {s.lines.map((l) => (
                  <tr key={l.id}><td>{fmtDate(l.date)}</td><td>{l.description}</td><td className="num">{l.amountText ?? statementAmount(l.amount, s.currency)}</td><td className="num">{statementAmount(l.running, s.currency)}</td></tr>
                ))}
                {!s.opening && s.lines.length === 0 && emptyText && <tr className="exr-empty"><td colSpan={4}>{emptyText}</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="exr-current"><span>{closingLabel}</span><b>{statementClosing(s)}</b></div>
        </section>
      ))}
      {children}
    </div>
  );
}
