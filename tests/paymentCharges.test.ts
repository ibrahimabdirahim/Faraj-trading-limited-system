// 2026-10-30 — optional bank / transaction CHARGES on payments (Supplier, Declarer, Transport obligation, "Other" driver payment).
// Pure rules + the REAL server actions against the local test DB (only the Next.js request context is stubbed). Every money figure is a DELTA from
// a baseline read first (the shared test DB holds real data). [test]-tagged fixtures, removed after; skipped unless DATABASE_URL is a local test DB.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { normalizePaymentCharges, cashOutByCurrency, defaultChargeCurrency, paymentCurrencies, CHARGES_PLACEHOLDER } from "../lib/paymentChargesMath";
import { PAYMENT_CHARGES_CATEGORY } from "../lib/paymentCharges";
import { getAvailableCash, getCashLedger, getApprovedCompanyExpensesTotal } from "../lib/metrics";
import { getExpenseCategoryTotals } from "../lib/expenses";
import { getGeneralReportExpenses } from "../lib/managementSummary";
import { fmtDateInput } from "../lib/format";
import { ensureFinanceRate } from "./testDb";

const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

describe("normalizePaymentCharges / cashOutByCurrency (pure)", () => {
  test("blank, null and 0 are 'no charge'; the currency defaults; positive amounts keep their currency", () => {
    for (const v of [undefined, null, "", "  ", 0, "0"]) assert.deepEqual(normalizePaymentCharges({ charges: v }, ["CDF"], "CDF"), { ok: true, charges: 0, chargesCurrency: "CDF" });
    assert.deepEqual(normalizePaymentCharges({ charges: 25.5, chargesCurrency: "USD" }, ["CDF", "USD"], "CDF"), { ok: true, charges: 25.5, chargesCurrency: "USD" });
    assert.deepEqual(normalizePaymentCharges({ charges: "1500" }, ["CDF"], "CDF"), { ok: true, charges: 1500, chargesCurrency: "CDF" });
    assert.deepEqual(normalizePaymentCharges({ charges: 0.005 }, ["CDF"], "CDF"), { ok: true, charges: 0.01, chargesCurrency: "CDF" }, "rounded to cents, never to zero by accident");
  });
  test("negative, non-numeric, absurd and wrong-currency charges are refused — never clamped, never converted", () => {
    assert.equal(normalizePaymentCharges({ charges: -1 }, ["CDF"], "CDF").ok, false);
    assert.equal(normalizePaymentCharges({ charges: "abc" }, ["CDF"], "CDF").ok, false);
    assert.equal(normalizePaymentCharges({ charges: NaN }, ["CDF"], "CDF").ok, false);
    assert.equal(normalizePaymentCharges({ charges: 1e15 }, ["CDF"], "CDF").ok, false);
    const bad = normalizePaymentCharges({ charges: 5, chargesCurrency: "USD" }, ["CDF"], "CDF");
    assert.deepEqual(bad.ok, false); if (!bad.ok) assert.match(bad.error, /payment's currency/);
    assert.deepEqual(normalizePaymentCharges({ charges: 0, chargesCurrency: "USD" }, ["CDF"], "CDF"), { ok: true, charges: 0, chargesCurrency: "CDF" }, "no charge → no currency to police");
  });
  test("a payment's currencies and the cash that leaves: principal + charges per currency, never mixed", () => {
    assert.deepEqual(paymentCurrencies(100, 0), ["CDF"]); assert.deepEqual(paymentCurrencies(0, 5), ["USD"]); assert.deepEqual(paymentCurrencies(100, 5), ["CDF", "USD"]);
    assert.equal(defaultChargeCurrency(0, 5), "USD"); assert.equal(defaultChargeCurrency(100, 5), "CDF");
    assert.deepEqual(cashOutByCurrency({ cdf: 10_000, usd: 40 }, 500, "CDF"), { cdf: 10_500, usd: 40 });
    assert.deepEqual(cashOutByCurrency({ cdf: 10_000, usd: 40 }, 2, "USD"), { cdf: 10_000, usd: 42 });
  });
});

describe("the forms (source)", () => {
  const forms = ["components/suppliers/PaySupplierForm.tsx", "components/suppliers/PayDeclarerForm.tsx", "components/suppliers/RecordTransportPaymentForm.tsx", "components/suppliers/PayTransportButton.tsx", "components/suppliers/EditDriverPaymentButton.tsx", "components/branches/accounts/RecordBranchPaymentForm.tsx", "components/branches/accounts/RecordBranchToBranchPaymentForm.tsx"];
  test("every outgoing-payment form renders the shared Charges field (placeholder 'Enter transaction charges', default 0, payment currency) and submits it", () => {
    assert.equal(CHARGES_PLACEHOLDER, "Enter transaction charges");
    for (const f of forms) { const src = read(f); assert.match(src, /<PaymentChargesField /, f); assert.match(src, /charges/i, f); }
    const field = read("components/shared/PaymentChargesField.tsx");
    assert.match(field, /placeholder=\{CHARGES_PLACEHOLDER\}/); assert.match(field, /Total cash out/, "the total is shown before confirmation");
    assert.match(read("components/suppliers/PaySupplierForm.tsx"), /\{!receiveCash && <PaymentChargesField/, "a Receive Cash is cash IN — no charges field");
  });
  test("one implementation: only lib/paymentCharges.ts writes the linked expense; every approve/unapprove goes through it", () => {
    const a = read("app/actions.ts");
    assert.equal((a.match(/syncPaymentChargeExpense\(tx,/g) ?? []).length, 6, "supplier, declarer, transport, driver, branch transfer and Give Cash approvals (Give Cash booked its charges at creation until 2026-11-02, when it gained an approval step)");
    assert.equal((a.match(/syncCashCollectionCharge\(tx,/g) ?? []).length, 1, "Cash Collection approval, through the shared booking the Daily Report approval also uses");
    assert.match(read("lib/branchDailyLink.ts"), /syncCashCollectionCharge\(tx,[\s\S]*cancelPaymentChargeExpense\(tx,/);
    assert.equal((a.match(/cancelPaymentChargeExpense\(tx,/g) ?? []).length, 8, "…and their unapprovals + the Give Cash delete");
    assert.doesNotMatch(a, /companyExpense\.create\(\{ data: \{[^}]*sourceType/, "no second creation path");
    assert.match(a, /if \(existing\.sourceType\) return \{ ok: false, error: PAYMENT_CHARGE_MANAGED_ERROR \};/);
  });
});

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");

describe("through the real actions (real database)", () => {
  let ok = false, why = "database not reachable"; const tag = `[test] pch ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const PASSWORD = "pw-test-1234";
  let userId = "", noApproveId = "", supplierId = "", declarerId = "", driverId = "", branchId = "", branch2Id = "", purchaseId = "";
  const transports: string[] = [];
  const tokens: Record<string, string> = {};
  const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
  const as = (who: string) => { token = tokens[who]; };

  let dropRate = async () => {};
  before(async () => {
    try { await prisma.$queryRaw`SELECT 1`; } catch (e) { why = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
    if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { why = "not a local test database"; return; }
    const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } }); const hash = await bcrypt.hash(PASSWORD, 4);
    const mk = async (key: string, perms: [string, string][]) => {
      const u = await prisma.user.create({ data: { name: `${tag} ${key}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-${key}@test.invalid`, passwordHash: hash, roleId: role.id, allBranches: true } });
      for (const [module, action] of perms) await prisma.userPermission.create({ data: { userId: u.id, module, action, allowed: true } });
      tokens[key] = `${tag}-${key}`; await prisma.session.create({ data: { token: tokens[key], userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } }); return u.id;
    };
    userId = await mk("admin", [["suppliers", "view"], ["suppliers", "create"], ["suppliers", "edit"], ["suppliers", "approve"], ["suppliers", "delete"], ["expense-management", "view"], ["expense-management", "edit"], ["expense-management", "delete"], ["branches", "view"], ["branches", "create"], ["branches", "edit"], ["branches", "approve"], ["branches", "delete"]]);
    noApproveId = await mk("creator", [["suppliers", "view"], ["suppliers", "create"]]);
    supplierId = (await prisma.supplier.create({ data: { name: `${tag} sup` } })).id;
    declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id;
    driverId = (await prisma.driver.create({ data: { name: `${tag} drv`, driverNo: `T-${Date.now()}` } })).id;
    branchId = (await prisma.branch.create({ data: { name: `${tag} B`, type: "branch" } as never })).id;
    branch2Id = (await prisma.branch.create({ data: { name: `${tag} B2`, type: "branch" } as never })).id;
    purchaseId = (await prisma.supplierPurchase.create({ data: { supplierId, date: D("2026-08-01"), totalAmount: 1, currency: "CDF" } })).id;
    ok = true;
    dropRate = await ensureFinanceRate();
  });
  after(async () => {
    await dropRate();
    M._load = origLoad;
    if (ok) {
      const exp = await prisma.companyExpense.findMany({ where: { sourceType: { not: null }, sourceId: { in: (await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM "SupplierPayment" WHERE "supplierId"=${supplierId} UNION SELECT id FROM "DeclarerPayment" WHERE "declarerId"=${declarerId} UNION SELECT id FROM "DriverPayment" WHERE "driverId"=${driverId} UNION SELECT tp.id FROM "TransportPayment" tp JOIN "Transport" t ON t.id=tp."transportId" WHERE t."purchaseId"=${purchaseId} UNION SELECT id FROM "BranchPayment" WHERE "branchId"=${branchId} UNION SELECT id FROM "BranchCashGiven" WHERE "branchId"=${branchId} UNION SELECT id FROM "BranchToBranchPayment" WHERE "fromBranchId"=${branchId}`).map((r) => r.id) } }, select: { id: true } });
      await prisma.companyExpense.deleteMany({ where: { id: { in: exp.map((e) => e.id) } } });
      await prisma.companyExpense.deleteMany({ where: { description: { contains: tag } } }); // charge expenses whose payment was already deleted by the test (Give Cash)
      await prisma.branchPayment.deleteMany({ where: { branchId } }); await prisma.branchCashGiven.deleteMany({ where: { branchId } }); await prisma.branchToBranchPayment.deleteMany({ where: { fromBranchId: branchId } }); await prisma.dailyReport.deleteMany({ where: { branchId } });
      await prisma.supplierPayment.deleteMany({ where: { supplierId } }); await prisma.declarerPayment.deleteMany({ where: { declarerId } }); await prisma.driverPayment.deleteMany({ where: { driverId } });
      await prisma.transportPayment.deleteMany({ where: { transportId: { in: transports } } }); await prisma.transport.deleteMany({ where: { id: { in: transports } } });
      await prisma.supplierPurchase.deleteMany({ where: { id: purchaseId } });
      await prisma.supplier.deleteMany({ where: { id: supplierId } }); await prisma.declarer.deleteMany({ where: { id: declarerId } }); await prisma.driver.deleteMany({ where: { id: driverId } }); await prisma.branch.deleteMany({ where: { id: { in: [branchId, branch2Id] } } });
      const ids = [userId, noApproveId]; await prisma.auditLog.deleteMany({ where: { userId: { in: ids } } }); await prisma.notification.deleteMany({ where: { createdAt: { gte: new Date(Date.now() - 3_600_000) }, type: { in: ["supplier-payment-pending", "declarer-payment-pending", "transport-payment-pending"] } } });
      await prisma.session.deleteMany({ where: { userId: { in: ids } } }); await prisma.userPermission.deleteMany({ where: { userId: { in: ids } } }); await prisma.user.deleteMany({ where: { id: { in: ids } } });
    }
    await prisma.$disconnect();
  });

  const cash = async () => { const c = await getAvailableCash(); return { cdf: c.cdf, usd: c.usd }; };
  const chargeRows = (sourceType: string, sourceId: string) => prisma.companyExpense.findMany({ where: { sourceType, sourceId }, include: { category: true } });
  const expTotal = async () => { const e = await getApprovedCompanyExpensesTotal(); return { cdf: e.cdf, usd: e.usd }; };
  const newTransport = async (amount: number, currency: "CDF" | "USD") => { const t = await prisma.transport.create({ data: { purchaseId, transporterName: "x", amount, currency, date: D("2026-08-01") } }); transports.push(t.id); return t.id; };

  // One scenario runner for the four workflows — the SAME assertions prove "once, separate, reversible" for each.
  type Flow = { name: string; create: (charges: number | undefined, extra?: object) => Promise<{ ok: boolean; id?: string; error?: string }>; approve: (id: string) => Promise<{ ok: boolean }>; unapprove: (id: string) => Promise<{ ok: boolean }>; update: (id: string, charges: number) => Promise<{ ok: boolean; error?: string }>; sourceType: string; principal: { cdf: number; usd: number }; chargeCur: "CDF" | "USD"; date: string; sign?: -1 | 0 | 1; branchPaid?: boolean };
  const flows = (): Flow[] => [
    // This flow has a branch, so the PRINCIPAL and (2026-12-07) its CHARGES are both paid with the branch's money: neither moves company cash.
    { name: "Supplier payment (CDF + USD)", sourceType: "supplierPayment", principal: { cdf: 0, usd: 0 }, chargeCur: "CDF", date: "2026-09-02", branchPaid: true,
      create: (c, x) => A().createSupplierPayment({ supplierId, date: "2026-09-02", amountCdf: 10_000, amountUsd: 4, exchangeRate: 2_500, method: "Bank Transfer", referenceNumber: "REF-S", notes: "", branchId, charges: c, chargesCurrency: "CDF", ...x }) as never,
      approve: (id) => A().approveSupplierPayment(id), unapprove: (id) => A().unapproveSupplierPayment(id),
      update: async (id, c) => { const p = await prisma.supplierPayment.findUniqueOrThrow({ where: { id } }); return A().updateSupplierPayment({ id, version: p.version, supplierId, date: "2026-09-02", amountCdf: 10_000, amountUsd: 4, exchangeRate: 2_500, method: "Bank Transfer", referenceNumber: "REF-S", notes: "", branchId, charges: c, chargesCurrency: "CDF" }); } },
    { name: "Declarer payment (CDF + USD)", sourceType: "declarerPayment", principal: { cdf: 20_000, usd: 8 }, chargeCur: "USD", date: "2026-09-03",
      create: (c, x) => A().createDeclarerPayment({ declarerId, date: "2026-09-03", amountCdf: 20_000, amountUsd: 8, exchangeRate: 2_500, method: "Cash", referenceNumber: "REF-D", notes: "", charges: c, chargesCurrency: "USD", ...x }) as never,
      approve: (id) => A().approveDeclarerPayment(id), unapprove: (id) => A().unapproveDeclarerPayment(id),
      update: async (id, c) => { const p = await prisma.declarerPayment.findUniqueOrThrow({ where: { id } }); return A().updateDeclarerPayment({ id, version: p.version, declarerId, date: "2026-09-03", amountCdf: 20_000, amountUsd: 8, exchangeRate: 2_500, method: "Cash", referenceNumber: "REF-D", notes: "", charges: c, chargesCurrency: "USD" }); } },
    { name: "Transport payment (CDF obligation)", sourceType: "transportPayment", principal: { cdf: 6_000, usd: 0 }, chargeCur: "CDF", date: "2026-09-04",
      create: async (c) => A().createTransportPayment({ transportId: await newTransport(50_000, "CDF"), amount: 6_000, currency: "CDF", date: "2026-09-04", method: "Cash", referenceNumber: "REF-T", charges: c }) as never,
      approve: (id) => A().approveTransportPayment(id), unapprove: (id) => A().unapproveTransportPayment(id),
      update: async (id, c) => { const p = await prisma.transportPayment.findUniqueOrThrow({ where: { id } }); return A().updateTransportPayment({ id, version: p.version, amount: 6_000, date: "2026-09-04", method: "Cash", referenceNumber: "REF-T", charges: c }); } },
    { name: "Transport payment (USD obligation)", sourceType: "transportPayment", principal: { cdf: 0, usd: 30 }, chargeCur: "USD", date: "2026-09-05",
      create: async (c) => A().createTransportPayment({ transportId: await newTransport(100, "USD"), amount: 30, currency: "USD", date: "2026-09-05", method: "Cash", referenceNumber: "REF-TU", charges: c }) as never,
      approve: (id) => A().approveTransportPayment(id), unapprove: (id) => A().unapproveTransportPayment(id),
      update: async (id, c) => { const p = await prisma.transportPayment.findUniqueOrThrow({ where: { id } }); return A().updateTransportPayment({ id, version: p.version, amount: 30, date: "2026-09-05", method: "Cash", referenceNumber: "REF-TU", charges: c }); } },
    { name: "Branch payment received (CDF + USD)", sourceType: "branchPayment", principal: { cdf: 30_000, usd: 12 }, chargeCur: "CDF", date: "2026-09-11", sign: 1, branchPaid: true,
      create: (c) => A().createBranchPayment({ branchId, date: "2026-09-11", amountCdf: 30_000, amountUsd: 12, exchangeRate: 2_500, method: "Bank", referenceNumber: "REF-B", notes: "", charges: c, chargesCurrency: "CDF" }) as never,
      approve: (id) => A().approveBranchPayment(id), unapprove: (id) => A().unapproveBranchPayment(id),
      update: async (id, c) => { const p = await prisma.branchPayment.findUniqueOrThrow({ where: { id } }); return A().updateBranchPayment({ id, version: p.version, branchId, date: "2026-09-11", amountCdf: 30_000, amountUsd: 12, exchangeRate: 2_500, method: "Bank", referenceNumber: "REF-B", notes: "", charges: c, chargesCurrency: "CDF" }); } },
    { name: "Branch-to-branch transfer (USD charges)", sourceType: "branchToBranchPayment", principal: { cdf: 0, usd: 0 }, chargeCur: "USD", date: "2026-09-12", sign: 0, branchPaid: true,
      create: (c) => A().createBranchToBranchPayment({ fromBranchId: branchId, toBranchId: branch2Id, date: "2026-09-12", amountCdf: 0, amountUsd: 10, exchangeRate: 2_500, method: "Cash", referenceNumber: "REF-X", notes: "", charges: c, chargesCurrency: "USD" } as never) as never,
      approve: (id) => A().approveBranchToBranchPayment(id), unapprove: (id) => A().unapproveBranchToBranchPayment(id),
      update: async () => { throw new Error("transfers have no edit action"); } },
    { name: "Other driver payment (CDF)", sourceType: "driverPayment", principal: { cdf: 700, usd: 0 }, chargeCur: "CDF", date: "2026-09-06",
      create: (c) => A().createDriverPayment({ driverId, amount: 700, currency: "CDF", date: "2026-09-06", method: "Cash", referenceNumber: "REF-O", notes: "advance", charges: c }) as never,
      approve: (id) => A().approveDriverPayment(id), unapprove: (id) => A().unapproveDriverPayment(id),
      update: async (id, c) => { const p = await prisma.driverPayment.findUniqueOrThrow({ where: { id } }); return A().updateDriverPayment({ id, version: p.version, amount: 700, currency: "CDF", date: "2026-09-06", method: "Cash", referenceNumber: "REF-O", notes: "advance", charges: c }); } },
  ];

  for (const flowName of ["Supplier payment (CDF + USD)", "Declarer payment (CDF + USD)", "Transport payment (CDF obligation)", "Transport payment (USD obligation)", "Other driver payment (CDF)", "Branch payment received (CDF + USD)", "Branch-to-branch transfer (USD charges)"]) {
    test(`${flowName}: zero charges move only the principal; nonzero charges are pending-inert, then ONE separate expense and cash = payment + charges; retry/unapprove/re-approve never double`, async (t) => {
      if (!ok) return t.skip(why);
      const f = flows().find((x) => x.name === flowName)!;
      as("admin");
      const charge = f.chargeCur === "USD" ? 3 : 500;
      const cashBefore = await cash(), expBefore = await expTotal(), catBefore = (await getExpenseCategoryTotals());

      // ---- zero charges: nothing extra anywhere
      const z = await f.create(0); assert.equal(z.ok, true, z.error);
      assert.equal((await chargeRows(f.sourceType, z.id!)).length, 0);
      assert.equal((await f.approve(z.id!)).ok, true);
      assert.equal((await chargeRows(f.sourceType, z.id!)).length, 0, "no charge → no expense");
      const afterZero = await cash();
      assert.deepEqual({ cdf: afterZero.cdf - cashBefore.cdf + 0, usd: afterZero.usd - cashBefore.usd + 0 }, { cdf: (f.sign ?? -1) * f.principal.cdf + 0, usd: (f.sign ?? -1) * f.principal.usd + 0 }, "cash moves by the principal only");
      assert.deepEqual(await expTotal(), expBefore, "expense totals untouched");
      assert.equal((await f.unapprove(z.id!)).ok, true);
      // the identical-submission guard would (rightly) refuse a same-amount payment seconds later — remove the zero-charge fixture first
      await (prisma as never as Record<string, { delete: (a: object) => Promise<unknown> }>)[f.sourceType].delete({ where: { id: z.id } });

      // ---- nonzero charges, PENDING: nothing moves
      const c0 = await cash();
      const p = await f.create(charge); assert.equal(p.ok, true, p.error);
      const row = await (prisma as never as Record<string, { findUniqueOrThrow: (a: object) => Promise<{ charges: number; chargesCurrency: string }> }>)[f.sourceType].findUniqueOrThrow({ where: { id: p.id } });
      assert.deepEqual([row.charges, row.chargesCurrency], [charge, f.chargeCur], "charges stored on the payment, in the payment's currency");
      assert.equal((await chargeRows(f.sourceType, p.id!)).length, 0, "pending: no expense");
      assert.deepEqual(await cash(), c0, "pending: cash untouched"); assert.deepEqual(await expTotal(), await expTotal());

      // ---- approve: ONE linked, approved expense; cash = principal + charges
      assert.equal((await f.approve(p.id!)).ok, true);
      const rows = await chargeRows(f.sourceType, p.id!);
      assert.equal(rows.length, 1, "exactly one expense");
      const e = rows[0];
      assert.deepEqual([e.status, e.currency, e.amount, e.category.name, e.affectsBranchBalance, e.sourceType, e.sourceId], ["approved", f.chargeCur, charge, PAYMENT_CHARGES_CATEGORY, false, f.sourceType, p.id], "linked, approved, General Expense in the charges category");
      assert.equal(fmtDateInput(e.date), f.date, "the payment's date");
      assert.match(e.notes, new RegExp(`REF-`), "the payment's reference is preserved");
      if (f.branchPaid) assert.equal(e.paidByBranchId, branchId, "the charge is paid by the payment's branch");
      const c1 = await cash();
      assert.deepEqual({ cdf: c1.cdf - c0.cdf + 0, usd: c1.usd - c0.usd + 0 }, { cdf: (f.sign ?? -1) * f.principal.cdf - (!f.branchPaid && f.chargeCur === "CDF" ? charge : 0) + 0, usd: (f.sign ?? -1) * f.principal.usd - (!f.branchPaid && f.chargeCur === "USD" ? charge : 0) + 0 }, "cash moves by the principal, and falls by the charges on top — once");
      const exp1 = await expTotal();
      assert.deepEqual({ cdf: exp1.cdf - expBefore.cdf + 0, usd: exp1.usd - expBefore.usd + 0 }, { cdf: f.chargeCur === "CDF" ? charge : 0, usd: f.chargeCur === "USD" ? charge : 0 }, "the Expenses total grows by exactly the charge");
      const cat = (await getExpenseCategoryTotals()).get(e.categoryId)?.find((l) => l.currency === f.chargeCur)?.amount ?? 0;
      const catPrev = catBefore.get(e.categoryId)?.find((l) => l.currency === f.chargeCur)?.amount ?? 0;
      assert.equal(cat - catPrev, charge, "Manage Categories shows it in the charges category");
      // separate ledger lines: the principal row AND a Company Expense row for the charge
      const ledger = await getCashLedger({ from: D(f.date), to: D(`${f.date.slice(0, 8)}${String(Number(f.date.slice(8)) + 1).padStart(2, "0")}`) });
      const chargeLine = ledger.filter((r) => r.type === "Company Expense" && (f.chargeCur === "CDF" ? r.outCdf === charge : r.outUsd === charge));
      if (f.branchPaid) assert.equal(chargeLine.length, 0, "branch-paid: no company Cash Flow line");
      else assert.ok(chargeLine.length >= 1, "the charge is its own Cash Flow line");

      // ---- retry approval: rejected, nothing doubled
      assert.equal((await f.approve(p.id!)).ok, false);
      assert.equal((await chargeRows(f.sourceType, p.id!)).length, 1); assert.deepEqual(await cash(), c1);

      // ---- the expense is managed by its payment
      const del = await A().deleteCompanyExpense(e.id, PASSWORD); assert.equal(del.ok, false);
      const un = await A().unapproveCompanyExpense(e.id); assert.equal(un.ok, false);
      assert.equal((await chargeRows(f.sourceType, p.id!)).length, 1); assert.deepEqual(await cash(), c1);

      // ---- reversal: the charges stop counting, the row is kept (cancelled) for history
      assert.equal((await f.unapprove(p.id!)).ok, true);
      const cancelled = (await chargeRows(f.sourceType, p.id!))[0];
      assert.equal(cancelled.status, "cancelled"); assert.deepEqual(await cash(), c0, "cash fully restored"); assert.deepEqual(await expTotal(), expBefore);
      await f.unapprove(p.id!); // (Supplier/Declarer unapprove is an idempotent status reset; Transport/Driver refuse) — either way nothing is reversed a second time
      assert.deepEqual(await cash(), c0, "unapproving twice reverses nothing twice"); assert.equal((await chargeRows(f.sourceType, p.id!)).length, 1);

      if (f.sourceType === "branchToBranchPayment") { await f.unapprove(p.id!); return; } // a transfer has no edit step — re-approval below covers the reuse
      // ---- edit charges while pending, re-approve → the SAME expense row is reused with the new amount
      assert.equal((await f.update(p.id!, charge * 2)).ok, true);
      assert.equal((await f.approve(p.id!)).ok, true);
      const again = await chargeRows(f.sourceType, p.id!);
      assert.equal(again.length, 1, "still exactly one expense after a reversal and re-approval"); assert.equal(again[0].id, e.id); assert.deepEqual([again[0].status, again[0].amount], ["approved", charge * 2]);
      // ---- edit to 0 charges → approval leaves nothing counting
      assert.equal((await f.unapprove(p.id!)).ok, true); assert.equal((await f.update(p.id!, 0)).ok, true); assert.equal((await f.approve(p.id!)).ok, true);
      assert.equal((await chargeRows(f.sourceType, p.id!)).filter((r) => r.status === "approved").length, 0, "0 charges → no live expense");
      await f.unapprove(p.id!);
    });
  }

  test("validation: negative, non-numeric and wrong-currency charges are rejected and write nothing; Receive Cash never carries charges", async (t) => {
    if (!ok) return t.skip(why); as("admin");
    const before = await prisma.supplierPayment.count({ where: { supplierId } });
    const base = { supplierId, date: "2026-09-07", amountCdf: 1_000, amountUsd: 0, exchangeRate: 2_500, method: "Cash", referenceNumber: "", notes: "" };
    assert.equal((await A().createSupplierPayment({ ...base, charges: -5 })).ok, false);
    assert.equal((await A().createSupplierPayment({ ...base, charges: Number.NaN })).ok, false);
    const wrongCur = await A().createSupplierPayment({ ...base, charges: 5, chargesCurrency: "USD" }); assert.equal(wrongCur.ok, false);
    assert.equal(await prisma.supplierPayment.count({ where: { supplierId } }), before, "refused → nothing saved");
    const rc = await A().createSupplierPayment({ ...base, date: "2026-09-08", kind: "receive_cash", charges: 99 }) as { ok: boolean; id: string };
    assert.equal(rc.ok, true); assert.equal((await prisma.supplierPayment.findUniqueOrThrow({ where: { id: rc.id } })).charges, 0, "Receive Cash is cash IN — its charges are forced to 0");
    await A().approveSupplierPayment(rc.id); assert.equal((await chargeRows("supplierPayment", rc.id)).length, 0);
    await A().unapproveSupplierPayment(rc.id);
    const noCharge = await A().createTransportPayment({ transportId: await newTransport(1_000, "CDF"), amount: 100, currency: "CDF", date: "2026-09-07", method: "Cash", charges: -1 }); assert.equal(noCharge.ok, false);
  });

  test("permissions and duplicates: a creator cannot approve (no expense appears); an accidental double submit with charges creates one payment; insufficient cash never blocks (existing rule)", async (t) => {
    if (!ok) return t.skip(why); as("creator");
    const c = await A().createDeclarerPayment({ declarerId, date: "2026-09-09", amountCdf: 77_777, amountUsd: 0, exchangeRate: 2_500, method: "Cash", referenceNumber: "", notes: "", charges: 100, chargesCurrency: "CDF" }) as { ok: boolean; id: string };
    assert.equal(c.ok, true);
    assert.equal((await A().createDeclarerPayment({ declarerId, date: "2026-09-09", amountCdf: 77_777, amountUsd: 0, exchangeRate: 2_500, method: "Cash", referenceNumber: "", notes: "", charges: 100, chargesCurrency: "CDF" })).ok, false, "duplicate submit");
    await assert.rejects(A().approveDeclarerPayment(c.id), /permission/i);
    assert.equal((await chargeRows("declarerPayment", c.id)).length, 0, "an unauthorized approval created nothing");
    as("admin");
    // far larger than any cash on hand: still approvable — Available Cash is allowed to go negative (existing rule), charges included
    const before = await cash();
    assert.equal((await A().approveDeclarerPayment(c.id)).ok, true);
    const after = await cash(); assert.equal(after.cdf - before.cdf, -(77_777 + 100));
    await A().unapproveDeclarerPayment(c.id);
  });

  test("Give Cash (approval step, 2026-11-02): pending books nothing; approval books the charges and moves cash once — payment + charges leave cash once; unapproving reverses both; zero charges book nothing", async (t) => {
    if (!ok) return t.skip(why); as("admin");
    const c0 = await cash(), e0 = await expTotal();
    const z = await A().createBranchCashGiven({ branchId, date: "2026-09-13", amountCdf: 9_000, amountUsd: 0, exchangeRate: 2_500, method: "Cash", referenceNumber: "", notes: "", charges: 0 }) as { ok: boolean; id: string };
    assert.equal(z.ok, true); assert.equal((await chargeRows("branchCashGiven", z.id)).length, 0);
    assert.deepEqual(await cash(), c0, "pending: no cash has moved");
    assert.equal((await A().approveBranchCashGiven(z.id)).ok, true);
    assert.deepEqual({ cdf: (await cash()).cdf - c0.cdf + 0 }, { cdf: -9_000 }); assert.equal((await chargeRows("branchCashGiven", z.id)).length, 0, "zero charges book nothing");
    assert.equal((await A().deleteBranchCashGiven(z.id, PASSWORD)).ok, false, "an approved record must be unapproved before it can be deleted");
    assert.equal((await A().unapproveBranchCashGiven(z.id)).ok, true); assert.deepEqual(await cash(), c0);
    assert.equal((await A().deleteBranchCashGiven(z.id, PASSWORD)).ok, true);
    const g = await A().createBranchCashGiven({ branchId, date: "2026-09-14", amountCdf: 0, amountUsd: 20, exchangeRate: 2_500, method: "Bank", referenceNumber: "REF-G", notes: "", charges: 1.5, chargesCurrency: "USD" }) as { ok: boolean; id: string };
    assert.equal(g.ok, true);
    assert.equal((await chargeRows("branchCashGiven", g.id)).length, 0, "pending: no charge expense yet"); assert.deepEqual(await cash(), c0); assert.deepEqual(await expTotal(), e0);
    assert.equal((await A().approveBranchCashGiven(g.id)).ok, true);
    const rows = await chargeRows("branchCashGiven", g.id); assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].status, rows[0].currency, rows[0].amount, rows[0].category.name, rows[0].branchId], ["approved", "USD", 1.5, PAYMENT_CHARGES_CATEGORY, branchId]);
    const c1 = await cash(); assert.ok(Math.abs(c1.usd - c0.usd + 21.5) < 1e-9, "cash USD −(20 + 1.5)"); assert.equal(c1.cdf - c0.cdf + 0, 0);
    const e1 = await expTotal(); assert.ok(Math.abs(e1.usd - e0.usd - 1.5) < 1e-9);
    assert.equal((await A().approveBranchCashGiven(g.id)).ok, false, "approval counts once");
    assert.equal((await A().unapproveBranchCashGiven(g.id)).ok, true);
    assert.equal((await chargeRows("branchCashGiven", g.id))[0].status, "cancelled"); assert.deepEqual(await cash(), c0); assert.deepEqual(await expTotal(), e0);
    assert.equal((await A().deleteBranchCashGiven(g.id, PASSWORD)).ok, true);
    assert.equal(await prisma.branchCashGiven.count({ where: { id: g.id } }), 0);
    const bad = await A().createBranchCashGiven({ branchId, date: "2026-09-15", amountCdf: 100, amountUsd: 0, exchangeRate: 2_500, method: "Cash", referenceNumber: "", notes: "", charges: -2 }); assert.equal(bad.ok, false);
  });

  test("reports reconcile: the General Report's Expenses row and the cash ledger count the charge exactly once", async (t) => {
    if (!ok) return t.skip(why); as("admin");
    const range = { from: D("2026-09-10"), to: D("2026-09-11") };
    const g0 = await getGeneralReportExpenses({ range });
    const p = await A().createSupplierPayment({ supplierId, date: "2026-09-10", amountCdf: 0, amountUsd: 12, exchangeRate: 2_500, method: "Cash", referenceNumber: "", notes: "", charges: 2, chargesCurrency: "USD" }) as { ok: boolean; id: string };
    assert.equal((await getGeneralReportExpenses({ range })).usd, g0.usd, "pending: nothing");
    await A().approveSupplierPayment(p.id);
    const g1 = await getGeneralReportExpenses({ range }); assert.ok(Math.abs(g1.usd - g0.usd - 2) < 1e-9, "General Report: +$2 once");
    const rows = (await getCashLedger({ from: D("2026-09-10"), to: D("2026-09-11") })).filter((r) => fmtDateInput(r.date) === "2026-09-10");
    assert.equal(rows.filter((r) => r.type === "Supplier Payment" && r.outUsd === 12).length, 1, "the principal row");
    assert.equal(rows.filter((r) => r.type === "Company Expense" && r.outUsd === 2).length, 1, "the charge row, once");
    await A().unapproveSupplierPayment(p.id);
    assert.equal((await getGeneralReportExpenses({ range })).usd, g0.usd, "reversed: back to baseline");
  });
});
