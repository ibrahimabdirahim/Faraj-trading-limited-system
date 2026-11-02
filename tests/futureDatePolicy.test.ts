// 2026-10-05 FUTURE TRANSACTION DATE POLICY (lib/futureDatePolicy.ts, docs §9). An ACTUAL
// transaction cannot be dated after the current Africa/Lubumbashi business date; the server is the
// authority. Opening balances, due / arrival dates, tasks, goals and valuation periods keep
// accepting future dates. An existing future-dated record is never rewritten and can still be
// edited while its date is left alone or moved to today or earlier.
import { setSessionToken, restoreNextStub } from "./nextRequestStub";
import { test, describe, before, after, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { prisma } from "../lib/db";
import { futureBusinessDateError, futureTransactionDateError } from "../lib/futureDatePolicy";
import { parseBusinessDate, formatBusinessDateInput } from "../lib/businessDate";
import { todayInZone } from "../lib/format";
import { getAvailableCash } from "../lib/metrics";

const TZ = "Africa/Lubumbashi";
const root = path.join(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
const code = (f: string) => read(f).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
const MSG = /^Transaction date cannot be in the future\. Current business date is \d{2} \w{3} \d{4}\.$/;
const shift = (d: string, days: number) => formatBusinessDateInput(new Date(parseBusinessDate(d).getTime() + days * 86_400_000));
afterEach(() => mock.timers.reset());

// Every action that records an actual transaction. `null` = create; a model name = update.
const GUARDED: Record<string, string | null> = {
  createGoodsReceipt: null, updateGoodsReceipt: "goodsReceipt", createSupplierPurchase: null, updateSupplierPurchase: "supplierPurchase",
  createTransport: null, createTransportPayment: null, updateTransportPayment: "transportPayment", createDriverPayment: null, updateDriverPayment: "driverPayment", createBranchExpenseRecord: null,
  createDeclarerPayment: null, updateDeclarerPayment: "declarerPayment", createDeclarerDispatch: null, updateDeclarerDispatch: "declarerDispatch",
  createSupplierPayment: null, updateSupplierPayment: "supplierPayment", createSupplierGoodsSettlement: null, updateSupplierGoodsSettlement: "supplierGoodsSettlement",
  createCurrencyConversion: null, updateCurrencyConversion: "currencyConversion", createCustomerSale: null, updateCustomerSale: "customerSale",
  createCustomerPayment: null, updateCustomerPayment: "customerPayment", createCompanyExpense: null, updateCompanyExpense: "companyExpense",
  createBranchGoodsDispatch: null, updateBranchGoodsDispatch: "branchGoodsDispatch", createBranchGoodsSettlement: null, updateBranchGoodsSettlement: "branchGoodsSettlement",
  createBranchPayment: null, createBranchCashGiven: null, updateBranchPayment: "branchPayment", createBranchToBranchPayment: null, updateBranchToBranchPayment: "branchToBranchPayment", updateBranchCashGiven: "branchCashGiven", createDeclarerStockAdjustment: null,
};
// Date-bearing actions that deliberately keep accepting a future date, and why.
const ALLOWED: Record<string, string> = {
  createOpeningCashBalance: "opening balance — effective date may be set ahead; counted only once in force",
  updateOpeningCashBalance: "opening balance", saveExpenseOpeningBalance: "opening balance", saveTransportOpeningBalance: "opening balance",
  setBranchOpeningBalance: "opening balance", setBranchGoodsOpeningBalance: "opening balance",
  createSupplier: "carries an opening balance effective date", updateSupplier: "carries an opening balance effective date",
  createCustomer: "carries an opening balance effective date", updateCustomer: "carries an opening balance effective date",
  createDeclarer: "carries an opening balance effective date", updateDeclarer: "carries an opening balance effective date",
  createDriver: "carries an opening balance effective date", updateDriver: "carries an opening balance effective date",
  saveValuation: "period ending — the label of a period that may still be running",
  createStockAdjustment: "takes no date at all — the server stamps the moment it is made, which cannot be in the future",
  createTask: "scheduling — due and reminder dates are in the future by nature", updateTask: "scheduling",
  createGoal: "planning — a target date is in the future by nature", updateGoal: "planning",
};

describe("1. the rule (pure): a calendar-date comparison against the business date", () => {
  test("business date 05 Oct 2026: today and yesterday pass, tomorrow and 26 Oct are refused with the business date in the message", () => {
    assert.equal(futureBusinessDateError("2026-10-05", "2026-10-05"), null, "today");
    assert.equal(futureBusinessDateError("2026-10-04", "2026-10-05"), null, "yesterday");
    assert.equal(futureBusinessDateError("2026-10-01", "2026-10-05"), null, "earlier this month");
    assert.equal(futureBusinessDateError("2025-12-31", "2026-10-05"), null, "last year");
    assert.equal(futureBusinessDateError("2026-10-06", "2026-10-05"), "Transaction date cannot be in the future. Current business date is 05 Oct 2026.");
    assert.equal(futureBusinessDateError("2026-10-26", "2026-10-05"), "Transaction date cannot be in the future. Current business date is 05 Oct 2026.");
    assert.match(futureBusinessDateError("2027-01-01", "2026-12-31")!, /Current business date is 31 Dec 2026\./);
  });
  test("a malformed date is left to the action's own validation — this rule never invents an answer for it", () => {
    for (const bad of ["", "26/10/2026", "2026-02-30", "tomorrow"]) assert.equal(futureBusinessDateError(bad, "2026-10-05"), null, bad);
    assert.equal(futureBusinessDateError(undefined as unknown as string, "2026-10-05"), null);
  });
  test("no instant, no clock and no absolute value in the rule itself", () => {
    const src = code("lib/futureDatePolicy.ts");
    const pure = src.slice(src.indexOf("export function futureBusinessDateError"), src.indexOf("export type TransactionDateModel"));
    assert.doesNotMatch(pure, /new Date|Date\.now|getTime|getUTC|toISOString/);
    assert.match(src, /futureBusinessDateError\(date, todayInZone\(await getConfiguredTimezone\(\)\)\)/, "today = the canonical business date in the configured timezone");
  });
});

describe("2. the server's 'today' is the Africa/Lubumbashi day — at CAT midnight, and whatever the machine's timezone", () => {
  test("00:30 CAT on 05 Oct (22:30 UTC on the 4th): 05 Oct is today and allowed, 06 Oct is refused; one minute before CAT midnight 05 Oct is still tomorrow", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-04T22:30:00Z").getTime() });
    assert.equal(todayInZone(TZ), "2026-10-05");
    assert.equal(await futureTransactionDateError("2026-10-05"), null, "a UTC-day comparison would have refused this");
    assert.equal(await futureTransactionDateError("2026-10-04"), null);
    assert.match((await futureTransactionDateError("2026-10-06"))!, /Current business date is 05 Oct 2026\./);
    assert.match((await futureTransactionDateError("2026-10-26"))!, /Current business date is 05 Oct 2026\./);
    mock.timers.reset();
    mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-04T21:59:00Z").getTime() }); // 23:59 CAT on the 4th
    assert.match((await futureTransactionDateError("2026-10-05"))!, /Current business date is 04 Oct 2026\./);
    mock.timers.reset();
    mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-04T22:00:00Z").getTime() }); // exactly CAT midnight
    assert.equal(await futureTransactionDateError("2026-10-05"), null, "exactly 00:00 CAT is already the 5th");
  });
  test("a server in UTC, New York, Tokyo or Kinshasa gives the same verdicts for the same instant", () => {
    const script = `const RealDate=Date;const at=new RealDate("2026-10-04T22:30:00Z").getTime();globalThis.Date=class extends RealDate{constructor(...a){a.length?super(...a):super(at)}static now(){return at}};Date.UTC=RealDate.UTC;Date.parse=RealDate.parse;const {todayInZone}=require("./lib/format");const {futureBusinessDateError:f}=require("./lib/futureDatePolicy");const t=todayInZone("${TZ}");console.log([t,f("2026-10-05",t)===null,f("2026-10-04",t)===null,f("2026-10-06",t)!==null,f("2026-10-26",t)!==null].join("|"))`;
    for (const zone of ["UTC", "America/New_York", "Asia/Tokyo", "Africa/Kinshasa"]) {
      const out = execFileSync("npx", ["tsx", "-e", script], { cwd: root, env: { ...process.env, TZ: zone }, encoding: "utf8" }).trim().split("\n").pop();
      assert.equal(out, "2026-10-05|true|true|true|true", zone);
    }
  });
});

describe("3. where it is enforced, and where it deliberately is not (source)", () => {
  const actions = code("app/actions.ts");
  const body = (fn: string) => { const i = actions.indexOf(`export async function ${fn}(`); assert.ok(i >= 0, fn); const n = actions.indexOf("\nexport async function ", i + 10); return actions.slice(i, n === -1 ? undefined : n); };
  test("all 37 transaction actions check the date on the server, straight after the permission check and before anything is read or written", () => {
    assert.equal(Object.keys(GUARDED).length, 37);
    for (const [fn, model] of Object.entries(GUARDED)) {
      const b = body(fn);
      const call = model ? `futureTransactionDateError(input.date, { model: "${model}", id: input.id })` : "futureTransactionDateError(input.date)";
      assert.ok(b.includes(`const futureDateError = await ${call};`), `${fn}: ${call}`);
      assert.match(b, /if \(futureDateError\) return \{ ok: false( as const)?, error: futureDateError \};/, fn);
      const perm = b.search(/await require\w*\(/), guard = b.indexOf("futureTransactionDateError("), firstDb = b.search(/prisma\.|withAdvisoryLock|\btx\./);
      assert.ok(perm >= 0 && perm < guard, `${fn}: permission first`);
      assert.ok(firstDb === -1 || guard < firstDb, `${fn}: checked before any database work`);
    }
    assert.equal((actions.match(/futureTransactionDateError\(/g) ?? []).length, 37, "no action is guarded that is not listed here");
  });
  test("every other action that takes a date is a listed exception — a new date-bearing action must be classified one way or the other", () => {
    const withDate = [...actions.matchAll(/\nexport async function (\w+)\(/g)].map((m) => m[1]).filter((fn) => /\b(create|update|save|set)[A-Z]/.test(fn) && /parseBusinessDate\(|parse\w*OpeningBalanceInput\(|parseZonedDateTime\(/.test(body(fn)));
    const unclassified = withDate.filter((fn) => !(fn in GUARDED) && !(fn in ALLOWED) && !["createDailyReport", "updateDailyReport"].includes(fn));
    assert.deepEqual(unclassified, [], "add to GUARDED (actual transaction) or ALLOWED (with the reason) in this file");
    for (const fn of Object.keys(ALLOWED)) assert.doesNotMatch(body(fn), /futureTransactionDateError/, `${fn}: ${ALLOWED[fn]}`);
  });
  test("the secondary dates on a guarded action stay free: a purchase's due date and a dispatch's arrival date are never compared", () => {
    assert.doesNotMatch(actions, /futureTransactionDateError\(input\.(dueDate|arrivalDate|effectiveDate|periodEnding|startDate|targetDate|reminderDate)/);
  });
  test("the forms cap the picker at the canonical business date (a convenience — the server above is the authority) and show the server's message", () => {
    for (const f of ["components/suppliers/PaySupplierForm.tsx", "components/suppliers/PayDeclarerForm.tsx", "components/suppliers/RecordPurchaseForm.tsx", "components/suppliers/RecordGoodsSettlementForm.tsx",
      "components/suppliers/DeclarerDispatchForm.tsx", "components/suppliers/RecordTransportForm.tsx", "components/suppliers/RecordTransportButton.tsx", "components/suppliers/PayTransportButton.tsx",
      "components/suppliers/RecordTransportPaymentForm.tsx", "components/suppliers/EditDriverPaymentButton.tsx", "components/customers/RecordSaleForm.tsx", "components/customers/ReceiveCustomerPaymentForm.tsx", "components/expenses/NewExpenseForm.tsx",
      "components/branches/accounts/RecordBranchPaymentForm.tsx", "components/branches/accounts/RecordBranchGoodsSettlementForm.tsx", "components/branches/accounts/RecordBranchDispatchForm.tsx",
      "components/branches/accounts/RecordBranchToBranchPaymentForm.tsx", "components/branch-manager/BranchExpenseForm.tsx", "components/finance/AddConvertedUsdForm.tsx", "components/finance/EditConversionForm.tsx"]) {
      const src = code(f);
      assert.match(src, /type="date"[^>]*value=\{(date|f\.date|ownDate)\}[^>]*max=\{todayInZone\(tz\)\}/, `${f}: picker capped at today`);
      assert.match(src, /res\.error|setError\(/, `${f}: shows the server's error`);
      assert.doesNotMatch(src, /futur[^\n]*setDate\(todayInZone\(tz\)\)|setDate\(todayInZone\(tz\)\)[^\n]*futur/i, `${f}: never silently replaces the chosen date`);
    }
    assert.doesNotMatch(code("components/suppliers/RecordPurchaseForm.tsx"), /value=\{dueDate\}[^>]*max=/, "due date is not capped");
    assert.doesNotMatch(code("components/suppliers/DeclarerDispatchForm.tsx"), /value=\{arrivalDate\}[^>]*max=/, "arrival date is not capped");
  });
});

describe("3b. the error is shown beside the date field it is about (source)", () => {
  const FORMS = ["components/suppliers/PaySupplierForm.tsx", "components/suppliers/PayDeclarerForm.tsx", "components/suppliers/RecordPurchaseForm.tsx", "components/suppliers/RecordGoodsSettlementForm.tsx",
    "components/suppliers/DeclarerDispatchForm.tsx", "components/suppliers/RecordTransportForm.tsx", "components/suppliers/RecordTransportButton.tsx", "components/suppliers/PayTransportButton.tsx",
    "components/suppliers/RecordTransportPaymentForm.tsx", "components/suppliers/EditDriverPaymentButton.tsx", "components/customers/RecordSaleForm.tsx", "components/customers/ReceiveCustomerPaymentForm.tsx", "components/expenses/NewExpenseForm.tsx",
    "components/branches/accounts/RecordBranchPaymentForm.tsx", "components/branches/accounts/RecordBranchGoodsSettlementForm.tsx", "components/branches/accounts/RecordBranchDispatchForm.tsx",
    "components/branches/accounts/RecordBranchToBranchPaymentForm.tsx", "components/branch-manager/BranchExpenseForm.tsx", "components/finance/AddConvertedUsdForm.tsx", "components/finance/EditConversionForm.tsx"];
  test("all 19 transaction forms render the shared field error directly after the transaction-date input — and only there", () => {
    for (const f of FORMS) {
      const src = code(f);
      assert.match(src, /import DateFieldError from "@\/components\/shared\/DateFieldError";/, f);
      assert.match(src, /<input (id="[\w-]+" )?type="date" className="field num" value=\{(date|f\.date|ownDate)\} max=\{todayInZone\(tz\)\}[^\n]*?\/><DateFieldError error=\{error\} \/>/, `${f}: right after the date input`);
      assert.equal((src.match(/<DateFieldError /g) ?? []).length, 1, `${f}: once — never under a due / arrival date`);
      assert.match(src, /\{error && <p /, `${f}: the form's own error line is still there`);
      assert.match(src, /setError\(res\.error \?\?/, `${f}: the server's message is what is shown`);
    }
  });
  test("the field error shows only the server's future-date message, brings itself into view, and neither validates nor changes the date", () => {
    const c = code("components/shared/DateFieldError.tsx");
    assert.match(c, /const show = isFutureDateError\(error\);/); assert.match(c, /if \(!show\) return null;/);
    assert.match(c, /ref\.current\?\.scrollIntoView\(\{ block: "center", behavior: "smooth" \}\)/);
    assert.match(c, /<p ref=\{ref\} role="alert" className="date-field-error">\{error\}<\/p>/);
    assert.doesNotMatch(c, /todayInZone|new Date|setDate|onChange|futureBusinessDateError/, "presentation only");
    assert.match(read("app/globals.css"), /\.date-field-error\{color:var\(--crit\);font-size:12\.5px;line-height:1\.35;margin:6px 0 0;overflow-wrap:anywhere\}/, "readable, wraps instead of overflowing");
  });
  test("one wording, shared by the server that writes it and the forms that recognise it", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require("../lib/futureDateMessage") as typeof import("../lib/futureDateMessage");
    assert.equal(m.futureDateErrorMessage("05 Oct 2026"), "Transaction date cannot be in the future. Current business date is 05 Oct 2026.");
    assert.equal(m.isFutureDateError(futureBusinessDateError("2026-10-26", "2026-10-05")), true);
    for (const other of [null, undefined, "", "Enter a valid date.", "Amount must be greater than zero.", "Could not save payment."]) assert.equal(m.isFutureDateError(other), false, String(other));
    assert.match(code("lib/futureDatePolicy.ts"), /return futureDateErrorMessage\(formatBusinessDate\(today\)\);/);
    assert.doesNotMatch(code("lib/futureDateMessage.ts"), /import |prisma|new Date/, "dependency-free, so a client component can import it");
  });
});

// ---- real database, real actions ----------------------------------------------------------------
let dbAvailable = false, skipReason = "database not reachable";
const tag = `[test] fdp ${`${Date.now()}${Math.floor(Math.random() * 1e6)}`.replace(/\d/g, (d) => String.fromCharCode(97 + Number(d)))}`;
let fx: { user: string; cat: string } | null = null;
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const user = await prisma.user.create({ data: { name: `${tag} admin`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: "x", roleId: role.id, allBranches: true } });
  await prisma.session.create({ data: { token: `${tag}-s`, userId: user.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  const cat = await prisma.expenseCategory.create({ data: { name: `${tag} cat` } });
  fx = { user: user.id, cat: cat.id };
  setSessionToken(`${tag}-s`);
});
after(async () => {
  restoreNextStub();
  if (fx) {
    await prisma.task.deleteMany({ where: { createdById: fx.user } });
    await prisma.expenseOpeningBalance.deleteMany({ where: { categoryId: fx.cat } });
    await prisma.companyExpense.deleteMany({ where: { categoryId: fx.cat } });
    await prisma.expenseCategory.deleteMany({ where: { id: fx.cat } });
    await prisma.auditLog.deleteMany({ where: { userId: fx.user } });
    await prisma.notification.deleteMany({ where: { userId: fx.user } });
    await prisma.session.deleteMany({ where: { userId: fx.user } });
    await prisma.user.deleteMany({ where: { id: fx.user } });
  }
  await prisma.$disconnect();
});

describe("4. every transaction action, called for real (real database)", () => {
  test("tomorrow and a date three weeks ahead are refused by all 32 actions with the policy message — nothing is stored, cash does not move; today and yesterday are never refused by this rule", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const today = todayInZone(TZ), yesterday = shift(today, -1), tomorrow = shift(today, 1), far = shift(today, 21);
    const counts = async () => JSON.stringify(await Promise.all([prisma.companyExpense.count(), prisma.supplierPayment.count(), prisma.customerSale.count(), prisma.customerPayment.count(), prisma.branchPayment.count(), prisma.supplierPurchase.count(), prisma.currencyConversion.count(), prisma.branchGoodsDispatch.count(), prisma.declarerPayment.count(), prisma.transportPayment.count()]));
    const before = await counts(), cashBefore = JSON.stringify(await getAvailableCash());
    const actions = A() as unknown as Record<string, (input: unknown) => Promise<{ ok: boolean; error?: string }>>;
    for (const fn of Object.keys(GUARDED)) {
      for (const date of [tomorrow, far]) {
        const res = await actions[fn]({ date, id: "no-such-id", version: 1 });
        assert.equal(res.ok, false, `${fn} ${date}`); assert.match(res.error ?? "", MSG, `${fn} ${date}: the policy message`);
      }
      for (const date of [today, yesterday]) {
        // The rest of the (deliberately empty) input is invalid, so the action still fails — but on its OWN validation, never on this rule.
        const res = await actions[fn]({ date, id: "no-such-id", version: 1 }).catch((e: unknown) => ({ ok: false, error: `threw: ${e instanceof Error ? e.message.slice(0, 80) : e}` }));
        assert.doesNotMatch(res.error ?? "", /cannot be in the future/, `${fn} ${date}: today / yesterday pass the date rule`);
      }
    }
    assert.equal(await counts(), before, "no row was created by any refused call"); assert.equal(JSON.stringify(await getAvailableCash()), cashBefore, "Available Cash is unchanged");
  });

  test("a real expense: today and yesterday are saved; tomorrow is refused and the chosen date is not replaced with today", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const today = todayInZone(TZ), yesterday = shift(today, -1), tomorrow = shift(today, 1);
    const base = { type: "general" as const, categoryId: fx.cat, branchId: "", currency: "CDF", paymentMethod: "Cash", receiptImage: "", notes: "" };
    const a = await A().createCompanyExpense({ ...base, date: today, amount: 11, description: `${tag} today` }); assert.equal(a.ok, true, JSON.stringify(a));
    const b = await A().createCompanyExpense({ ...base, date: yesterday, amount: 12, description: `${tag} yesterday` }); assert.equal(b.ok, true, JSON.stringify(b));
    const c = await A().createCompanyExpense({ ...base, date: tomorrow, amount: 13, description: `${tag} tomorrow` });
    assert.equal(c.ok, false); assert.match((c as { error: string }).error, MSG);
    const stored = await prisma.companyExpense.findMany({ where: { categoryId: fx.cat }, orderBy: { amount: "asc" } });
    assert.deepEqual(stored.map((r) => [r.amount, formatBusinessDateInput(r.date)]), [[11, today], [12, yesterday]], "the refused record was not saved under today's date either");
  });

  test("an existing future-dated record (entered before the rule) is not rewritten: it can be edited with its date left alone, or moved to today — but not to another future date", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const today = todayInZone(TZ), future = shift(today, 21), otherFuture = shift(today, 30);
    const row = await prisma.companyExpense.create({ data: { date: parseBusinessDate(future), categoryId: fx.cat, description: `${tag} legacy future`, currency: "CDF", amount: 500, status: "draft", createdById: fx.user } });
    const base = { type: "general" as const, categoryId: fx.cat, branchId: "", currency: "CDF", paymentMethod: "Cash", receiptImage: "", notes: "", description: `${tag} legacy future` };
    assert.equal((await A().getCompanyExpenseDetailAction(row.id))?.date, future, "the edit form shows the stored future date, not today");
    assert.equal(await futureTransactionDateError(future, { model: "companyExpense", id: row.id }), null, "unchanged date");
    assert.match((await futureTransactionDateError(otherFuture, { model: "companyExpense", id: row.id }))!, MSG);
    assert.match((await futureTransactionDateError(future, { model: "companyExpense", id: "another-record" }))!, MSG, "only for the record that already has it");

    const keep = await A().updateCompanyExpense({ ...base, id: row.id, version: row.version, date: future, amount: 600 });
    assert.equal(keep.ok, true, JSON.stringify(keep));
    let cur = await prisma.companyExpense.findUniqueOrThrow({ where: { id: row.id } });
    assert.deepEqual([cur.amount, formatBusinessDateInput(cur.date)], [600, future], "amount corrected, date untouched");

    const move = await A().updateCompanyExpense({ ...base, id: row.id, version: cur.version, date: otherFuture, amount: 600 });
    assert.equal(move.ok, false); assert.match((move as { error: string }).error, MSG);
    cur = await prisma.companyExpense.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(formatBusinessDateInput(cur.date), future, "a refused edit changes nothing");

    const fix = await A().updateCompanyExpense({ ...base, id: row.id, version: cur.version, date: today, amount: 600 });
    assert.equal(fix.ok, true, JSON.stringify(fix));
    assert.equal(formatBusinessDateInput((await prisma.companyExpense.findUniqueOrThrow({ where: { id: row.id } })).date), today, "the user can correct it to today");
  });

  test("the exceptions still accept a future date: an opening balance effective next month, and a task due next month", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const future = shift(todayInZone(TZ), 30);
    const ob = await A().saveExpenseOpeningBalance({ categoryId: fx.cat, branchId: "", currency: "USD", amount: 75, effectiveDate: future, notes: "" });
    assert.equal(ob.ok, true, JSON.stringify(ob));
    assert.equal(formatBusinessDateInput((await prisma.expenseOpeningBalance.findFirstOrThrow({ where: { categoryId: fx.cat } })).effectiveDate), future);
    const task = await A().createTask({ title: `${tag} follow up`, description: "", category: "general", priority: "medium", dueDate: future, dueTime: "09:00" });
    assert.equal(task.ok, true, JSON.stringify(task));
  });
});
