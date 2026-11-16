// 2026-10-19 "System-wide audit and removal of unnecessary UI text". Presentation-only: wording
// that restated a visible title/column/value was removed or shortened. These pins guard the two
// rules the owner fixed: (1) the redundant "incl. converted at purchase rates" / "at purchase
// rates" notes under Declarer Stock values are gone, while the unavailable-valuation indicators
// ("no valuation in <currency>", "no purchase rate", "N not valued in <currency>") and the exact
// negative-Declarer-Stock message stay byte-identical; (2) page headers whose subtitle only
// restated the title carry none. No business logic, permission or message text moved.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { declarerStockNegativeMessage } from "../lib/stockGuardMessages";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");

describe("Declarer Stock values — no redundant notes, indicators kept", () => {
  const table = code("components/inventory/DeclarerStockTable.tsx");
  const modal = code("components/inventory/DeclarerStockGroupModal.tsx");

  test("the summary table and its total row no longer print 'incl. converted at purchase rates'", () => {
    assert.doesNotMatch(table, /incl\. converted/);
    assert.doesNotMatch(table, /at purchase rates<\/span>/);
    assert.doesNotMatch(modal, /incl\. converted/);
    assert.doesNotMatch(modal, /at purchase rates<\/span>/);
  });

  test("unavailable-valuation indicators are still rendered (cell, total row, modal row, modal total)", () => {
    assert.match(table, /\{c\.missing && <span className="valuation-note">no valuation in \{currency\}<\/span>\}/);
    assert.match(table, /<span className="valuation-note">\{groups\.length - valued\.length\} not valued in \{currency\}<\/span>/);
    assert.match(table, /\$\{valued\.length\} of \$\{groups\.length\} declarers valued/);
    assert.match(modal, /\{c\.missing && <span className="valuation-note">\{rateGapLabel\(r\.rateGap\)\}<\/span>\}/); // 2026-10-20: the unavailable note names the verified cause ("no Opening Goods rate" / "no purchase rate" / "no price rate")
    assert.match(modal, /\{totalCell\.missing && <span className="valuation-note">no valuation in \{currency\}<\/span>\}/);
  });

  test("the on-demand explanations stay as tooltips only (title attributes), never as visible text", () => {
    assert.match(table, /title=\{c\.note \?\? undefined\}/);
    assert.match(table, /converted at the recorded purchase exchange rates`/);
    assert.match(modal, /converted at the exchange rate\(s\) recorded on its purchases`/);
  });

  test("the per-declarer value cell carries no 'part at company rate' / 'at company rate' line (the hover tooltip explains the basis); the total row keeps an 'incl. … estimated' note (no 'company rate' wording, 2026-11-17)", () => {
    assert.doesNotMatch(table, /part "|"part |>\{[^}]*\}at company rate<\/span>\}\{c\.missing/);
    assert.doesNotMatch(table, /g\.valueIn\[currency\]\.estimatedRows > 0 &&/);
    assert.match(table, /title=\{c\.note \?\? undefined\}/); assert.match(table, /incl\. \{money\(estimatedPart, currency\)\} estimated/); assert.doesNotMatch(table, /company rate</);
  });

  test("the negative Declarer Stock message is byte-identical", () => {
    assert.equal(
      declarerStockNegativeMessage({ productName: "Cement", available: 10, removing: 25 }),
      "Cannot save this change — Cement would go negative in Declarer Stock (available: 10, this change would remove 25). Some of this purchase's stock has likely already been dispatched to Central Stock.",
    );
  });
});

describe("page headers — subtitles that only restated the title are gone", () => {
  const PAGES = [
    "app/(app)/customers/page.tsx", "app/(app)/customers/payments/page.tsx", "app/(app)/customers/sales/page.tsx",
    "app/(app)/finance/expenses/page.tsx", "app/(app)/finance/expenses/report/page.tsx", "app/(app)/finance/page.tsx",
    "app/(app)/reports/page.tsx", "app/(app)/reports/inventory/page.tsx", "app/(app)/reports/operations/page.tsx",
    "app/(app)/reports/statements/page.tsx", "app/(app)/inventory/page.tsx", "app/(app)/inventory/valuations/page.tsx",
    "app/(app)/inventory/adjustments/page.tsx", "app/(app)/products/page.tsx", "app/(app)/audit-log/page.tsx",
    "app/(app)/branches/accounts/page.tsx", "app/(app)/branch-manager/my-branch/page.tsx",
    "components/reports/ReportHistoryPageClient.tsx",
  ];
  for (const p of PAGES) test(`${p} renders <PageHeader> with no subtitle`, () => {
    const src = code(p);
    assert.match(src, /<PageHeader/);
    assert.doesNotMatch(src, /\bsubtitle=/);
  });

  test("hand-rolled page heads (Settings, report workspace) carry no restating subtitle either", () => {
    assert.doesNotMatch(code("app/(app)/settings/page.tsx"), /page-sub/);
    assert.doesNotMatch(code("components/reports/ReportWorkspaceClient.tsx"), /page-sub/);
  });

  test("subtitles that carry a rule the title lacks were shortened, not removed", () => {
    assert.match(code("app/(app)/health-check/page.tsx"), /subtitle="Read-only — never modifies financial data"/);
    assert.match(code("app/(app)/monthly-branch-profit/page.tsx"), /subtitle="Official month-end profit per branch, beside its operational activity"/);
  });

  test("PageHeader and FormWorkspace both omit the subtitle element when none is given (no empty div left behind)", () => {
    assert.match(code("components/shared/PageHeader.tsx"), /\{subtitle && <div className="page-sub">\{subtitle\}<\/div>\}/);
    assert.match(code("components/shared/FormWorkspace.tsx"), /\{subtitle && <div className="ws-subtitle">\{subtitle\}<\/div>\}/);
  });
});

describe("card descriptions and empty states — restated or stale text removed", () => {
  test("Central Stock / Branch Stock / Reports cards carry only their heading", () => {
    assert.match(code("components/inventory/WarehouseStockTable.tsx"), /<div><h3>Central Stock<\/h3><\/div>/);
    assert.match(code("components/inventory/BranchStockTable.tsx"), /<div><h3>Branch Stock<\/h3><\/div>/);
    assert.match(code("components/reports/StatementWorkspace.tsx"), /<h3 style=\{\{ fontSize: 15 \}\}>Reports<\/h3><\/div>/);
  });

  test("financial clarifications stay (shortened) where the title alone would mislead", () => {
    assert.match(code("app/(app)/finance/page.tsx"), /Feeds Available Cash only/);
    assert.match(code("app/(app)/finance/page.tsx"), /branch expenses are reporting-only, never netted against cash/);
    assert.match(code("components/branches/accounts/BranchToBranchPaymentsTable.tsx"), /never a Faraj cash movement/);
    assert.match(code("components/branches/accounts/BranchCashGivenTable.tsx"), /Not a payment\./);
    assert.match(code("components/finance/ExchangeRatePanel.tsx"), /never a fixed\/assumed rate/);
    assert.match(code("components/suppliers/DeclarerForm.tsx"), /never affects the Declarer&apos;s account balance/);
  });

  test("the stale Daily-Report wording on Branch Expenses is gone (that UI was retired)", () => {
    const src = code("components/expenses/BranchExpensesTable.tsx");
    assert.doesNotMatch(src, /Daily Report's Expenses step|through Daily Reports/);
    assert.match(src, /Expenses recorded by branches will appear here\./);
  });

  test("destructive confirmations keep their warning, minus the lecture", () => {
    const src = code("components/branches/DeleteBranchButton.tsx");
    assert.match(src, /cannot be permanently deleted — it has records linked to it\./);
    assert.doesNotMatch(src, /removing that data silently/);
    assert.match(code("components/users/UserRowActions.tsx"), /it won&apos;t be shown again/);
  });
});

describe("second pass — forms, notices, settings and captions", () => {
  test("form workspaces whose subtitle only restated the title carry none", () => {
    for (const p of ["components/branches/AddBranchForm.tsx", "components/branches/EditBranchForm.tsx", "components/branches/ValuationForm.tsx",
      "components/customers/CustomerForm.tsx", "components/customers/RecordSaleForm.tsx", "components/customers/ReceiveCustomerPaymentForm.tsx",
      "components/branches/accounts/RecordBranchToBranchPaymentForm.tsx", "components/branches/accounts/RecordBranchDispatchForm.tsx",
      "components/branches/accounts/RecordBranchPaymentForm.tsx"]) {
      const src = code(p); assert.match(src, /<FormWorkspace/, p); assert.doesNotMatch(src, /\bsubtitle=/, p);
    }
    assert.doesNotMatch(code("components/suppliers/RecordPurchaseForm.tsx"), /ws-subtitle/);
    assert.doesNotMatch(code("components/suppliers/DeclarerDispatchForm.tsx"), /ws-subtitle/);
    assert.doesNotMatch(code("components/branches/accounts/RecordBranchDispatchForm.tsx"), /subheading/);
  });

  test("form subtitles that state a financial rule stay", () => {
    assert.match(code("components/branch-manager/BranchExpenseForm.tsx"), /subtitle="Record keeping only — a branch expense never changes the branch balance or the company's cash"/);
    assert.match(code("components/branchProfit/ProfitAdjustmentForm.tsx"), /never a cash or ledger transaction/);
    assert.match(code("components/branchProfit/BranchOpeningBalanceForm.tsx"), /subtitle="A branch's own starting cash position before it was entered into Faraj OS"/);
    assert.match(code("components/branches/accounts/BranchGoodsOpeningBalanceForm.tsx"), /subtitle="What this branch already owed for goods before it was entered into Faraj OS"/);
    assert.match(code("components/branches/accounts/RecordBranchGoodsSettlementForm.tsx"), /subtitle="Goods returned by a branch to Central Stock, settling part of what it owes"/);
    assert.match(code("components/expenses/NewExpenseForm.tsx"), /reduces Available Cash and appears in Cash Flow once approved/);
  });

  test("notices keep their rule, minus the repeat of the heading", () => {
    assert.match(code("components/finance/OpeningBalanceForm.tsx"), /Feeds Available Cash only — never counted as Cash Collected\./);
    assert.match(code("components/suppliers/DeclarerDispatchForm.tsx"), /Destination is always Central Stock — no supplier or declarer balance or payment is created\./);
    assert.match(code("components/inventory/StockAdjustmentForm.tsx"), /A negative quantity removes stock, a positive one adds it\./);
    assert.match(code("components/customers/CustomerForm.tsx"), /a positive amount = the customer owes Faraj; type a leading “-” only if Faraj owes the customer/);
    assert.match(code("components/branchProfit/ProfitAdjustmentForm.tsx"), /A Deduction is stored as negative, an Addition as positive\./);
    assert.match(code("components/expenses/NewExpenseForm.tsx"), /An Expense Settlement never affects Available Cash\./);
    assert.match(code("components/expenses/NewExpenseForm.tsx"), /Optional — up to \{EXPENSE_NOTES_MAX\} characters/);
  });

  test("hand-rolled page heads and captions no longer restate their heading", () => {
    for (const p of ["app/(app)/branches/accounts/payments/page.tsx", "app/(app)/branches/accounts/report/page.tsx", "app/(app)/branches/accounts/goods-settlement/page.tsx",
      "app/(app)/tasks-goals/tasks/page.tsx", "app/(app)/tasks-goals/tasks/[id]/page.tsx", "app/(app)/tasks-goals/goals/[id]/page.tsx",
      "app/(app)/tasks-goals/goals/page.tsx", "app/(app)/suppliers/transport/page.tsx", "app/(app)/suppliers/purchases/page.tsx"]) assert.doesNotMatch(code(p), /page-sub/, p);
    // Count-style subtitles keep the count (useful metadata) and drop the restating tail.
    assert.match(code("app/(app)/suppliers/page.tsx"), /subtitle=\{`\$\{suppliers\.length\} supplier\$\{suppliers\.length === 1 \? "" : "s"\}`\}/);
    assert.match(code("components/users/UsersTable.tsx"), /subtitle=\{`\$\{users\.length\} user\$\{users\.length === 1 \? "" : "s"\}`\}/);
    assert.match(code("app/(app)/branches/page.tsx"), /subtitle=\{`\$\{metrics\.length\} active location\$\{metrics\.length === 1 \? "" : "s"\}`\}/);
    assert.doesNotMatch(code("components/inventory/DriverProfile.tsx"), /<div className="t-sub">(Every Transport obligation|Transport payments recorded|Declarer Dispatches this driver)/);
    assert.doesNotMatch(code("components/branch-manager/BranchPerformanceChart.tsx"), /Keep up the great work/);
    assert.doesNotMatch(code("components/settings/SettingsForm.tsx"), /Every figure is tracked in both CDF and USD/);
    assert.match(code("components/settings/SettingsForm.tsx"), /Not used in any calculation/);
  });
});
