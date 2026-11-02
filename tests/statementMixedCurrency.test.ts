// 2026-11-02 — Supplier / Customer / Branch statements with goods in DIFFERENT currencies. Every goods transaction appears in BOTH currencies' statements with its
// product, quantity and unit value; each row states the transaction's ORIGINAL currency and amount; conversions use the transaction's own STORED historical rate and
// are shown with that rate; a transaction with no stored rate is listed (never dropped, never converted) with its original amount; balances reconcile per currency;
// and the on-screen table, Summary view, CSV and Excel export carry the same figures. Real DB fixtures; independent expected values; the real export route for CSV/Excel/PDF.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import ExcelJS from "exceljs";
import { prisma } from "../lib/db";
import { getSupplierStatement, getBranchStatement, getCustomerStatement } from "../lib/statementBuilders";
import { buildCrossCurrencyEntityLedgerRows, type LedgerRow } from "../lib/statementExportRows";
import { applyStatementViewToStatements } from "../lib/statementSummary";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any;
const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const exportRoute = () => require("../app/api/statement/export/route") as typeof import("../app/api/statement/export/route");

let ready = false, skip = "database not reachable";
const tag = `[test] smc ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const F = new Date("2026-08-01T00:00:00.000Z"), T = new Date("2026-12-01T00:00:00.000Z");
let userId = "", supplierId = "", branchId = "", customerId = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  userId = (await prisma.user.create({ data: { name: `${tag} u`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: await bcrypt.hash("pw-test-1234", 4), roleId: role.id, allBranches: true } })).id;
  for (const mod of ["suppliers", "branches", "customers"]) await prisma.userPermission.create({ data: { userId, module: mod, action: "view", allowed: true } });
  token = `${tag}-tok`; await prisma.session.create({ data: { token, userId, expiresAt: new Date(Date.now() + 3_600_000) } });
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} S` } })).id;
  branchId = (await prisma.branch.create({ data: { name: `${tag} B`, type: "branch" } })).id;
  customerId = (await prisma.customer.create({ data: { name: `${tag} C` } })).id;
  const P = (inv: string, date: string, currency: string, rate: number | null, name: string, q: number, u: number) => prisma.supplierPurchase.create({ data: { supplierId, date: new Date(date), invoiceNumber: inv, currency, exchangeRate: rate, totalAmount: q * u, lines: { create: [{ productName: name, quantity: q, unitCost: u, lineTotal: q * u }] } } as never });
  await P("INV-U", "2026-09-01", "USD", 2_800, "Rice", 10, 50);      // USD with a stored rate
  await P("INV-C", "2026-09-02", "CDF", null, "Sugar", 3, 10_000);   // CDF, no rate
  await P("INV-U2", "2026-09-03", "USD", null, "Oil", 2, 50);        // USD, no rate
  await prisma.supplierPayment.create({ data: { supplierId, date: new Date("2026-09-05"), amountCdf: 10_000, amountUsd: 0, method: "Cash", status: "approved" } });
  const D = (date: string, currency: string, total: number, rate: number | null, name: string, q: number, u: number) => prisma.branchGoodsDispatch.create({ data: { branchId, date: new Date(date), currency, totalValue: total, exchangeRate: rate, status: "approved", lines: { create: [{ productName: name, quantity: q, unitPrice: u, lineTotal: total }] } } as never });
  await D("2026-09-01", "USD", 200, 2_800, "Rice", 4, 50); await D("2026-09-02", "CDF", 60_000, null, "Sugar", 6, 10_000);
  const S = (date: string, currency: string, cdf: number, usd: number, rate: number | null, name: string, q: number, u: number) => prisma.customerSale.create({ data: { customerId, date: new Date(date), currency, amountCdf: cdf, amountUsd: usd, exchangeRate: rate, lines: { create: [{ productName: name, quantity: q, unitPrice: u, lineTotal: q * u }] } } as never });
  await S("2026-09-01", "USD", 0, 300, 2_800, "Rice", 6, 50); await S("2026-09-02", "CDF", 40_000, 0, null, "Sugar", 4, 10_000);
  ready = true;
});
after(async () => {
  M._load = origLoad;
  if (customerId) { await prisma.customerSale.deleteMany({ where: { customerId } }).catch(() => {}); await prisma.customer.delete({ where: { id: customerId } }).catch(() => {}); }
  if (branchId) { await prisma.branchGoodsDispatch.deleteMany({ where: { branchId } }).catch(() => {}); await prisma.branch.delete({ where: { id: branchId } }).catch(() => {}); }
  if (supplierId) { await prisma.supplierPayment.deleteMany({ where: { supplierId } }).catch(() => {}); await prisma.supplierPurchase.deleteMany({ where: { supplierId } }).catch(() => {}); await prisma.supplier.delete({ where: { id: supplierId } }).catch(() => {}); }
  if (userId) { await prisma.auditLog.deleteMany({ where: { userId } }); await prisma.session.deleteMany({ where: { userId } }); await prisma.userPermission.deleteMany({ where: { userId } }); await prisma.user.delete({ where: { id: userId } }); }
  await prisma.$disconnect();
});

type Data = Extract<LedgerRow, { kind: "data" }>;
const dataRows = (rows: LedgerRow[]) => rows.filter((r): r is Data => r.kind === "data" && r.date !== "Opening");
const find = (rows: Data[], text: string) => rows.find((r) => r.description.includes(text))!;
const num = (v: unknown) => Number(String(v).replace(/[^0-9.-]/g, ""));

describe("goods in different currencies — Supplier, Customer and Branch statements", () => {
  test("Supplier: every purchase is in BOTH statements with product / qty / unit value; original currency + amount; stored-rate conversion; no-rate rows listed, not converted; balances reconcile", async (t) => {
    if (!ready) return t.skip(skip);
    const st = (await getSupplierStatement({ supplierId, from: F, to: T }))!;
    const cdf = dataRows(buildCrossCurrencyEntityLedgerRows("S", st.statements, "CDF")), usd = dataRows(buildCrossCurrencyEntityLedgerRows("S", st.statements, "USD"));
    // CDF statement
    const riceC = find(cdf, "Rice"); assert.deepEqual([riceC.qty, riceC.unitValue, riceC.debit, riceC.original, riceC.rate, riceC.equivalent], ["10", "140,000 FC", "1,400,000 FC", "$500", "2,800", "CDF 1,400,000"], "USD purchase read in CDF: converted at ITS stored 2,800, original $500 kept");
    assert.equal(riceC.balanceValue, -1_400_000);
    const sugarC = find(cdf, "Sugar"); assert.deepEqual([sugarC.qty, sugarC.unitValue, sugarC.debit, sugarC.original, sugarC.rate], ["3", "10,000 FC", "30,000 FC", "30,000 FC", "—"]);
    const oilC = find(cdf, "Oil"); assert.deepEqual([oilC.qty, oilC.unitValue, oilC.original, oilC.debit, oilC.balance], ["2", "$50", "$100", "—", "—"], "no stored rate: listed with its original $ figures, NOT converted, no balance effect");
    assert.match(oilC.description, /no recorded rate/);
    // USD statement
    const riceU = find(usd, "Rice"); assert.deepEqual([riceU.qty, riceU.unitValue, riceU.debit, riceU.original, riceU.rate, riceU.equivalent], ["10", "$50", "$500", "$500", "2,800", "CDF 1,400,000"]);
    const sugarU = find(usd, "Sugar"); assert.deepEqual([sugarU.original, sugarU.debit, sugarU.balance, sugarU.unitValue], ["30,000 FC", "—", "—", "10,000 FC"], "CDF purchase with no rate is listed in the USD statement (it used to vanish), not converted");
    const oilU = find(usd, "Oil"); assert.equal(oilU.debit, "$100");
    // reconciliation per currency, independently: CDF = −(1,400,000 + 30,000) + 10,000 ; USD = −(500 + 100)
    const closing = (cur: "CDF" | "USD") => st.statements.find((s) => s.currency === cur)!.closingBalance;
    assert.equal(closing("CDF"), -1_420_000); assert.equal(closing("USD"), -600);
    for (const cur of ["CDF", "USD"] as const) {
      const s = st.statements.find((x) => x.currency === cur)!;
      assert.ok(Math.abs(s.openingBalance + s.rows.reduce((a, r) => a + (r.balance - (s.rows[s.rows.indexOf(r) - 1]?.balance ?? s.openingBalance)), 0) - s.closingBalance) < 1e-6);
    }
    // the purchase's equivalent rows add up to the converted total (no rounding drift)
    assert.equal(st.statements.find((s) => s.currency === "CDF")!.rows.filter((r) => r.description.includes("CDF equivalent")).reduce((a, r) => a + r.debit, 0), 1_400_000);
  });
  test("Branch: dispatch in USD (stored rate) and CDF (no rate): both currencies list both goods lines; closing balances 620,000 FC / $200", async (t) => {
    if (!ready) return t.skip(skip);
    const st = (await getBranchStatement({ branchId, from: F, to: T }))!;
    const cdf = dataRows(buildCrossCurrencyEntityLedgerRows("B", st.statements, "CDF")), usd = dataRows(buildCrossCurrencyEntityLedgerRows("B", st.statements, "USD"));
    const rice = find(cdf, "Rice"); assert.deepEqual([rice.qty, rice.unitValue, rice.debit, rice.original, rice.rate], ["4", "140,000 FC", "560,000 FC", "$200", "2,800"]);
    assert.deepEqual([find(cdf, "Sugar").original, find(cdf, "Sugar").debit], ["60,000 FC", "60,000 FC"]);
    assert.deepEqual([find(usd, "Rice").original, find(usd, "Rice").debit, find(usd, "Sugar").original, find(usd, "Sugar").debit, find(usd, "Sugar").qty], ["$200", "$200", "60,000 FC", "—", "6"]);
    assert.equal(st.statements.find((s) => s.currency === "CDF")!.closingBalance, 620_000); assert.equal(st.statements.find((s) => s.currency === "USD")!.closingBalance, 200);
  });
  test("Customer: sale in USD (stored rate) and CDF (no rate) — same rules; closing 880,000 FC / $300", async (t) => {
    if (!ready) return t.skip(skip);
    const st = (await getCustomerStatement({ customerId, from: F, to: T }))!;
    const cdf = dataRows(buildCrossCurrencyEntityLedgerRows("C", st.statements, "CDF")), usd = dataRows(buildCrossCurrencyEntityLedgerRows("C", st.statements, "USD"));
    const rice = find(cdf, "Rice"); assert.deepEqual([rice.qty, rice.unitValue, rice.debit, rice.original, rice.rate, rice.equivalent], ["6", "140,000 FC", "840,000 FC", "$300", "2,800", "CDF 840,000"]);
    assert.deepEqual([find(usd, "Sugar").original, find(usd, "Sugar").debit, find(usd, "Sugar").unitValue], ["40,000 FC", "—", "10,000 FC"]);
    assert.equal(st.statements.find((s) => s.currency === "CDF")!.closingBalance, 880_000); assert.equal(st.statements.find((s) => s.currency === "USD")!.closingBalance, 300);
  });
  test("Summary view keeps one row per transaction with the same original amount and the same closing balance", async (t) => {
    if (!ready) return t.skip(skip);
    const st = (await getSupplierStatement({ supplierId, from: F, to: T }))!;
    const summary = applyStatementViewToStatements(st.statements, "summary");
    for (const cur of ["CDF", "USD"] as const) assert.equal(summary.find((s) => s.currency === cur)!.closingBalance, st.statements.find((s) => s.currency === cur)!.closingBalance);
    const rows = dataRows(buildCrossCurrencyEntityLedgerRows("S", summary, "CDF"));
    assert.equal(find(rows, "CDF equivalent").original, "$500"); assert.equal(find(rows, "CDF equivalent").debitValue, 1_400_000);
  });
  test("exports: CSV and Excel carry the SAME rows and the Original Amount column as the on-screen builder (PDF renders)", async (t) => {
    if (!ready) return t.skip(skip);
    const { POST } = exportRoute();
    const body = { kind: "supplier", entityId: supplierId, preset: "custom", customFrom: "2026-08-01", customTo: "2026-11-30", currency: "CDF" };
    const call = (format: string) => POST(new Request("http://x/api/statement/export", { method: "POST", body: JSON.stringify({ ...body, format }) }));
    const st = (await getSupplierStatement({ supplierId, from: F, to: T }))!;
    const expected = buildCrossCurrencyEntityLedgerRows("S", st.statements, "CDF");

    const csv = await (await call("csv")).text();
    const lines = csv.split("\r\n"); assert.equal(lines[0], "Date,Reference,Description / Goods,Qty,Unit Value,Debit,Credit,Original Amount,Rate,Equivalent,Balance");
    const parse = (l: string) => { const out: string[] = []; let cur = "", q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === "," && !q) { out.push(cur); cur = ""; } else cur += ch; } out.push(cur); return out; };
    const csvData = lines.slice(1).map(parse).filter((c) => c.length === 11 && c[2] && !["TOTAL", "CLOSING BALANCE"].includes(c[0]) && c[0] !== "Opening" && !c[0].includes("SUPPLIER:"));
    const wantData = dataRows(expected);
    assert.equal(csvData.length, wantData.length, "same number of rows as the on-screen ledger");
    wantData.forEach((w, i) => assert.deepEqual(csvData[i], [w.date, w.reference, w.description, w.qty, w.unitValue, w.debit, w.credit, w.original, w.rate, w.equivalent, w.balance], `CSV row ${i}`));

    const xlBuf = Buffer.from(await (await call("excel")).arrayBuffer());
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(xlBuf as never);
    const ws = wb.worksheets[0]; let headerRow = 0; ws.eachRow((row, n) => { if (!headerRow && row.getCell(1).value === "Date") headerRow = n; });
    assert.ok(headerRow > 0); assert.equal(ws.getRow(headerRow).getCell(8).value, "Original Amount"); assert.equal(ws.getRow(headerRow).getCell(11).value, "Balance");
    const xlData: { desc: string; original: number | string; balance: number | string }[] = [];
    ws.eachRow((row, n) => { if (n > headerRow && typeof row.getCell(1).value === "string" && /\d{2} \w{3} \d{4}/.test(String(row.getCell(1).value))) xlData.push({ desc: String(row.getCell(3).value), original: row.getCell(8).value as number, balance: row.getCell(11).value as number }); });
    assert.equal(xlData.length, wantData.length);
    wantData.forEach((w, i) => { assert.equal(xlData[i].desc, w.description); assert.equal(Number(xlData[i].original) || 0, w.originalValue ?? 0, `Excel original ${i}`); assert.equal(xlData[i].balance, w.balanceValue === null ? "—" : w.balanceValue, `Excel balance ${i}`); });
    assert.ok(num(find(wantData, "Rice").original) === 500);

    const pdf = await call("pdf"); assert.equal(pdf.headers.get("Content-Type"), "application/pdf"); assert.ok((await pdf.arrayBuffer()).byteLength > 2_000);
  });
});
