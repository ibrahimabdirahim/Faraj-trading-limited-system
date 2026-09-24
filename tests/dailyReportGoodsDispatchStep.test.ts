// "Integrate the existing Branch Goods Dispatch form directly into Daily Report Step 2".
//
// ONE form component (RecordBranchDispatchForm), used by Branches → Goods Dispatched AND Daily
// Report → Step 2 ("Stock In"), saving through the SAME createBranchGoodsDispatch/
// updateBranchGoodsDispatch. These tests pin that structure: the wizard must mount that component
// rather than re-implement any of it, and the standalone form must keep every piece it had.
// End-to-end behaviour (one dispatch per session, double-click, Back/Continue) was additionally
// verified in a real browser — see the ticket's final report.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const wizard = read("components/daily-reports/ReportWizard.tsx");
const form = read("components/branches/accounts/RecordBranchDispatchForm.tsx");
const actions = read("app/actions.ts");
const dispatchPage = read("app/(app)/branches/accounts/dispatch/page.tsx");
const codeOnly = (src: string) => src.split("\n").filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("{/*") && !l.trim().startsWith("*")).join("\n");

describe("TEST 1: the old Step 2 is gone", () => {
  test("no Yes/No stock question, and no leftover receipt-confirmation UI", () => {
    const code = codeOnly(wizard);
    assert.doesNotMatch(code, /Did this branch receive products today|Yes, stock came in|No products|hasStock/);
    assert.doesNotMatch(code, /pendingDispatches|confirmDispatch|Confirm Received|getPendingDispatchesForBranchDate/);
  });

  test("stepper is still five steps, Step 2 titled 'Stock In' — no extra step was added", () => {
    const m = wizard.match(/const STEP_LABELS = \[(.*?)\];/)!;
    const labels = m[1].split(",").map((x) => x.trim().replace(/"/g, ""));
    assert.equal(labels.length, 5);
    assert.equal(labels[0], "Setup"); assert.equal(labels[1], "Stock In"); assert.equal(labels[4], "Review");
  });
});

describe("TEST 2 / 22: Step 2 renders the actual canonical form — not a copy", () => {
  test("the wizard imports and mounts RecordBranchDispatchForm", () => {
    assert.match(wizard, /import RecordBranchDispatchForm, \{[^}]*\} from "@\/components\/branches\/accounts\/RecordBranchDispatchForm";/);
    assert.match(wizard, /<RecordBranchDispatchForm\s/);
  });

  test("the wizard re-implements none of the form: no product rows, totals, balance math or dispatch actions of its own", () => {
    const code = codeOnly(wizard);
    assert.doesNotMatch(code, /ProductQuickEntry|bd-line-row|Add another product|CURRENT OUTSTANDING BALANCE|calculateLineTotal|applyCurrencySettlementDirection/);
    assert.doesNotMatch(code, /createBranchGoodsDispatch|updateBranchGoodsDispatch/);
  });

  test("no second Goods Dispatch form component exists anywhere", () => {
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
    const files = walk(path.join(__dirname, "../components")).filter((f) => f.endsWith(".tsx"));
    // "Total Goods Dispatched" is unique to the dispatch form (the Goods SETTLEMENT forms are
    // separate, pre-existing transactions with their own forms).
    const dispatchForms = files.filter((f) => /<span className="rl">Total Goods Dispatched<\/span>/.test(fs.readFileSync(f, "utf8")));
    assert.deepEqual(dispatchForms.map((f) => path.basename(f)), ["RecordBranchDispatchForm.tsx"]);
    assert.ok(!files.some((f) => /DailyReport.*Dispatch/i.test(path.basename(f))));
  });

  test("Branches → Goods Dispatched still mounts the same component", () => {
    assert.match(dispatchPage, /<RecordBranchDispatchForm branches=\{branches\}/);
  });
});

describe("TEST 3 & 4: Branch and Date come from Step 1 and cannot diverge", () => {
  test("the wizard passes its own Step 1 branchId/date into the form", () => {
    assert.match(wizard, /embedded=\{\{ branchId, date, onSaved: setDispatchSummary \}\}/);
  });

  test("embedded: branch/date are the wizard's values, and both fields stay visible but locked", () => {
    assert.match(form, /const branchId = embedded \? embedded\.branchId : ownBranchId;/);
    assert.match(form, /const date = embedded \? embedded\.date : ownDate;/);
    assert.match(form, /<select className="field" value=\{branchId\} disabled=\{!!embedded\}/);
    assert.match(form, /<input type="date" className="field num" value=\{date\} disabled=\{!!embedded\}/);
  });

  test("a changed Step 1 remounts the form (keyed on branch|date) — never a stale branch/date", () => {
    assert.match(wizard, /const dispatchKey = `\$\{branchId\}\|\$\{date\}`;/);
    assert.match(wizard, /key=\{dispatchKey\}/);
  });

  test("the date still goes through the canonical business-date parser server-side — no manual day/hour shifting anywhere", () => {
    assert.match(actions, /return \{ date: parseBusinessDate\(input\.date\), lines, totalValue, branch, warehouse \};/);
    assert.doesNotMatch(codeOnly(wizard), /setHours|\.setDate\(|getTimezoneOffset|86400|new Date\(/);
  });
});

describe("TEST 5–13: every section of the form is the single shared body, rendered in both places", () => {
  const bodyStart = form.indexOf("const body = (");
  const bodyEnd = form.indexOf("  if (embedded) {\n    return (");
  const body = form.slice(bodyStart, bodyEnd);

  test("the body is defined once and rendered by BOTH the embedded and the standalone branch", () => {
    assert.ok(bodyStart > 0 && bodyEnd > bodyStart);
    assert.equal(form.slice(bodyEnd).match(/\{body\}/g)?.length, 2);
  });

  for (const [name, re] of [
    ["5  Currency selector (CDF/USD) wired to handleCurrencyChange", /<select className="field" value=\{currency\} onChange=\{\(e\) => handleCurrencyChange\(e\.target\.value\)\}><option>CDF<\/option><option>USD<\/option><\/select>/],
    ["6  CURRENT OUTSTANDING BALANCE with CDF and USD", /CURRENT OUTSTANDING BALANCE[\s\S]*>CDF<[\s\S]*>USD</],
    ["7  Products header + Add another product", /PRODUCT \/ DESCRIPTION<\/div><div>QTY<\/div><div>UNIT PRICE[\s\S]*Add another product/],
    ["7  the same product selector", /<ProductQuickEntry/],
    ["8  per-row delete", /className="rm-line" onClick=\{\(\) => \{ setLines\(lines\.filter/],
    ["11 Total Goods Dispatched", /Total Goods Dispatched<\/span><span className="rv num">\{fmt\(totalValue\)\} \{currency\}/],
    ["12 New Outstanding Balance (CDF) and (USD)", /New Outstanding Balance \(CDF\)[\s\S]*New Outstanding Balance \(USD\)/],
    ["13 Notes", /<label className="field-label" style=\{\{ marginTop: 14 \}\}>Notes<\/label>\s*<textarea className="field" rows=\{2\} value=\{notes\}/],
  ] as const) test(name, () => assert.match(body, re));

  test("6 & 12: the balance comes from the one canonical source, and the new balance from the one canonical formula", () => {
    assert.match(form, /getBranchGoodsBalanceForForm\(branchId\)/);
    assert.match(form, /applyCurrencySettlementDirection\(currency === "CDF" \? totalValue : 0, currency === "USD" \? totalValue : 0, "both", rateNum \|\| null\)/);
    assert.equal(form.match(/getBranchGoodsBalanceForForm\(/g)?.length, 1);
  });

  test("9 & 10 & 11: one validateLines, one total formula — shared, not branched per mode", () => {
    assert.equal(form.match(/function validateLines\(\)/g)?.length, 1);
    assert.match(form, /"Quantity must be greater than zero for every product\."/);
    assert.match(form, /"Unit price must be greater than zero for every product\."/);
    assert.equal(form.match(/const totalValue = /g)?.length, 1);
    const validate = form.slice(form.indexOf("function validateLines()"), form.indexOf("async function save("));
    assert.doesNotMatch(codeOnly(validate), /embedded/);
  });

  test("the embedded title is the same 'Goods Dispatched' header (truck icon + h3)", () => {
    assert.match(form, /const title = <><Icon name="truck" size=\{20\} stroke=\{2\} \/><h3>\{editing && !embedded \? "Edit Goods Dispatch" : "Goods Dispatched"\}<\/h3><\/>;/);
  });

  test("Step 2 and the standalone form share the same full-screen workspace presentation (2026-09-24: FormWorkspace / .modal-ws), so the layout is identical", () => {
    assert.match(wizard, /<FormWorkspace\s/);
    assert.match(read("components/shared/FormWorkspace.tsx"), /className="modal modal-ws"/);
    assert.match(form, /className="modal modal-ws"/);
  });
});

describe("TEST 14–17: one transaction, same backend, no duplicates", () => {
  const save = form.slice(form.indexOf("async function save("), form.indexOf("useImperativeHandle(ref"));

  test("14: Continue drives the form's own save() — the same function the 'Save as draft' button calls", () => {
    assert.match(form, /useImperativeHandle\(ref, \(\) => \(\{ submit: save \}\)\);/);
    assert.match(form, /<button className="btn btn-primary" disabled=\{saving\} onClick=\{save\}>/);
    assert.match(wizard, /await dispatchFormRef\.current\?\.submit\(\)/);
  });

  test("14: save() has exactly one create call and one update call — the same two actions as always", () => {
    assert.equal(save.match(/createBranchGoodsDispatch\(/g)?.length, 1);
    assert.equal(save.match(/updateBranchGoodsDispatch\(/g)?.length, 1);
  });

  test("15: a double-click cannot start a second save — guarded in the wizard and in the form", () => {
    assert.match(wizard, /if \(advancing\) return;/);
    assert.match(wizard, /disabled=\{saving \|\| advancing \|\|/);
    assert.match(save, /if \(saving\) return false;/);
  });

  test("16: once saved, a repeat Continue updates THAT dispatch (or writes nothing if unchanged) — never a second create", () => {
    assert.match(save, /const target = embedded \? saved : dispatch;/);
    assert.match(save, /const res = target \? await updateBranchGoodsDispatch\(\{ id: target\.id, version: target\.version, \.\.\.input \}\) : await createBranchGoodsDispatch\(input\);/);
    assert.match(save, /if \(embedded && saved && saved\.key === key\) \{ embedded\.onSaved\(summaryOf\(saved\.id\)\); return true; \}/);
  });

  test("16: the form stays mounted across steps, so Back/Continue never gets a fresh form that would create again", () => {
    assert.match(wizard, /<div style=\{\{ display: step === 1 \? "block" : "none" \}\}>/);
  });

  test("16: the server's own duplicate-submit guard on createBranchGoodsDispatch is untouched", () => {
    const fn = actions.slice(actions.indexOf("export async function createBranchGoodsDispatch("), actions.indexOf("function branchGoodsDispatchSnapshot"));
    assert.match(fn, /recentSubmitWindow\(\)/);
    assert.match(fn, /DUPLICATE_SUBMIT_ERROR/);
    // 2026-09-23 "Branch Manager Daily Report — Stock In step": the gate is requireBranchDispatchRecorder
    // ("branches:create" OR "daily-reports:create", then the unchanged own-branch check).
    assert.match(fn, /requireBranchDispatchRecorder\("create"\)/);
    assert.match(fn, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, v\.branch\.id\)/);
  });

  test("17 / 18-reopen: the report's dispatch is found by its branch + business date, and reopening loads that draft instead of creating another", () => {
    const fn = actions.slice(actions.indexOf("export async function getDailyReportDispatchFormContext("), actions.indexOf("// The Branch Manager's own receipt acknowledgement"));
    assert.match(fn, /where: \{ branchId, date: parseBusinessDate\(date\), status: "draft", createdById: user\.id \}/);
    assert.match(wizard, /dispatch=\{dispatchContext\.existing\}/);
  });

  test("no schema change: no new stock-receipt/dispatch model, no dailyReportId bolted onto BranchGoodsDispatch", () => {
    const schema = read("database/prisma/schema.prisma");
    const model = schema.slice(schema.indexOf("model BranchGoodsDispatch {"), schema.indexOf("model BranchGoodsDispatchLine"));
    assert.doesNotMatch(codeOnly(model), /dailyReport/i);
    assert.doesNotMatch(schema, /model DailyReportGoodsDispatch|model DailyReportStockReceipt/);
  });

  test("createDailyReport creates no dispatch or stock row of its own — the Step 2 dispatch is the only stock transaction", () => {
    const fn = actions.slice(actions.indexOf("export async function createDailyReport("), actions.indexOf("export type { StockReceiptDispatchLine"));
    assert.doesNotMatch(fn, /branchGoodsDispatch\.create|stockReceipt\.create|stockMovement\.create/);
  });

  test("the form appears for exactly the users the save actions accept: daily-reports:create (the wizard's own gate) + own branch — no role default was widened", () => {
    // 2026-09-23 "Branch Manager Daily Report — Stock In step": a Branch Manager (daily-reports:create,
    // no branches:create) now gets this same form; the save path's gate is requireBranchDispatchRecorder.
    const fn = actions.slice(actions.indexOf("export async function getDailyReportDispatchFormContext("), actions.indexOf("// The Branch Manager's own receipt acknowledgement"));
    assert.match(fn, /requirePermission\("daily-reports", "create"\)/);
    assert.doesNotMatch(fn, /hasPermission\(user\.id, "branches", "create"\)/);
    assert.match(fn, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, branchId\)/);
    assert.match(wizard, /!dispatchContext\.canDispatch \?/);
    const helper = actions.slice(actions.indexOf("async function requireBranchDispatchRecorder("), actions.indexOf("export async function createBranchGoodsDispatch("));
    assert.match(helper, /hasPermission\(user\.id, "branches", action\)/); assert.match(helper, /hasPermission\(user\.id, "daily-reports", "create"\)/);
    assert.match(helper, /throw new Error\("You do not have permission to do this\."\)/);
  });
});

describe("TEST 18 & 19: the standalone Goods Dispatched form is unchanged", () => {
  test("same trigger button, same modal shell, same Cancel / Save as draft footer", () => {
    assert.match(form, /<button className="btn btn-primary" onClick=\{\(\) => setOpen\(true\)\}><Icon name="plus" className="ico" size=\{16\} \/>Goods Dispatch<\/button>/);
    assert.match(form, /<div className="overlay overlay-ws" onMouseDown=\{\(e\) => \{ if \(e\.target === e\.currentTarget\) setOpen\(false\); \}\}>\s*<div className="modal modal-ws">/);
    assert.match(form, /<button className="btn" onClick=\{\(\) => setOpen\(false\)\}>Cancel<\/button><div className="spacer" \/><button className="btn btn-primary" disabled=\{saving\} onClick=\{save\}>\{saving \? "Saving…" : editing \? "Save changes" : "Save as draft"\}<\/button>/);
  });

  test("standalone: branch/date are its own editable state, and it still closes, resets and toasts after saving", () => {
    assert.match(form, /const \[ownBranchId, setBranchId\] = useState\(dispatch\?\.branchId \?\? branches\[0\]\?\.id \?\? ""\);/);
    assert.match(form, /toast\(editing \? "Dispatch updated" : "Dispatch created as draft", "Submit it for approval when ready"\);/);
  });

  test("the embedded branch renders no Cancel/Save buttons of its own — the wizard's Back/Continue are the only navigation", () => {
    const embeddedBranch = form.slice(form.indexOf("  if (embedded) {\n    return ("), form.indexOf("return (\n    <>\n      {editing ?"));
    assert.doesNotMatch(embeddedBranch, /Save as draft|Cancel|modal-foot/);
  });

  test("both places get the product list from the one shared builder", () => {
    assert.match(dispatchPage, /getDispatchProductOptions\(\),/);
    assert.match(actions, /getDispatchProductOptions\(\),/);
  });
});

describe("TEST 20: Review shows the recorded Goods Dispatch itself", () => {
  test("Review reads the summary the form reported on save — products, qty × price, total, currency, new balances, notes", () => {
    // 2026-09-24 design system: the review block sits in a section card whose heading is "Goods Dispatched".
    assert.match(wizard, /<h4>Goods Dispatched<\/h4>/);
    assert.match(wizard, /dispatchSummary\.lines\.map/);
    assert.match(wizard, /Total Goods Dispatched/);
    assert.match(wizard, /dispatchSummary\.balanceAfterCdf/);
    assert.match(wizard, /dispatchSummary\.notes/);
    assert.doesNotMatch(codeOnly(wizard), /Stock Receipts|Stock Received/);
  });

  test("the summary is built from the exact input that was saved, with the same line-total helper", () => {
    assert.match(form, /lines: input\.lines\.map\(\(l\) => \(\{ productName: l\.productName, quantity: l\.quantity, unitPrice: l\.unitPrice, total: calculateLineTotal\(l\.quantity, l\.unitPrice\) \}\)\),/);
  });
});

describe("Steps 3–5 of the wizard are untouched", () => {
  test("Branch Payment, Expenses and the final submit are exactly as before", () => {
    assert.match(wizard, /computeBranchPaymentEffect\(balance\.balanceCdf, balance\.balanceUsd, cdfVal, usdVal, rateVal \|\| null\)/);
    assert.match(wizard, /payment: hasPayment \? \{ amountCdf: cdfVal, amountUsd: usdVal, exchangeRate: rateVal, method, referenceNumber, notes: paymentNotes \} : undefined,/);
    assert.match(wizard, /Add another expense/);
  });
});
