// "Full-screen form / workspace design system" (2026-09-24).
//
// One shared presentation for every SUBSTANTIAL form: FormWorkspace (components/shared) plus the
// `.overlay-ws` / `.modal-ws` classes it renders and every hand-rolled substantial form carries.
// Small confirmations, alerts and detail/info modals stay on the plain `.overlay/.modal` card.
// Presentation only — these tests also pin that the converted files still call the same actions.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.join(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const code = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join("\n");
const css = read("app/globals.css");
const ws = css.slice(css.indexOf("FULL-SCREEN FORM WORKSPACE (2026-09-24)"), css.indexOf(".steps{display:flex;gap:0;padding:16px 22px"));

const SUBSTANTIAL = [
  "components/branches/AddBranchForm.tsx", "components/branches/EditBranchForm.tsx", "components/branches/ValuationForm.tsx",
  "components/branches/accounts/RecordBranchDispatchForm.tsx", "components/branches/accounts/RecordBranchGoodsSettlementForm.tsx",
  "components/branches/accounts/RecordBranchPaymentForm.tsx", "components/branches/accounts/RecordBranchToBranchPaymentForm.tsx",
  "components/branches/accounts/BranchGoodsOpeningBalanceForm.tsx",
  "components/branchProfit/ProfitEntryForm.tsx", "components/branchProfit/BranchOpeningBalanceForm.tsx",
  "components/customers/CustomerForm.tsx", "components/customers/ReceiveCustomerPaymentForm.tsx", "components/customers/RecordSaleForm.tsx",
  "components/expenses/NewExpenseForm.tsx", "components/expenses/ExpenseOpeningBalanceForm.tsx",
  "components/finance/AddConvertedUsdForm.tsx", "components/finance/EditConversionForm.tsx", "components/finance/OpeningBalanceForm.tsx",
  "components/inventory/DriverForm.tsx", "components/inventory/StockAdjustmentForm.tsx",
  "components/products/AddProductForm.tsx", "components/products/EditProductForm.tsx",
  "components/suppliers/AddSupplierForm.tsx", "components/suppliers/SupplierRowActions.tsx", "components/suppliers/DeclarerForm.tsx",
  "components/suppliers/DeclarerDispatchForm.tsx", "components/suppliers/PayDeclarerForm.tsx", "components/suppliers/PaySupplierForm.tsx",
  "components/suppliers/RecordGoodsSettlementForm.tsx", "components/suppliers/RecordPurchaseForm.tsx",
  "components/suppliers/RecordTransportButton.tsx", "components/suppliers/RecordTransportForm.tsx", "components/suppliers/RecordTransportPaymentForm.tsx",
  "components/suppliers/TransportOpeningBalanceForm.tsx",
  "components/tasksGoals/CreateTaskWizard.tsx", "components/tasksGoals/CreateGoalWizard.tsx",
  "components/users/AddUserForm.tsx", "components/users/EditUserForm.tsx", "components/users/PermissionMatrixForm.tsx",
];
const DIALOGS = [
  "components/shared/ConfirmDeleteModal.tsx", "components/shared/DeleteOrInactivateModal.tsx", "components/shared/IdleTimeoutMonitor.tsx", "components/shared/Modal.tsx",
  "components/daily-reports/ApproveButton.tsx", "components/reports/DeleteReportButton.tsx", "components/finance/DeleteConversionButton.tsx", "components/branches/DeleteBranchButton.tsx",
  "components/settings/CashResetPanel.tsx", "components/settings/SystemResetPanel.tsx", "components/settings/AuditChangeViewer.tsx",
  "components/users/UserRowActions.tsx", "components/users/UserDetailModal.tsx", "components/tasksGoals/TaskDetailView.tsx",
  "components/expenses/ExpenseRowActions.tsx", "components/expenses/NewCategoryForm.tsx", "components/expenses/ExpenseOpeningBalancesButton.tsx", "components/expenses/BranchExpenseMonthlySummary.tsx",
  "components/suppliers/GoodsSettlementRowActions.tsx", "components/suppliers/SupplierDetailModal.tsx", "components/suppliers/SupplierPaymentDetailModal.tsx", "components/suppliers/DeclarerDetailModal.tsx",
  "components/suppliers/DeclarerPaymentDetailModal.tsx", "components/suppliers/DeclarerDispatchDetailModal.tsx", "components/suppliers/GoodsSettlementDetailModal.tsx", "components/suppliers/TransporterStatementModal.tsx", "components/suppliers/TransportPaymentsPanel.tsx",
  "components/branches/accounts/BranchDispatchDetailModal.tsx", "components/branches/accounts/BranchDispatchRowActions.tsx", "components/branches/accounts/BranchGoodsDetailModal.tsx",
  "components/branches/accounts/BranchGoodsSettlementDetailModal.tsx", "components/branches/accounts/BranchGoodsSettlementRowActions.tsx", "components/branches/accounts/BranchPaymentDetailModal.tsx", "components/branches/accounts/BranchToBranchPaymentsTable.tsx",
  "components/branchProfit/BranchPerformanceReportModal.tsx", "components/customers/CustomerDetailModal.tsx", "components/customers/CustomerPaymentDetailModal.tsx", "components/customers/SaleDetailModal.tsx",
  "components/inventory/DeclarerStockDetailModal.tsx", "components/inventory/DeclarerStockGroupModal.tsx", "components/inventory/DriverDetailModal.tsx", "components/products/ProductDetailModal.tsx", "components/products/LowStockCard.tsx",
  // 2026-09-25 unified driver/transport workflow: read-only detail + a pick-an-obligation dialog (the payment itself is the existing RecordTransportPaymentForm workspace).
  "components/inventory/DriverProfile.tsx", "components/suppliers/TransportDetailModal.tsx",
  "components/layout/FarajAIPanel.tsx",
];

describe("the design system — CSS contract", () => {
  test("workspace fills the application workspace: no max-width, full width, dynamic full height, no card radius; beside the sidebar on desktop, edge-to-edge below 1080px", () => {
    assert.match(ws, /\.overlay-ws\{padding:0;align-items:stretch;justify-content:stretch;overflow:hidden;[^}]*left:var\(--sidebar\)\}/);
    assert.match(ws, /\.modal-ws\{max-width:none;width:100%;height:100vh;height:100dvh;max-height:none;border-radius:0;border:0;display:flex;flex-direction:column;/);
    assert.match(ws, /@media \(max-width:1080px\)\{\s*\.overlay-ws\{left:0\}\s*\}/);
    assert.match(css, /--sidebar:196px/);
  });
  test("one scroll region: header and footer pinned (flex:none), body is the only overflow-y:auto; readable inner width; footer buttons touch-sized", () => {
    assert.match(ws, /\.modal-ws \.modal-head\{flex:none;/); assert.match(ws, /\.modal-ws \.modal-foot\{flex:none;/);
    assert.match(ws, /\.modal-ws \.modal-body\{flex:1;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;/);
    assert.match(ws, /\.modal-ws \.modal-body > \*\{max-width:1120px;margin-left:auto;margin-right:auto\}/);
    assert.match(ws, /\.modal-ws \.modal-foot \.btn\{min-height:42px\}/);
    assert.match(ws, /\.modal-ws \.branch-badge,\.modal-ws \.steps\{flex:none\}/, "the wizard's badge + stepper stay pinned under the header");
  });
  test("mobile: whole viewport (100dvh), safe-area padding on header, sides and footer, 44px footer buttons, horizontally scrollable stepper", () => {
    const m = ws.slice(ws.indexOf("@media (max-width:768px){"));
    assert.match(m, /\.modal-ws\{height:100vh;height:100dvh\}/);
    assert.match(m, /\.modal-ws \.modal-head\{padding:calc\(10px \+ env\(safe-area-inset-top\)\) max\(14px,env\(safe-area-inset-right\)\) 10px max\(14px,env\(safe-area-inset-left\)\);/);
    assert.match(m, /\.modal-ws \.modal-foot\{padding:10px max\(14px,env\(safe-area-inset-right\)\) calc\(10px \+ env\(safe-area-inset-bottom\)\) max\(14px,env\(safe-area-inset-left\)\)\}/);
    assert.match(m, /\.modal-ws \.modal-foot \.btn\{min-height:44px\}/);
    assert.match(m, /\.modal-ws \.steps\{padding:10px 14px;overflow-x:auto;/);
    assert.match(css, /\.overlay\{position:fixed;inset:0;z-index:100;/, "z-index 100 keeps the workspace above the fixed topbar/bottom nav (60)");
  });
  test("the plain dialog card is untouched — small confirmations keep their centered modal", () => {
    assert.match(css, /\.overlay\{position:fixed;inset:0;z-index:100;background:rgba\(10,15,13,\.55\);backdrop-filter:blur\(4px\);\s*display:flex;align-items:flex-start;justify-content:center;padding:40px 20px;overflow-y:auto\}/);
    assert.match(css, /\.modal\{background:var\(--surface\);border:1px solid var\(--border\);border-radius:var\(--r-lg\);\s*width:100%;max-width:660px;box-shadow:var\(--shadow-lg\);overflow:hidden\}/);
    assert.match(css, /\.modal-lg\{max-width:960px;max-height:90vh;display:flex;flex-direction:column\}/, "the older wide-card variant still exists for the informational wide modals");
  });
});

describe("the shared component", () => {
  const fw = read("components/shared/FormWorkspace.tsx");
  test("FormWorkspace renders the design-system classes with header / scrollable body / pinned footer, Escape, focus, scroll lock and ARIA labelling", () => {
    assert.match(fw, /className="overlay overlay-ws" data-ws-managed=""[\s\S]*?role="presentation">/);
    assert.match(fw, /className="modal modal-ws" role="dialog" aria-modal="true" aria-labelledby=\{titleId\}/);
    assert.match(fw, /if \(e\.key === "Escape"\) onClose\(\);/); assert.match(fw, /closeRef\.current\?\.focus\(\);/); assert.match(fw, /document\.body\.style\.overflow = "hidden";/);
    assert.match(fw, /\{header\}\s*<div className="modal-body">\{children\}<\/div>\s*\{footer && <div className="modal-foot">\{footer\}<\/div>\}/);
    assert.match(fw, /onBack && <button type="button" className="btn ws-back"/);
    assert.doesNotMatch(code(fw), /prisma|fetch\(|@\/app\/actions/, "presentation only");
  });
  test("Escape for hand-rolled workspaces: one global listener in the app layout clicks the topmost workspace's own close control, leaves dialogs alone, skips FormWorkspace (which handles itself)", () => {
    const esc = read("components/shared/WorkspaceEscape.tsx");
    assert.match(esc, /if \(!top \|\| !top\.classList\.contains\("overlay-ws"\) \|\| top\.hasAttribute\("data-ws-managed"\)\) return;/);
    assert.match(esc, /top\.querySelector<HTMLButtonElement>\("\.modal-head \.close"\)\?\.click\(\);/);
    assert.match(read("app/(app)/layout.tsx"), /<IdleTimeoutMonitor \/>\s*<WorkspaceEscape \/>/);
  });
});

describe("Daily Report wizard — full-screen, same workflow, same for Admin and Branch Manager", () => {
  const wizard = read("components/daily-reports/ReportWizard.tsx");
  test("the wizard is the shared FormWorkspace; badge + five-step stepper pinned in the header; Back / Step x of 5 / Continue in the footer; every step's content untouched", () => {
    assert.match(wizard, /<FormWorkspace\s+icon="report" title="New Daily Report" subtitle=\{STEP_SUBTITLES\[step\]\} onClose=\{\(\) => setOpen\(false\)\}/);
    assert.match(wizard, /header=\{\s*<>\s*\{\/\*[\s\S]*?\*\/\}\s*<div className="branch-badge">/);
    assert.match(wizard, /const STEP_LABELS = \["Setup", "Stock In", "Branch Payment", "Expenses", "Review"\];/);
    assert.match(wizard, /footer=\{\s*<>\s*<button className="btn" onClick=\{\(\) => setStep\(\(s\) => Math\.max\(0, s - 1\)\)\}/);
    assert.match(wizard, /Step \{step \+ 1\} of 5/); assert.match(wizard, /"Submit Daily Report"/);
    assert.doesNotMatch(wizard, /overlay-lg|modal-lg|className="overlay"|className="modal"/, "no card shell left in the wizard");
    for (const s of ['{step === 0 && (', '{step === 2 && (', '{step === 3 && (', '{step === 4 && (', "<RecordBranchDispatchForm", "createDailyReport({", "computeBranchPaymentEffect("]) assert.ok(wizard.includes(s), s);
    assert.doesNotMatch(code(wizard), /branch_manager|roleKey/, "one wizard, no role branching");
    assert.match(read("app/(app)/layout.tsx"), /<ReportWizard branches=\{branches\} tz=\{tz\} \/>/, "mounted once for every role");
  });
});

describe("classification — substantial forms are workspaces, dialogs stay dialogs", () => {
  test("every substantial form carries overlay-ws + modal-ws with no inline max-width on its root", () => {
    for (const f of SUBSTANTIAL) {
      const src = read(f);
      assert.match(src, /className="overlay overlay-ws"/, `${f}: overlay`);
      assert.match(src, /className="modal modal-ws"/, `${f}: modal`);
      assert.doesNotMatch(src, /className="modal modal-ws" style=/, `${f}: no inline width on the workspace`);
      assert.doesNotMatch(code(src), /className="modal"( style=\{\{ maxWidth)?|className="modal modal-lg"|overlay-lg/, `${f}: no card shell left`);
    }
    const rra = read("components/daily-reports/ReportRowActions.tsx");
    assert.equal((rra.match(/className="modal modal-ws"/g) ?? []).length, 1, "Edit Daily Report is a workspace…");
    assert.equal((rra.match(/className="modal" style=\{\{ maxWidth: \d+ \}\}/g) ?? []).length, 2, "…its View and Delete dialogs are not");
  });
  test("confirmations, alerts and detail/info modals are untouched dialogs", () => {
    for (const f of DIALOGS) assert.doesNotMatch(read(f), /modal-ws|overlay-ws/, f);
  });
  test("the inventory is complete: every file that renders an overlay is classified", () => {
    const walk = (d: string): string[] => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]);
    const withOverlay = walk("components").filter((f) => /className="overlay/.test(read(f))).sort();
    const classified = [...SUBSTANTIAL, ...DIALOGS, "components/daily-reports/ReportRowActions.tsx", "components/shared/FormWorkspace.tsx"].sort();
    assert.deepEqual(withOverlay.filter((f) => !classified.includes(f)), [], "unclassified overlay files");
  });
});

describe("presentation only — business logic untouched", () => {
  test("no converted file gained or lost a server-action import; no schema/action/lib file is part of this change", () => {
    for (const f of SUBSTANTIAL) assert.match(read(f), /from "@\/app\/actions"|from "@\/lib\//, `${f} still wired to the same actions/libs`);
    for (const f of ["components/shared/FormWorkspace.tsx", "components/shared/WorkspaceEscape.tsx"]) assert.doesNotMatch(read(f), /prisma|requirePermission|checkBranchAccess|localStorage/, f);
  });
});

describe("design language — the Receive Payment reference applied system-wide (2026-09-24)", () => {
  const dl = css.slice(css.indexOf("Workspace design language (2026-09-24"), css.indexOf(".steps{display:flex;gap:0;padding:16px 22px"));
  test("CSS primitives: tinted header icon tile, 20px title + subtitle, meta chip, white section cards on a light workspace, amber balance band with CDF/USD tiles, two-column field rows, taller inputs, full-width notes, footer", () => {
    assert.match(dl, /\.modal-ws \.modal-head > svg:first-child[^{]*\{width:44px;height:44px;padding:11px;border-radius:12px;background:var\(--brand-soft\);color:var\(--brand\)/);
    assert.match(dl, /\.modal-ws \.modal-head h3\{font-size:20px/); assert.match(dl, /\.modal-ws \.ws-meta\{margin-left:auto;/);
    assert.match(dl, /\.modal-ws \.modal-body:has\(\.ws-section\),\.modal-ws \.modal-body:has\(\.ws-balance\)\{background:var\(--bg\)\}/);
    assert.match(dl, /\.ws-section\{background:var\(--surface\);border:1px solid var\(--border\);border-radius:14px;padding:20px 22px;margin-bottom:14px;/);
    assert.match(dl, /\.ws-section-head h4\{margin:0;font-size:16px;font-weight:700/); assert.match(dl, /\.ws-section-ico\{width:42px;height:42px;border-radius:12px;/);
    assert.match(dl, /\.ws-balance\{background:color-mix\(in srgb,var\(--warn\) 9%,var\(--surface\)\);[^}]*grid-template-columns:minmax\(0,1\.3fr\) minmax\(0,1fr\) minmax\(0,1fr\)/);
    assert.match(dl, /\.ws-tile b\{display:block;font-size:24px;font-weight:800;/);
    assert.match(dl, /\.modal-ws \.field-row\{gap:20px;margin-bottom:18px\}/); assert.match(dl, /\.modal-ws \.field\{padding:11px 14px;font-size:14px\}/); assert.match(dl, /\.modal-ws textarea\.field\{min-height:96px;resize:vertical\}/);
    assert.match(dl, /\.modal-ws \.modal-foot \.btn-primary\{padding:0 22px;font-weight:700\}/);
    assert.match(dl, /\.modal-ws \.modal-body > \*\{max-width:1280px\}/, "readable content width, workspace still full-bleed");
    assert.doesNotMatch(dl, /\.ws-section \.ws-section\b|\.ws-section \.card/, "no nested cards in the design system");
  });
  test("responsive: balance band 2-up on tablet and 1-up on phones; field rows stack on phones; footer buttons stretch; meta chip hidden on phones", () => {
    assert.match(dl, /@media \(max-width:900px\)\{\s*\.ws-balance\{grid-template-columns:1fr 1fr\}/);
    assert.match(dl, /@media \(max-width:480px\)\{\s*\.ws-balance\{grid-template-columns:1fr\}/);
    const m = dl.slice(dl.indexOf("@media (max-width:768px){"));
    assert.match(m, /\.modal-ws \.field-row \.fg\{flex-basis:100%;max-width:none !important\}/);
    assert.match(m, /\.modal-ws \.modal-foot \.btn\{flex:1 1 auto;justify-content:center\}/); assert.match(m, /\.modal-ws \.ws-meta\{display:none\}/);
  });
  test("Receive Payment / Give Cash: header subtitle + business-date chip, sections Branch & Date → Outstanding Balance band → Payment Details → Notes; same actions and maths", () => {
    const f = read("components/branches/accounts/RecordBranchPaymentForm.tsx");
    assert.match(f, /<div className="ws-title"><h3>\{giveCash \? "Give Cash" : editing \? "Edit Payment" : "Receive Payment"\}<\/h3><div className="ws-subtitle">/);
    assert.match(f, /<div className="ws-meta"><Icon name="history" size=\{18\} \/><div><b>Business Date: \{fmtDate\(date\)\}<\/b><span>\{tz\}<\/span><\/div><\/div>/);
    const heads = [...f.matchAll(/<h4>([^<]+)<\/h4>/g)].map((m) => m[1]);
    assert.deepEqual(heads, ["Branch &amp; Date", "Outstanding Balance", "Payment Details", "Notes"]);
    assert.match(f, /<section className="ws-balance">[\s\S]*<b className="num">\{balanceLoading \? "…" : fmt\(balance\.balanceCdf\)\}<\/b>[\s\S]*<b className="num">\$\{balanceLoading \? "…" : fmt\(balance\.balanceUsd, 2\)\}<\/b>/);
    assert.match(f, /giveCash \? await createBranchCashGiven\(input\)/); assert.match(f, /await createBranchPayment\(input\)/); assert.match(f, /computeBranchPaymentEffect\(balance\.balanceCdf, balance\.balanceUsd, cdfVal, usdVal, rateVal \|\| null\)/);
    assert.doesNotMatch(code(f), /Math\.abs\(/);
  });
  test("Goods Dispatched (standalone AND wizard Step 2, one body): Branch & Date → CURRENT OUTSTANDING BALANCE band → Products → Totals & New Outstanding Balance → Notes; same maths", () => {
    const f = read("components/branches/accounts/RecordBranchDispatchForm.tsx");
    const heads = [...f.matchAll(/<h4>([^<]+)<\/h4>/g)].map((m) => m[1]);
    assert.deepEqual(heads, ["Branch &amp; Date", "CURRENT OUTSTANDING BALANCE", "Products", "Total Goods Dispatched &amp; New Outstanding Balance", "Notes"]);
    assert.match(f, /<section className="ws-balance">[\s\S]*<b className="num">\{balanceLoading \? "…" : balance \? fmt\(balance\.balanceCdf\) : "—"\}<\/b>/);
    assert.match(f, /Total Goods Dispatched<\/span><span className="rv num">\{fmt\(totalValue\)\} \{currency\}/);
    assert.match(f, /const dispatchEffect = balance \? computeBranchDispatchEffect\(balance\.balanceCdf, balance\.balanceUsd, dispatchApplied\) : null;/);
    assert.equal(f.match(/\{body\}/g)?.length, 2, "the same body renders embedded (wizard) and standalone");
  });
  test("Daily Report wizard: per-step subtitle + business-date chip; Setup, Branch Payment (balance band + Payment Details + Notes), Expenses (no Description) and Review are section-based; all logic lines untouched", () => {
    const w = read("components/daily-reports/ReportWizard.tsx");
    assert.match(w, /subtitle=\{STEP_SUBTITLES\[step\]\}/); assert.match(w, /meta=\{<><Icon name="history" size=\{18\} \/><div><b>Business Date: \{fmtDate\(date\)\}<\/b><span>\{tz\}<\/span><\/div><\/>\}/);
    const heads = [...w.matchAll(/<h4>([^<]+)<\/h4>/g)].map((m) => m[1]);
    assert.deepEqual(heads, ["Branch &amp; Date", "Outstanding Balance", "Payment Details", "Notes", "Expenses today", "Notes", "Goods Dispatched", "Branch Payment", "Branch Expenses"]);
    const step4 = w.slice(w.indexOf("{step === 3 && ("), w.indexOf("{step === 4 && ("));
    assert.doesNotMatch(code(step4), /Description \(optional\)/); assert.match(step4, /exp-line exp-line-nodesc/);
    for (const s of ["value={branchId} disabled={branches.length <= 1}", "getBranchGoodsBalanceForForm(branchId)", "computeBranchPaymentEffect(balance.balanceCdf, balance.balanceUsd, cdfVal, usdVal, rateVal || null)", "createDailyReport({", "Total Branch Expenses", "dispatchSummary.lines.map"]) assert.ok(w.includes(s), s);
  });
  test("representative supplier and customer forms are workspaces on the same design system (header tile, inputs, footer come from the shared CSS)", () => {
    for (const f of ["components/suppliers/AddSupplierForm.tsx", "components/suppliers/RecordPurchaseForm.tsx", "components/customers/CustomerForm.tsx", "components/customers/RecordSaleForm.tsx"]) {
      const src = read(f);
      assert.match(src, /className="modal modal-ws"/, f); assert.match(src, /<div className="modal-head"><Icon name=/, `${f}: header icon → tile`); assert.match(src, /<div className="modal-foot">/, `${f}: footer`);
    }
  });
});
