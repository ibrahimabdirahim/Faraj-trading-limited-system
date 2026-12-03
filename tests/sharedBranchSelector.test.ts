// 2026-12-03 — ONE branch selector for Transport Payment, Driver Other Payment and General Expense: the same component, label, default option, branch source and note; no private <select> left behind.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const src = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const forms = ["components/suppliers/RecordTransportPaymentForm.tsx", "components/suppliers/PayTransportButton.tsx", "components/suppliers/EditDriverPaymentButton.tsx", "components/expenses/NewExpenseForm.tsx"];

test("every 'paid by branch' control renders the shared PaidByBranchField → BranchSelector, and none keeps its own <select>", () => {
  for (const f of forms) {
    const s = src(f);
    assert.match(s, /import PaidByBranchField from "@\/components\/shared\/PaidByBranchField"/, f);
    assert.match(s, /<PaidByBranchField /, f);
    assert.doesNotMatch(s, /None — company cash/, `${f}: no private default option`);
    assert.doesNotMatch(s, /id="exp-paid-by"/, f);
  }
  const field = src("components/shared/PaidByBranchField.tsx"), sel = src("components/shared/BranchSelector.tsx");
  assert.match(field, /<BranchSelector /); assert.doesNotMatch(field, /<select/);
  assert.match(sel, /COMPANY_CASH_OPTION_LABEL = "None — company cash \(Available Cash\)"/);
  assert.match(sel, /<select id=\{id\} className="field"/); assert.match(sel, /\{b\.name\}/, "the plain branch name, never an id or prefix");
});

test("the branch list is one query everywhere: active real branches, the caller's own branch access, in sort order", () => {
  const same = /prisma\.branch\.findMany\(\{ where: \{ type: "branch", active: true, \.\.\.branchIdWhere\(access\) \}, orderBy: \{ sortOrder: "asc" \}, select: \{ id: true, name: true \} \}\)/;
  assert.match(src("app/actions.ts"), same, "the Transport / Driver payment options");
  assert.match(src("app/(app)/finance/expenses/page.tsx"), same, "the General Expense page");
  assert.match(src("app/(app)/finance/expenses/[id]/page.tsx"), same, "the expense edit page");
});

test("the branch selector sits where Supplier Payment's does — after the method / reference fields, directly BEFORE Notes — with the same structure; the Purchase form has none", () => {
  const before = (file: string, notes: RegExp) => { const s = src(file); const n = s.search(notes), f = s.indexOf("<PaidByBranchField"); assert.ok(n > -1 && f > -1 && f < n, `${file}: the selector comes before Notes`); };
  before("components/suppliers/RecordTransportPaymentForm.tsx", /<label className="field-label">Notes<\/label>/);
  before("components/suppliers/PayTransportButton.tsx", /<label className="field-label">\{isOther \? "Payment details \*" : "Notes"\}<\/label>/);
  before("components/suppliers/EditDriverPaymentButton.tsx", /<label className="field-label">Payment details \*<\/label>/);
  before("components/expenses/NewExpenseForm.tsx", /<h4>Notes<\/h4>/);
  const reference = src("components/suppliers/PaySupplierForm.tsx"), sel = src("components/shared/BranchSelector.tsx");
  assert.match(reference, /<div className="fg" style=\{\{ marginBottom: 16 \}\}><label className="field-label">Branch \(optional\)<\/label>/, "the reference structure");
  assert.match(sel, /className=\{className \?\? "fg"\} style=\{\{ marginBottom: 16 \}\}/, "same fg wrapper and 16px bottom margin");
  assert.match(sel, /<select id=\{id\} className="field"/, "same .field select");
  assert.match(sel, /\{value && <div className="t-sub" style=\{\{ marginTop: 6 \}\} data-testid="branch-attribution-note">/, "the note appears only once a branch is chosen, like Supplier Payment");
  assert.match(sel, /None — company cash \(Available Cash\)/, "the company-cash default option is preserved");
  assert.doesNotMatch(src("components/suppliers/RecordPurchaseForm.tsx"), /BranchSelector|PaidByBranchField/, "no branch selector is introduced into the Purchase form");
});
