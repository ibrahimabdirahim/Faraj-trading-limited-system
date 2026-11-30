// Regression tests for "Branch Payments page — Branch Payment | Give Cash as two switchable tabs"
// (2026-09-22). UI/layout only: the two lists were already completely separate (two Prisma models,
// two queries, two tables, two totals, two exports — see tests/branchGiveCash.test.ts); this puts
// them behind one accessible tab strip so only ONE table is on the page at a time.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import PaymentsTypeSwitch, { nextTabIndex } from "../components/suppliers/PaymentsTypeSwitch";
import { branchGiveCashAccountSign, branchPaymentAccountSign } from "../lib/accountSigns";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const h = React.createElement;
const tabs = [
  { key: "branch-payment", label: "Cash Collection", action: h("button", { id: "new-payment" }, "+ Branch Payment"), panel: h("table", { id: "branch-payment-table" }) },
  { key: "give-cash", label: "Give Cash", action: h("button", { id: "new-give-cash" }, "Give Cash"), panel: h("table", { id: "give-cash-table" }) },
];

describe("tab strip — rendered output", () => {
  test("1: Branch Payment is the default tab; with unmountInactive ONLY its table and its button are in the page", () => {
    const html = renderToStaticMarkup(h(PaymentsTypeSwitch, { tabs, unmountInactive: true, idPrefix: "bp" }));
    assert.match(html, /role="tablist"/);
    assert.match(html, /<button[^>]*role="tab"[^>]*id="bp-tab-branch-payment"[^>]*aria-selected="true"[^>]*aria-controls="bp-panel-branch-payment"[^>]*tabindex="0"[^>]*class="on"/);
    assert.match(html, /<button[^>]*id="bp-tab-give-cash"[^>]*aria-selected="false"[^>]*tabindex="-1"/);
    assert.ok(html.includes('id="branch-payment-table"'), "the Branch Payment table is rendered");
    assert.ok(!html.includes('id="give-cash-table"'), "the Give Cash table is NOT rendered at all — not merely hidden");
    assert.ok(html.includes('id="new-payment"') && !html.includes('id="new-give-cash"'), "only the active tab's action button shows");
    assert.match(html, /<div role="tabpanel" id="bp-panel-branch-payment" aria-labelledby="bp-tab-branch-payment"><table id="branch-payment-table"><\/table><\/div>/);
    assert.equal((html.match(/role="tabpanel"/g) ?? []).length, 1, "exactly one panel exists");
    assert.ok(!/type="submit"/.test(html) && (html.match(/type="button"/g) ?? []).length === 2, "tab buttons can never submit a form");
  });

  test("default (Supplier page) mode keeps inactive panels mounted but hidden — unchanged behaviour", () => {
    const html = renderToStaticMarkup(h(PaymentsTypeSwitch, { tabs }));
    assert.ok(html.includes('id="branch-payment-table"') && html.includes('id="give-cash-table"'));
    assert.match(html, /<div role="tabpanel" id="payments-type-panel-give-cash" aria-labelledby="payments-type-tab-give-cash" hidden="">/);
  });
});

describe("tab strip — selection and keyboard", () => {
  test("2/3/4: clicking a tab selects it; the panel list renders only the selected key when unmountInactive", () => {
    const src = read("components/suppliers/PaymentsTypeSwitch.tsx");
    assert.match(src, /onClick=\{\(\) => setTab\(t\.key\)\}/, "click/tap switches immediately");
    assert.match(src, /\{tabs\.map\(\(t\) => \(unmountInactive && tab !== t\.key\) \? null : \(/, "an unselected tab's panel is not rendered");
    assert.match(src, /hidden=\{tab !== t\.key\}/);
    assert.match(src, /const \[tab, setTab\] = useState\(tabs\[0\]\?\.key\);/, "the FIRST tab is the default");
  });

  test("keyboard: Left/Right cycle, Home/End jump, other keys do nothing; the handler moves focus with the selection", () => {
    assert.equal(nextTabIndex(0, 2, "ArrowRight"), 1);
    assert.equal(nextTabIndex(1, 2, "ArrowRight"), 0, "wraps");
    assert.equal(nextTabIndex(0, 2, "ArrowLeft"), 1, "wraps backwards");
    assert.equal(nextTabIndex(1, 3, "ArrowLeft"), 0);
    assert.equal(nextTabIndex(2, 3, "Home"), 0);
    assert.equal(nextTabIndex(0, 3, "End"), 2);
    assert.equal(nextTabIndex(1, 3, "Enter"), 1);
    assert.equal(nextTabIndex(1, 3, "Tab"), 1, "Tab leaves the tablist — not intercepted");
    const src = read("components/suppliers/PaymentsTypeSwitch.tsx");
    assert.match(src, /setTab\(tabs\[next\]\.key\);\n\s+buttons\.current\[next\]\?\.focus\(\);/);
  });
});

describe("the Branch Payments page", () => {
  const page = read("app/(app)/branches/accounts/payments/page.tsx");

  test("uses the tab strip with Branch Payment FIRST (default), Give Cash second and Branch to Branch Payment third, unmounting the inactive ones — no stacked tables", () => {
    assert.match(page, /<PaymentsTypeSwitch\n\s+unmountInactive idPrefix="branch-payments"/);
    const bp = page.indexOf('key: "branch-payment", label: "Cash Collection"'), gc = page.indexOf('key: "give-cash", label: "Give Cash"'), b2b = page.indexOf('key: "branch-to-branch", label: "Branch to Branch Payment"');
    assert.ok(bp > 0 && gc > bp && b2b > gc, "Branch Payment tab is listed first (default), then Give Cash, then Branch to Branch Payment");
    assert.equal((page.match(/<BranchPaymentsTable /g) ?? []).length, 1);
    assert.equal((page.match(/<BranchCashGivenTable /g) ?? []).length, 1);
    assert.equal((page.match(/<BranchToBranchPaymentsTable /g) ?? []).length, 1, "the third tab has its own table, inside the same switch");
    assert.doesNotMatch(page, /<\/BranchPaymentsTable>|<BranchPaymentsTable[^]*?\/>\s*<BranchCashGivenTable/, "the two tables are no longer siblings stacked in the page body");
    assert.doesNotMatch(page, /className="head-actions"/, "the create buttons moved into their own tab's action slot");
  });

  test("5–9: each tab's table is fed its own model's rows and keeps its own filters/totals/exports", () => {
    assert.match(page, /panel: <BranchPaymentsTable rows=\{rows\} branches=\{branches\}/);
    assert.match(page, /panel: <BranchCashGivenTable rows=\{cashGivenRows\} branches=\{branches\} tz=\{tz\} canEdit=\{canEdit\} canApprove=\{canApprove\} canDelete=\{canDelete\} canExport=\{canExport\} \/>/);
    // 2026-09-23 "Fix duplicate Branch Payment display": rows come from THE shared loader
    // (lib/branchPaymentsList.ts — prisma.branchPayment plus payment-less reference reports),
    // never from a page-local copy of that query.
    assert.match(page, /const rows: BranchPaymentRow\[\] = merged\.map\(/, "Branch Payment rows come from fetchMergedBranchPayments");
    assert.match(page, /fetchMergedBranchPayments\(access, 300\)/);
    assert.match(page, /const cashGivenRows: BranchCashGivenRow\[\] = cashGiven\.map\(/, "Give Cash rows come from prisma.branchCashGiven");
    const bpTable = read("components/branches/accounts/BranchPaymentsTable.tsx");
    const gcTable = read("components/branches/accounts/BranchCashGivenTable.tsx");
    for (const t of [bpTable, gcTable]) for (const label of ["Search", "Start date", "End date", "Branch"]) assert.match(t, new RegExp(`<label className="field-label">${label}</label>`));
    assert.match(bpTable, /<label className="field-label">Status<\/label>/);
    assert.match(bpTable, /getBranchPaymentsExportData\(/); assert.doesNotMatch(bpTable, /getBranchCashGiven/);
    assert.match(gcTable, /getBranchCashGivenExportData\(/); assert.doesNotMatch(gcTable, /getBranchPayments/);
    assert.match(bpTable, /<ExportToolbar filename="cash-collections"/);
    assert.match(gcTable, /<ExportToolbar filename="branch-cash-given"/);
    assert.match(gcTable, /title="No cash given yet"/, "an empty Give Cash tab shows an empty state, never a blank tab");
  });

  test("10: accounting is untouched — Give Cash = +, Branch Payment = −; both still reach the Branch Statement", () => {
    assert.equal(branchGiveCashAccountSign(), 1);
    assert.equal(branchPaymentAccountSign("branch_to_us"), -1);
    const statement = read("lib/statementBuilders.ts");
    assert.match(statement, /branchCashGiven/);
    assert.match(statement, /branchPayment/);
  });
});
