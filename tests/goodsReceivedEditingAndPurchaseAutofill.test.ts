// 2026-10-17 — three owner requirements, one file:
//  (1) "Goods Received" (the branch-side name of a Branch Goods Dispatch) and its related Branch
//      Payment stay editable until approved; approval locks them; stale forms cannot overwrite.
//  (2) A Branch Manager cannot change product prices on the branch side (Receive Goods / Goods
//      Settlement): read-only in the form AND discarded by the server for that role; Admin-side
//      users keep editing prices before approval; accounting/costing untouched.
//  (3) The Supplier Purchase form autofills a picked product's unit price from its most recent
//      ELIGIBLE purchase (latest non-voided line with a real unit cost), editable, never invented.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { BRANCH_DISPATCH_EDITABLE_STATUSES, BRANCH_MANAGER_ROLE_KEY, isBranchDispatchEditable, isBranchManagerRole, lockSettlementUnitValues, resolveHeadOfficeDispatchPrices } from "../lib/branchPriceLock";
import { defaultLastPurchasePriceIn, lastPurchasePrice } from "../lib/productDefaultPrice";

const code = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const fnBody = (src: string, fn: string) => { const a = src.indexOf(`export async function ${fn}`); assert.ok(a >= 0, fn); return src.slice(a, src.indexOf("\n}\n", a)); };
const actions = code("app/actions.ts");

describe("(1) Goods Received editable before approval, locked after", () => {
  test("the editable statuses are everything before approval, shared by server and UI", () => {
    assert.deepEqual([...BRANCH_DISPATCH_EDITABLE_STATUSES], ["draft", "submitted", "rejected"]);
    for (const s of ["draft", "submitted", "rejected"]) assert.equal(isBranchDispatchEditable(s), true, s);
    for (const s of ["approved", "cancelled", "", "APPROVED"]) assert.equal(isBranchDispatchEditable(s), false, s);
    assert.doesNotMatch(actions, /^export const /m, "a 'use server' module exports only async functions — the constant lives in lib/branchPriceLock.ts");
  });
  test("updateBranchGoodsDispatch: edits the SAME record in place (status-guarded updateMany + version), keeps a submitted record pending, refuses approved with a clear message", () => {
    const upd = fnBody(actions, "updateBranchGoodsDispatch");
    assert.match(upd, /if \(!\(BRANCH_DISPATCH_EDITABLE_STATUSES as readonly string\[\]\)\.includes\(existing\.status\)\) return \{ ok: false, error: existing\.status === "approved" \? "This dispatch is approved and locked\. Unapprove it first to make changes\." : "Only draft, submitted or rejected dispatches can be edited\." \};/);
    // Daily-reports-only recorders (no branches:edit) keep the pre-existing rule: own DRAFTS only.
    assert.match(upd, /if \(viaDailyReport && \(existing\.createdById !== user\.id \|\| existing\.status !== "draft"\)\) return \{ ok: false, error: "You can only edit a draft dispatch you recorded yourself\." \};/);
    // Audit fix 2026-10-17: the claim matches the EXACT status read in this call plus the form's version, and
    // every lifecycle action bumps the version — see tests/branchDispatchEditRacesAndRateLock.test.ts for the
    // real-database races.
    assert.match(upd, /where: \{ id: input\.id, version: input\.version, status: existing\.status \}/, "the write itself is guarded by the observed status AND version");
    for (const [fn, re] of [
      ["submitBranchGoodsDispatch", /data: \{ status: "submitted", submittedAt: new Date\(\), version: \{ increment: 1 \} \}/],
      ["approveBranchGoodsDispatch", /data: \{ status: "approved", approvedById: user\.id, approvedAt: new Date\(\), version: \{ increment: 1 \} \}/],
      ["unapproveBranchGoodsDispatch", /data: \{ status: "submitted", approvedById: null, approvedAt: null, version: \{ increment: 1 \} \}/],
      ["rejectBranchGoodsDispatch", /rejectionReason: reason \|\| "", version: \{ increment: 1 \} \}/],
      ["cancelBranchGoodsDispatch", /cancellationReason: reason \|\| "", version: \{ increment: 1 \} \}/],
    ] as const) assert.match(fnBody(actions, fn), re, `${fn} bumps the optimistic-concurrency token`);
    assert.match(upd, /if \(claim\.count === 0\) throw new RejectedError\(STALE_VERSION_ERROR\);/);
    assert.match(upd, /status: existing\.status === "submitted" \? "submitted" : "draft", rejectedById: null, rejectedAt: null, rejectionReason: "",/);
    assert.match(upd, /version: \{ increment: 1 \},/);
    assert.match(upd, /tx\.branchGoodsDispatchLine\.deleteMany\(\{ where: \{ dispatchId: input\.id \} \}\);[\s\S]*tx\.stockMovement\.deleteMany\(\{ where: \{ dispatchId: input\.id \} \}\);/, "full replace of lines + draft stock movements — never a second record");
    assert.match(upd, /auditChange\(\s*user\.id, "update", "BranchGoodsDispatch"/, "audit history preserved");
    assert.doesNotMatch(upd, /branchGoodsDispatch\.create\(/, "an edit never creates a duplicate transaction");
  });
  test("approval workflow unchanged: only a submitted dispatch can be approved; approval still re-checks Central Stock; unapprove is the only way back", () => {
    const appr = fnBody(actions, "approveBranchGoodsDispatch");
    assert.match(appr, /requirePermission\("branches", "approve"\)/);
    assert.match(appr, /if \(current\.status !== "submitted"\) throw new RejectedError\("Only submitted dispatches can be approved\."\);/);
    assert.match(appr, /checkCentralStockAvailability/);
    assert.match(fnBody(actions, "submitBranchGoodsDispatch"), /if \(existing\.status !== "draft"\) return \{ ok: false, error: "Only draft dispatches can be submitted\." \};/);
    assert.match(fnBody(actions, "unapproveBranchGoodsDispatch"), /requirePermission\("branches", "approve"\)/); // 2026-11-05: reversing an approval needs branches:approve
  });
  test("UI: the Edit action shows for every pre-approval status through the shared predicate; approved shows Unapprove only", () => {
    const row = code("components/branches/accounts/BranchDispatchRowActions.tsx");
    assert.match(row, /import \{ isBranchDispatchEditable \} from "@\/lib\/branchPriceLock";/);
    // 2026-11-05: a Branch Manager sees Edit on their OWN draft too (row.mine) — admin-side visibility (canEdit) is unchanged.
    assert.match(row, /\{isBranchDispatchEditable\(row\.status\) && \(canEdit \|\| \(row\.mine && row\.status === "draft"\)\) && \(\s*<RecordBranchDispatchForm/);
    assert.doesNotMatch(row, /\["draft", "rejected"\]\.includes\(row\.status\) && canEdit && \(\s*<RecordBranchDispatchForm/);
    assert.match(row, /row\.status === "approved" && canApprove && <button className="icon-btn" title="Unapprove to edit/); // 2026-11-05: unapprove is an approver's control
  });
  test("related payment (Branch Payment): editable while pending/unlocked, locked after approval — server and UI, unchanged and pinned", () => {
    const upd = fnBody(actions, "updateBranchPayment");
    assert.match(upd, /requireBranchTxnEditor\("edit"\)/); // 2026-11-05: branches:edit, or a Branch Manager's OWN pending record
    assert.match(upd, /if \(existing\.locked\) return \{ ok: false, error: "This payment is approved and locked\. Unapprove it first to make changes\." \};/);
    assert.match(upd, /version/);
    const tbl = code("components/branches/accounts/BranchPaymentsTable.tsx");
    assert.match(tbl, /\{!row\.locked && \(canEdit \|\| \(row\.mine && row\.status === "pending"\)\) && \(/);
    assert.match(fnBody(actions, "approveBranchPayment"), /requirePermission\("branches", "approve"\)/);
  });
});

describe("(2) Branch Managers cannot change prices — server rule", () => {
  const central = new Map([["cement", { unitCost: 25000, currency: "CDF" }], ["diesel", { unitCost: 1.5, currency: "USD" }], ["zero", { unitCost: 0, currency: "CDF" }]]);
  test("role key is the one the whole /branch-manager surface uses", () => {
    assert.equal(BRANCH_MANAGER_ROLE_KEY, "branch_manager");
    assert.equal(isBranchManagerRole("branch_manager"), true); assert.equal(isBranchManagerRole("admin"), false); assert.equal(isBranchManagerRole(null), false);
    const access = code("lib/branchManagerAccess.ts");
    assert.match(access, /export const BRANCH_MANAGER_ROLE_KEY = "branch_manager";/);
    assert.match(access, /\(\(same: typeof PRICE_LOCK_ROLE_KEY\) => same\)\(BRANCH_MANAGER_ROLE_KEY\);/, "the two literals are tied at the type level");
  });
  test("a new line takes the CURRENT Central price in the dispatch currency; the client's own price is discarded", () => {
    const r = resolveHeadOfficeDispatchPrices([{ productId: "cement", productName: "Cement", quantity: 10, unitPrice: 1 }], [], central, "CDF", null);
    assert.deepEqual(r, { ok: true, lines: [{ productId: "cement", productName: "Cement", quantity: 10, unitPrice: 25000 }] });
    const r2 = resolveHeadOfficeDispatchPrices([{ productId: "cement", productName: "Cement", quantity: 10, unitPrice: 999999 }], [], central, "CDF", 2800);
    assert.ok(r2.ok && r2.lines[0].unitPrice === 25000, "an inflated/deflated client price never survives");
  });
  test("other-currency Central price is converted at the dispatch's own rate (same rounding as every other default); no rate → explicit error, never a bare number", () => {
    const r = resolveHeadOfficeDispatchPrices([{ productId: "diesel", productName: "Diesel", quantity: 2 }], [], central, "CDF", 2800);
    assert.ok(r.ok); assert.equal(r.lines[0].unitPrice, 4200);
    const r2 = resolveHeadOfficeDispatchPrices([{ productId: "cement", productName: "Cement", quantity: 1 }], [], central, "USD", 2800);
    assert.ok(r2.ok); assert.equal(r2.lines[0].unitPrice, 8.93);
    const r3 = resolveHeadOfficeDispatchPrices([{ productId: "diesel", productName: "Diesel", quantity: 2 }], [], central, "CDF", null);
    assert.deepEqual(r3, { ok: false, error: "Diesel's Head Office price is in USD and no company exchange rate is set to express it in CDF — Head Office must set the current exchange rate first." });
  });
  test("no Central price (never costed, or 0) → explicit error; a free-text line → explicit error; blank rows are skipped", () => {
    assert.deepEqual(resolveHeadOfficeDispatchPrices([{ productId: "nails", productName: "Nails", quantity: 1 }], [], central, "CDF", null), { ok: false, error: "Nails has no Head Office (Central Stock) price yet — Head Office must set its price before it can be received." });
    assert.equal(resolveHeadOfficeDispatchPrices([{ productId: "zero", productName: "Zero", quantity: 1 }], [], central, "CDF", null).ok, false);
    assert.deepEqual(resolveHeadOfficeDispatchPrices([{ productId: null, productName: "Loose item", quantity: 1, unitPrice: 5 }], [], central, "CDF", null), { ok: false, error: 'Select a registered product for "Loose item" — prices are set by Head Office, so free-text lines can\'t be received.' });
    const r = resolveHeadOfficeDispatchPrices([{ productId: null, productName: "   ", quantity: 0 }, { productId: "cement", productName: "Cement", quantity: 3 }], [], central, "CDF", null);
    assert.ok(r.ok); assert.equal(r.lines.length, 1);
  });
  test("editing an existing record: a line already on it keeps ITS stored price (Head Office's figure) even if Central has since moved; new lines take Central", () => {
    const existing = [{ productId: "cement", unitPrice: 24000 }, { productId: "old", unitPrice: 0 }];
    const r = resolveHeadOfficeDispatchPrices([{ productId: "cement", productName: "Cement", quantity: 99, unitPrice: 1 }, { productId: "diesel", productName: "Diesel", quantity: 1 }], existing, central, "USD", 2800);
    assert.ok(r.ok);
    assert.equal(r.lines[0].unitPrice, 24000, "stored price kept; the quantity edit never reprices");
    assert.equal(r.lines[1].unitPrice, 1.5, "new line → Central");
    assert.equal(resolveHeadOfficeDispatchPrices([{ productId: "old", productName: "Old", quantity: 1 }], existing, central, "CDF", null).ok, false, "a stored 0 is not a price");
  });
  test("duplicate product lines (allowed by the form and validator): stored prices are matched per product IN ORDER — the k-th line takes the k-th stored price, extra lines are new (Central), never a borrowed price", () => {
    const existing = [{ productId: "cement", unitPrice: 24000 }, { productId: "cement", unitPrice: 23000 }];
    const r = resolveHeadOfficeDispatchPrices([
      { productId: "cement", productName: "Cement", quantity: 1, unitPrice: 1 }, { productId: "cement", productName: "Cement", quantity: 2, unitPrice: 1 }, { productId: "cement", productName: "Cement", quantity: 3, unitPrice: 1 },
    ], existing, central, "CDF", null);
    assert.ok(r.ok); assert.deepEqual(r.lines.map((l) => l.unitPrice), [24000, 23000, 25000]);
    const s = lockSettlementUnitValues([{ productId: "a", productName: "A", quantity: 1, unitCost: 9 }, { productId: "a", productName: "A", quantity: 1, unitCost: 9 }, { productId: "a", productName: "A", quantity: 1, unitCost: 9 }], [{ productId: "a", unitCost: 300 }, { productId: "a", unitCost: 310 }]);
    assert.deepEqual(s.map((l) => l.unitCost), [300, 310, undefined]);
    // Neither the validator nor the form forbids two lines of one product (pinned so a later rule is deliberate).
    const validate = actions.slice(actions.indexOf("async function validateBranchDispatchInput"), actions.indexOf("async function requireBranchDispatchRecorder"));
    assert.doesNotMatch(validate, /duplicate|new Set\(/);
  });
  test("settlement counterpart: client unit values are dropped (server default applies), stored values on the record are kept", () => {
    const out = lockSettlementUnitValues(
      [{ productId: "a", productName: "A", quantity: 1, unitCost: 5 }, { productId: "b", productName: "B", quantity: 2, unitCost: 7 }, { productId: null, productName: "", quantity: 0, unitCost: 1 }],
      [{ productId: "a", unitCost: 300 }],
    );
    assert.deepEqual(out, [{ productId: "a", productName: "A", quantity: 1, unitCost: 300 }, { productId: "b", productName: "B", quantity: 2 }, { productId: null, productName: "", quantity: 0 }]);
  });
  test("server wiring: create/update dispatch run the lock for the Branch Manager role BEFORE validation; settlement create/update drop the manager's unit values; every other role untouched", () => {
    const helper = actions.slice(actions.indexOf("async function applyHeadOfficePricesForBranchManager"), actions.indexOf("export async function createBranchGoodsDispatch"));
    assert.match(helper, /if \(user\.roleRef\?\.key !== BRANCH_MANAGER_ROLE_KEY\) return \{ ok: true, input \};/);
    assert.match(helper, /const companyRate = await companyRateForBranchManager\(\);\s*const central = await getCentralStockPrices\(\);\s*const r = resolveHeadOfficeDispatchPrices\(input\.lines \?\? \[\], existingLines, central, currency, companyRate\);/, "the COMPANY rate, never input.exchangeRate, converts a protected price");
    assert.match(helper, /exchangeRate: companyRate \?\? undefined, lines: r\.lines/, "the authoritative rate is snapshotted onto the record");
    assert.doesNotMatch(helper, /input\.exchangeRate/);
    assert.match(actions, /async function companyRateForBranchManager\(\): Promise<number \| undefined> \{\s*const row = await getCurrentExchangeRate\(\);\s*return row && row\.rate > 0 \? row\.rate : undefined;/);
    const create = fnBody(actions, "createBranchGoodsDispatch"), update = fnBody(actions, "updateBranchGoodsDispatch");
    assert.match(create, /if \(input\.branchId\) \{ const early = await checkBranchAccess\(user\.id, user\.roleRef\?\.key, input\.branchId\); if \(early\) return early; \}\s*const priced = await applyHeadOfficePricesForBranchManager\(user, input, \[\]\);\s*if \(!priced\.ok\) return priced;\s*input = priced\.input;\s*const v = await validateBranchDispatchInput\(input\);/, "branch access is checked BEFORE the lock shapes the lines");
    assert.match(update, /const priced = await applyHeadOfficePricesForBranchManager\(user, input, existing\.currency === input\.currency \? existing\.lines : \[\]\);\s*if \(!priced\.ok\) return priced;\s*input = \{ \.\.\.input, exchangeRate: priced\.input\.exchangeRate, lines: priced\.input\.lines \};\s*const v = await validateBranchDispatchInput\(input\);/, "the update path keeps id/version, takes the lock's rate snapshot, and keeps stored prices only while the currency is unchanged");
    assert.match(fnBody(actions, "createBranchGoodsSettlement"), /if \(user\.roleRef\?\.key === BRANCH_MANAGER_ROLE_KEY\) input = \{ \.\.\.input, exchangeRate: await companyRateForBranchManager\(\), lines: lockSettlementUnitValues\(input\.lines \?\? \[\], \[\]\) \};\s*const v = await validateBranchSettlementInput\(input\);/);
    assert.match(fnBody(actions, "updateBranchGoodsSettlement"), /if \(user\.roleRef\?\.key === BRANCH_MANAGER_ROLE_KEY\) input = \{ \.\.\.input, exchangeRate: await companyRateForBranchManager\(\), lines: lockSettlementUnitValues\(input\.lines \?\? \[\], existing\.currency === input\.currency \? existing\.lines : \[\]\) \};\s*const v = await validateBranchSettlementInput\(input\);/);
    // Permissions untouched: the recorder guard is the pre-existing one, no new grant.
    assert.match(create, /requireBranchDispatchRecorder\("create"\)/); assert.match(update, /requireBranchDispatchRecorder\("edit"\)/);
  });
  test("accounting untouched: approval, costing, valuation and the Central gate never see the lock helpers", () => {
    for (const fn of ["approveBranchGoodsDispatch", "approveBranchGoodsSettlement", "approveSupplierGoodsSettlement", "createCustomerSale"]) assert.doesNotMatch(fnBody(actions, fn), /resolveHeadOfficeDispatchPrices|lockSettlementUnitValues|applyHeadOfficePricesForBranchManager/, fn);
    for (const f of ["lib/stockCosting.ts", "lib/centralStockPrice.ts", "lib/declarerStockCost.ts", "lib/branchStockValuation.ts", "lib/metrics.ts", "lib/currencySettlementMath.ts"]) assert.doesNotMatch(code(f), /branchPriceLock/, f);
    assert.match(actions.slice(actions.indexOf("async function resolveBranchSettlementLineCosts")), /const defaultCost = opt\.centralUnitCost \?\? 0;[\s\S]*has no Central Stock price yet/, "the settlement default itself is unchanged");
  });
});

describe("(2) Branch Managers cannot change prices — UI", () => {
  test("Receive Goods form: price field read-only + disabled under lockPrices, with the Head Office note; the Admin page never passes lockPrices", () => {
    const form = code("components/branches/accounts/RecordBranchDispatchForm.tsx");
    assert.match(form, /lockPrices\?: boolean;/);
    assert.match(form, /onChange=\{\(e\) => \{ if \(lockPrices\) return; setLines\(lines\.map\(\(x, j\) => j === i \? \{ \.\.\.x, unitPrice: e\.target\.value, autoFilled: false \} : x\)\); setError\(null\); \}\}/);
    assert.match(form, /readOnly=\{lockPrices\} disabled=\{lockPrices\} aria-readonly=\{lockPrices \|\| undefined\}/);
    assert.match(form, /"No Head Office price yet" : "Price set by Head Office"/);
    assert.match(form, /return lockPrices \? `\$\{l\.productName\.trim\(\)\} has no Head Office price yet — Head Office must set its price before it can be received\.` : "Unit price must be greater than zero for every product\.";/);
    assert.match(form, /value=\{exchangeRate\} onChange=\{\(e\) => \{ if \(lockPrices\) return; setExchangeRate\(e\.target\.value\); \}\} placeholder=\{lockPrices \? "Company rate" : "e\.g\. 3000"\} readOnly=\{lockPrices\} disabled=\{lockPrices\}/, "the rate is the company's for the manager — shown, not typed");
    // quantity entry stays the manager's
    assert.match(form, /<input className="field num" placeholder="Qty" value=\{l\.quantity\} onChange=\{\(e\) => \{ setLines\(/);
    const bm = code("app/(app)/branch-manager/receive-goods/page.tsx"), admin = code("app/(app)/branches/accounts/dispatch/page.tsx");
    assert.match(bm, /<RecordBranchDispatchForm [^>]*lockPrices \/>/); assert.match(bm, /<BranchDispatchesTable [^>]*lockPrices \/>/);
    assert.doesNotMatch(admin, /lockPrices/, "Admin keeps editable prices before approval");
    for (const f of ["components/branches/accounts/BranchDispatchesTable.tsx", "components/branches/accounts/BranchDispatchRowActions.tsx"]) assert.match(code(f), /lockPrices=\{lockPrices\}/, `${f} passes it through to the edit form`);
  });
  test("Goods Settlement form (branch-side return): unit value read-only under lockPrices; BM page passes it, Admin page does not", () => {
    const form = code("components/branches/accounts/RecordBranchGoodsSettlementForm.tsx");
    assert.match(form, /\{!lockPrices\s*\? <input className="num" style=\{\{ textAlign: "right" \}\} placeholder="0" value=\{l\.unitCost\} onChange=\{\(e\) => \{ updateLine\(i, \{ unitCost: e\.target\.value \}\); setError\(null\); \}\} \/>\s*: <input className="num" style=\{\{ textAlign: "right" \}\} placeholder="Set by Head Office" value=\{l\.unitCost\} readOnly disabled aria-readonly title="Unit values are set by Head Office" \/>\}/, "the Admin input byte-identical to before; a locked variant for the manager");
    assert.match(form, /value=\{exchangeRate\} onChange=\{\(e\) => \{ if \(lockPrices\) return; setExchangeRate\(e\.target\.value\); setError\(null\); \}\} placeholder=\{lockPrices \? "Company rate" : "e\.g\. 2290"\} readOnly=\{lockPrices\} disabled=\{lockPrices\}/);
    const bm = code("app/(app)/branch-manager/goods-settlement/page.tsx"), admin = code("app/(app)/branches/accounts/goods-settlement/page.tsx");
    assert.match(bm, /<RecordBranchGoodsSettlementForm [^>]*lockPrices \/>/); assert.match(bm, /<BranchGoodsSettlementsTable [^>]*lockPrices \/>/);
    assert.doesNotMatch(admin, /lockPrices/);
    for (const f of ["components/branches/accounts/BranchGoodsSettlementsTable.tsx", "components/branches/accounts/BranchGoodsSettlementRowActions.tsx"]) assert.match(code(f), /lockPrices=\{lockPrices\}/, f);
  });
  test("receipt confirmation and discrepancy paths are untouched: confirmBranchGoodsDispatchReceipt takes ids only (no price can ride along)", () => {
    assert.match(actions, /export async function confirmBranchGoodsDispatchReceipt\(ids: string\[\]\)/);
  });
});

describe("(3) Supplier Purchase: autofill the last eligible purchase price", () => {
  test("eligibility is the canonical lookup: latest NON-VOIDED line with a real unit cost for that exact product, newest first", () => {
    const dist = code("lib/distribution.ts");
    const q = dist.slice(dist.indexOf("export async function getLatestPurchasePriceByProduct"), dist.indexOf("export async function getDispatchProductOptions"));
    assert.match(q, /where: \{ productId: \{ not: null \}, unitCost: \{ gt: 0 \}, purchase: \{ voidedAt: null \} \}/);
    assert.match(q, /orderBy: \[\{ purchase: \{ date: "desc" \} \}, \{ purchase: \{ createdAt: "desc" \} \}, \{ id: "desc" \}\]/);
    assert.match(q, /if \(!l\.productId \|\| map\.has\(l\.productId\)\) continue;/, "first (newest) wins per product");
    // Purchases have no approval lifecycle (void is their one terminal state) — pinned so a future
    // status would have to be added to this filter deliberately.
    assert.match(code("database/prisma/schema.prisma"), /Purchases have no draft\/approval lifecycle/);
  });
  test("getPurchaseProductOptions carries lastPurchasePrice/lastPurchaseCurrency and NO Central price; the Purchases page uses it", () => {
    const dist = code("lib/distribution.ts");
    const b = dist.slice(dist.indexOf("export async function getPurchaseProductOptions"), dist.indexOf("// THE current Central Stock price"));
    assert.match(b, /getLatestPurchasePriceByProduct\(\),/); assert.match(b, /lastPurchasePrice: lp\?\.unitCost, lastPurchaseCurrency: lp\?\.currency/);
    assert.doesNotMatch(b, /getCentralStockPrices|centralUnitCost/);
    const page = code("app/(app)/suppliers/purchases/page.tsx");
    assert.match(page, /import \{ getPurchaseProductOptions \} from "@\/lib\/distribution";/); assert.match(page, /getPurchaseProductOptions\(\),/);
    assert.doesNotMatch(page, /prisma\.product\.findMany/);
  });
  test("defaultLastPurchasePriceIn: same currency → the price; other currency → converted at the form rate with the shared rounding; no rate / no history / baseCost-only → null", () => {
    assert.equal(defaultLastPurchasePriceIn({ lastPurchasePrice: 12500, lastPurchaseCurrency: "CDF" }, "CDF", null), 12500);
    assert.equal(defaultLastPurchasePriceIn({ lastPurchasePrice: 12500, lastPurchaseCurrency: "CDF" }, "USD", 2500), 5);
    assert.equal(defaultLastPurchasePriceIn({ lastPurchasePrice: 1.5, lastPurchaseCurrency: "USD" }, "CDF", 2800), 4200);
    assert.equal(defaultLastPurchasePriceIn({ lastPurchasePrice: 1.5, lastPurchaseCurrency: "USD" }, "CDF", null), null, "no rate → never the bare USD number under FC");
    assert.equal(defaultLastPurchasePriceIn({ lastPurchasePrice: 1.5, lastPurchaseCurrency: "USD" }, "CDF", 0), null);
    assert.equal(defaultLastPurchasePriceIn({ baseCost: 900, currency: "CDF" }, "CDF", null), null, "catalog base cost is NOT a purchase price");
    assert.equal(defaultLastPurchasePriceIn({ lastPurchasePrice: 0, lastPurchaseCurrency: "CDF" }, "CDF", null), null);
    assert.equal(defaultLastPurchasePriceIn(undefined, "CDF", null), null);
    assert.equal(lastPurchasePrice({ lastPurchasePrice: 3, lastPurchaseCurrency: "EUR" }), null, "unknown currency is never copied");
  });
  test("form wiring: autofill ONLY when a row's product changes; manual prices survive unrelated edits and row add/remove; no async lookup", () => {
    const form = code("components/suppliers/RecordPurchaseForm.tsx");
    assert.match(form, /import \{ defaultLastPurchasePriceIn \} from "@\/lib\/productDefaultPrice";/);
    const fn = form.slice(form.indexOf("function autofillChangedProducts"), form.indexOf("function updateLines"));
    assert.match(fn, /if \(next\.length !== lines\.length\) return next;/, "adding/removing a row never re-prices anything");
    assert.match(fn, /if \(!l\.productId \|\| lines\[i\]\?\.productId === l\.productId\) return l;/, "same product → the typed price stays");
    assert.match(fn, /const price = defaultLastPurchasePriceIn\(product, currency as "CDF" \| "USD", rateNum\);\s*return \{ \.\.\.l, unitCost: price != null \? String\(price\) : "" \};/, "no eligible history → empty, never the previous product's price");
    assert.match(form, /function updateLines\(incoming: PurchaseLine\[\]\) \{\s*const next = autofillChangedProducts\(incoming\);\s*setLines\(next\);/);
    assert.doesNotMatch(fn, /await|fetch|get[A-Z]\w*\(/, "options come with the page — nothing can land late for the wrong product");
    // The price stays an ordinary editable input in the shared line editor.
    assert.match(code("components/suppliers/TransactionProductLines.tsx"), /<input className="field num" placeholder="0" value=\{l\.unitCost\} onChange=\{\(e\) => updateLine\(i, \{ unitCost: e\.target\.value \}\)\} \/>/);
    // Saving a purchase never writes the product's base cost or any historical purchase.
    const create = fnBody(actions, "createSupplierPurchase"), update = fnBody(actions, "updateSupplierPurchase");
    for (const b of [create, update]) { assert.doesNotMatch(b, /product\.update\(|baseCost:/); }
    assert.doesNotMatch(update, /supplierPurchase\.create\(/);
  });
  test("the Purchase form still never reads a Central price (before-Central rule intact)", () => {
    for (const f of ["components/suppliers/RecordPurchaseForm.tsx", "components/suppliers/TransactionProductLines.tsx"]) assert.doesNotMatch(code(f), /centralUnitCost|defaultCentralPriceIn|getCentralStockPrices/, f);
  });
});
