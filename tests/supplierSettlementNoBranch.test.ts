// 2026-09-27 "Supplier Goods Settlement — remove branch selection".
//
// A Supplier Goods Settlement is between the supplier and the company: the user picks a supplier (no
// branch), and on approval the settled goods leave the ONE Central Branch (supplierSettlementOut in
// getWarehouseStockMaps) while the selected supplier's balance moves through the existing fold — each
// exactly once, both from the same status flip, so nothing can be applied twice and unapproving
// restores both. No branch stock, no branch balance, no Available Cash / Cash Flow is touched.
// SupplierGoodsSettlement.branchId became OPTIONAL (one DROP NOT NULL migration): new rows store null;
// every historical row keeps the branch it was recorded under, as history only. Data rules are proven
// on the local test database through the canonical readers; wiring by source.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getSupplierBalanceOnly, getBranchGoodsBalanceOnly, getCashAtHand } from "../lib/metrics";
import { getSupplierStatement } from "../lib/statementBuilders";
import { getCentralBranch, getWarehouseStockRowsForWarehouses, getBranchStockRowsForBranches, getProductTransactionHistoryPage } from "../lib/distribution";
import { goodsReturnedValue, settlementEffectAmounts } from "../lib/goodsSettlementTotals";
import { goodsSettlementNumber } from "../lib/format";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const fnBody = (src: string, name: string) => { const a = src.indexOf(`export async function ${name}`); return src.slice(a, src.indexOf("\n}\n", a)); };
const RATE = 2290;
const OPENING_DATE = new Date("2026-01-01T00:00:00.000Z");
const DATE = new Date("2026-09-27T00:00:00.000Z");
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

let dbAvailable = false;
let skipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  const col = await prisma.$queryRaw<{ nullable: string }[]>`SELECT is_nullable AS nullable FROM information_schema.columns WHERE table_name = 'SupplierGoodsSettlement' AND column_name = 'branchId'`;
  if (col[0]?.nullable !== "YES") { dbAvailable = false; skipReason = "the local database has not had migration 20260927090000_supplier_settlement_branch_optional applied yet"; }
});
after(async () => { await prisma.$disconnect(); });

// Two suppliers (Faraj owes each 1,000,000 FC), ONE unrelated branch (owes 1,000,000 FC, holds no stock),
// a product with 100 units of Central Stock, and the ONE Central Branch. `record` writes exactly what
// createSupplierGoodsSettlement writes: branchId NULL, server-computed goods value, goodsAccounted.
async function withFixture(fn: (c: {
  supplierId: string; otherSupplierId: string; branchId: string; centralId: string; productId: string;
  record: (i: { lines: { productId: string; quantity: number; value: number }[]; supplierId?: string; branchId?: string | null; accounted?: boolean; legacyAmountCdf?: number }) => Promise<{ id: string; seq: number }>;
  setStatus: (id: string, from: string, to: string) => Promise<number>;
}) => Promise<void>) {
  const central = await getCentralBranch();
  if (!central) throw new Error("no Central Branch in the local test database");
  const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
  const user = await prisma.user.create({ data: { name: `[test] nb ${tag}`, email: `nb-${tag}@example.invalid`, username: `nb${tag}`, passwordHash: "x", roleId: role.id, allBranches: true } });
  const supplier = await prisma.supplier.create({ data: { name: `[test] nb-supplier ${tag}` } });
  const other = await prisma.supplier.create({ data: { name: `[test] nb-other ${tag}` } });
  const branch = await prisma.branch.create({ data: { name: `[test] nb-branch ${tag}`, type: "branch" } });
  const product = await prisma.product.create({ data: { name: `[test] BUNGA ${tag}`, unit: "Bag", baseCost: 100, currency: "CDF", openingQuantity: 100 } });
  for (const s of [supplier, other]) await prisma.supplierOpeningBalance.create({ data: { supplierId: s.id, amountCdf: -1_000_000, amountUsd: 0, effectiveDate: OPENING_DATE } });
  await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: 1_000_000, amountUsd: 0, convention: "business", effectiveDate: OPENING_DATE, createdById: user.id } });
  const ids: string[] = [];
  const record = async (i: { lines: { productId: string; quantity: number; value: number }[]; supplierId?: string; branchId?: string | null; accounted?: boolean; legacyAmountCdf?: number }) => {
    const goodsValue = goodsReturnedValue(i.lines.map((l) => ({ quantity: l.quantity, unitCost: l.value })));
    const accounted = i.accounted !== false;
    const effect = accounted ? settlementEffectAmounts(goodsValue, "CDF", 0, 0) : { amountCdf: i.legacyAmountCdf ?? 0, amountUsd: 0 };
    const created = await prisma.supplierGoodsSettlement.create({
      data: {
        supplierId: i.supplierId ?? supplier.id, branchId: i.branchId === undefined ? null : i.branchId, date: DATE, currency: "CDF", totalValue: goodsValue, notes: "",
        amountCdf: effect.amountCdf, amountUsd: effect.amountUsd, exchangeRate: RATE, goodsAccounted: accounted, createdById: user.id,
        lines: { create: i.lines.map((l) => ({ productId: l.productId, productName: "x", quantity: l.quantity, unitValue: l.value, lineTotal: l.quantity * l.value })) },
      },
    });
    ids.push(created.id);
    return created;
  };
  const setStatus = async (id: string, from: string, to: string) => (await prisma.supplierGoodsSettlement.updateMany({ where: { id, status: from }, data: { status: to } })).count;
  try {
    await fn({ supplierId: supplier.id, otherSupplierId: other.id, branchId: branch.id, centralId: central.id, productId: product.id, record, setStatus });
  } finally {
    await prisma.supplierGoodsSettlement.deleteMany({ where: { id: { in: ids } } });
    await prisma.supplierOpeningBalance.deleteMany({ where: { supplierId: { in: [supplier.id, other.id] } } });
    await prisma.supplier.deleteMany({ where: { id: { in: [supplier.id, other.id] } } });
    await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: branch.id } });
    await prisma.branch.delete({ where: { id: branch.id } });
    await prisma.product.delete({ where: { id: product.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
}
const central = async (centralId: string, productId: string) => (await getWarehouseStockRowsForWarehouses([centralId])).get(centralId)!.find((r) => r.productId === productId)!.available;
const branchStock = async (branchId: string, productId: string) => (await getBranchStockRowsForBranches([branchId])).get(branchId)?.find((r) => r.productId === productId)?.quantity ?? 0;
const cash = async () => { const c = await getCashAtHand(); return { cdf: c.cdf, usd: c.usd }; };
const stmtClosing = async (supplierId: string) => (await getSupplierStatement({ supplierId, from: new Date("2026-01-01T00:00:00.000Z"), to: new Date("2027-01-01T00:00:00.000Z") }))!.statements.find((x) => x.currency === "CDF")!.closingBalance;

describe("a branchless supplier goods settlement — Central Stock and the selected supplier only", () => {
  test("saved with NO branch; draft and submitted change nothing; approval deducts Central Stock −30 and moves ONLY the selected supplier (+15,000 FC); branch stock, branch balance, other supplier and cash untouched; statement = reader; product history names the supplier, no branch", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ supplierId, otherSupplierId, branchId, centralId, productId, record, setStatus }) => {
      const cashBefore = await cash();
      const s = await record({ lines: [{ productId, quantity: 30, value: 500 }] });
      assert.equal((await prisma.supplierGoodsSettlement.findUniqueOrThrow({ where: { id: s.id } })).branchId, null);
      assert.equal(await central(centralId, productId), 100, "draft: no stock effect");
      assert.deepEqual(await getSupplierBalanceOnly(supplierId), { balanceCdf: -1_000_000, balanceUsd: 0 });
      await setStatus(s.id, "draft", "submitted");
      assert.equal(await central(centralId, productId), 100, "submitted: no stock effect");
      assert.equal(await setStatus(s.id, "submitted", "approved"), 1);
      assert.equal(await central(centralId, productId), 70, "Central Stock −30");
      const bal = await getSupplierBalanceOnly(supplierId);
      assert.ok(near(bal.balanceCdf, -985_000), `supplier balance ${bal.balanceCdf}`);
      assert.deepEqual(await getSupplierBalanceOnly(otherSupplierId), { balanceCdf: -1_000_000, balanceUsd: 0 }, "other supplier untouched");
      assert.equal(await branchStock(branchId, productId), 0, "no branch stock effect");
      assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), { balanceCdf: 1_000_000, balanceUsd: 0 }, "no branch balance effect");
      assert.deepEqual(await cash(), cashBefore, "no Available Cash effect");
      assert.ok(near(await stmtClosing(supplierId), bal.balanceCdf), "supplier statement closing = balance reader");
      const row = (await getProductTransactionHistoryPage(productId, 0, 50)).items.find((r) => r.label === "Supplier Goods Settlement (Central Stock out)")!;
      assert.ok(row); assert.equal(row.quantity, -30); assert.ok(row.reference.startsWith(goodsSettlementNumber(s.seq))); assert.ok(row.reference.includes("nb-supplier"), "the movement names the supplier");
      assert.ok(!row.reference.includes("nb-branch"), "never a branch as source or destination");
    });
  });

  test("repeated and simultaneous approval: exactly one wins, stock deducted once, balance moved once; unapproval restores both; a failed transaction rolls back both", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ supplierId, centralId, productId, record, setStatus }) => {
      const s = await record({ lines: [{ productId, quantity: 30, value: 500 }] });
      await setStatus(s.id, "draft", "submitted");
      assert.deepEqual((await Promise.all([setStatus(s.id, "submitted", "approved"), setStatus(s.id, "submitted", "approved")])).sort(), [0, 1]);
      assert.equal(await setStatus(s.id, "submitted", "approved"), 0);
      assert.equal(await central(centralId, productId), 70); assert.ok(near((await getSupplierBalanceOnly(supplierId)).balanceCdf, -985_000));
      assert.equal(await setStatus(s.id, "approved", "submitted"), 1); assert.equal(await setStatus(s.id, "approved", "submitted"), 0);
      assert.equal(await central(centralId, productId), 100); assert.deepEqual(await getSupplierBalanceOnly(supplierId), { balanceCdf: -1_000_000, balanceUsd: 0 });
      await assert.rejects(prisma.$transaction(async (tx) => {
        await tx.supplierGoodsSettlement.updateMany({ where: { id: s.id, status: "submitted" }, data: { status: "approved" } });
        throw new Error("simulated failure");
      }), /simulated failure/);
      assert.equal(await central(centralId, productId), 100); assert.deepEqual(await getSupplierBalanceOnly(supplierId), { balanceCdf: -1_000_000, balanceUsd: 0 });
      assert.equal((await prisma.supplierGoodsSettlement.findUniqueOrThrow({ where: { id: s.id } })).status, "submitted");
    });
  });

  test("historical rows are unchanged: a settlement recorded under a branch still works exactly as before (goodsAccounted → stock + balance; legacy → balance on its entered amount, no stock); its branch is never used for stock", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ supplierId, branchId, centralId, productId, record, setStatus }) => {
      const h = await record({ lines: [{ productId, quantity: 10, value: 500 }], branchId });
      await setStatus(h.id, "draft", "submitted"); await setStatus(h.id, "submitted", "approved");
      assert.equal(await central(centralId, productId), 90, "goods still leave CENTRAL, not the branch it was recorded under");
      assert.equal(await branchStock(branchId, productId), 0);
      assert.ok(near((await getSupplierBalanceOnly(supplierId)).balanceCdf, -995_000));
      const legacy = await record({ lines: [{ productId, quantity: 5, value: 500 }], branchId, accounted: false, legacyAmountCdf: 1_000 });
      await setStatus(legacy.id, "draft", "submitted"); await setStatus(legacy.id, "submitted", "approved");
      assert.equal(await central(centralId, productId), 90, "a pre-redesign row never moves stock");
      assert.ok(near((await getSupplierBalanceOnly(supplierId)).balanceCdf, -994_000), "and folds on its entered amount");
      assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), { balanceCdf: 1_000_000, balanceUsd: 0 });
    });
  });
});

describe("source: the branch is gone from the form, the input and the validation; access, scoping and display handle a null branch; nothing else changed", () => {
  const actions = read("app/actions.ts");
  const section = strip(actions.slice(actions.indexOf("// ---- Supplier Goods Settlements ----"), actions.indexOf("export async function getGoodsSettlementsPage")));
  test("schema + migration: branchId is optional, one DROP NOT NULL, no data rewritten, no FK change", () => {
    const schema = read("database/prisma/schema.prisma");
    const model = schema.slice(schema.indexOf("model SupplierGoodsSettlement {"), schema.indexOf("\n}\n", schema.indexOf("model SupplierGoodsSettlement {")));
    assert.match(model, /branchId     String\?/); assert.match(model, /branch       Branch\?  @relation\(fields: \[branchId\], references: \[id\], onDelete: Cascade\)/);
    const sql = read("database/prisma/migrations/20260927090000_supplier_settlement_branch_optional/migration.sql").replace(/--.*$/gm, "").trim();
    assert.equal(sql, 'ALTER TABLE "SupplierGoodsSettlement" ALTER COLUMN "branchId" DROP NOT NULL;');
  });
  test("input type has no branchId; validation neither requires nor looks up a branch; create stores NULL; update never writes branchId", () => {
    const type = section.slice(section.indexOf("export type SupplierGoodsSettlementInput"), section.indexOf("function settlementLineData"));
    assert.doesNotMatch(type, /branchId/);
    const validate = section.slice(section.indexOf("async function validateGoodsSettlementInput"), section.indexOf("async function checkSettlementBranchAccess"));
    assert.doesNotMatch(validate, /branch/i);
    assert.match(section, /supplierId: input\.supplierId, branchId: null, date: v\.date/);
    const update = strip(fnBody(actions, "updateSupplierGoodsSettlement"));
    assert.doesNotMatch(update.slice(update.indexOf("data: {")), /branchId/);
    assert.doesNotMatch(section, /Branch is required|not a warehouse|prisma\.branch\.findUnique/);
  });
  test("access: every lifecycle action gates on the row's OWN branch only when it has one (historical); a branchless row is gated by the suppliers permission alone", () => {
    assert.match(section, /async function checkSettlementBranchAccess\(userId: string, roleKey: string \| null \| undefined, branchId: string \| null\) \{\s*return branchId \? checkBranchAccess\(userId, roleKey, branchId\) : null;/);
    for (const f of ["updateSupplierGoodsSettlement", "submitSupplierGoodsSettlement", "approveSupplierGoodsSettlement", "unapproveSupplierGoodsSettlement", "rejectSupplierGoodsSettlement", "cancelSupplierGoodsSettlement", "deleteSupplierGoodsSettlement"]) assert.match(strip(fnBody(actions, f)), /checkSettlementBranchAccess\(user\.id, user\.roleRef\?\.key, existing\.branchId\)/, f);
    assert.doesNotMatch(strip(fnBody(actions, "createSupplierGoodsSettlement")), /checkBranchAccess|checkSettlementBranchAccess/);
    for (const f of ["approveSupplierGoodsSettlement", "submitSupplierGoodsSettlement"]) assert.match(strip(fnBody(actions, f)), /requirePermission\("suppliers"/, f);
  });
  test("listing/search scope: branchless rows are visible to every supplier viewer, branch-recorded rows keep the caller's branch scoping; the shared branchWhere itself is unchanged", () => {
    const ba = read("lib/branchAccess.ts");
    assert.match(ba, /export function branchWhere\(access: BranchAccess\): Record<string, unknown> \{\s*return access\.allBranches \? \{\} : \{ branchId: \{ in: access\.branchIds \} \};/);
    assert.match(ba, /export function branchOrBranchlessWhere\(access: BranchAccess\)[\s\S]*OR: \[\{ branchId: \{ in: access\.branchIds \} \}, \{ branchId: null \}\]/);
    assert.match(strip(read("app/(app)/suppliers/goods-settlement/page.tsx")), /where: branchOrBranchlessWhere\(access\)/);
    assert.match(strip(read("lib/listFilters.ts")), /goodsSettlementsWhere[\s\S]*?\.\.\.branchOrBranchlessWhere\(access\)/);
    assert.match(strip(read("lib/search.ts")), /s\.branch \? `\$\{s\.supplier\.name\} → \$\{s\.branch\.name\}` : `\$\{s\.supplier\.name\} → Central Stock`/);
  });
  test("UI: no Branch / Store field or branches prop on the form; no Branch column; the detail says the goods come from Central Stock (naming a historical branch only as 'recorded under')", () => {
    const form = strip(read("components/suppliers/RecordGoodsSettlementForm.tsx"));
    assert.doesNotMatch(form, /Branch \/ Store|branchId|branches/);
    assert.match(form, /deducted from <b>Central Stock<\/b> and the supplier&apos;s balance is updated — no branch stock or balance, and no Available Cash or Cash Flow, is affected/);
    const table = strip(read("components/suppliers/GoodsSettlementsTable.tsx"));
    assert.doesNotMatch(table, /h\("Branch", "branch"\)|branchNames|branches/);
    const modal = strip(read("components/suppliers/GoodsSettlementDetailModal.tsx"));
    assert.match(modal, /Goods from<\/span><span className="rv">Central Stock\{row\.branchName \? ` · recorded under \$\{row\.branchName\}` : ""\}/);
    assert.match(strip(read("app/(app)/suppliers/goods-settlement/page.tsx")), /<RecordGoodsSettlementForm suppliers=\{activeSuppliers\} products=/);
  });
  test("strict separation: Branch Goods Settlement, its Central Stock inflow, the cash ledger and the supplier fold are untouched", () => {
    const d = strip(read("lib/distribution.ts"));
    assert.match(d, /for \(const r of branchSettlementIn\) add\(centralBranch\.id, r\.productId, r\._sum\.quantity\);/);
    assert.match(d, /for \(const r of supplierSettlementOut\) add\(centralBranch\.id, r\.productId, r\._sum\.quantity \? -r\._sum\.quantity : 0\);/);
    assert.match(d, /reference: `\$\{goodsSettlementNumber\(l\.settlement\.seq\)\} · \$\{l\.settlement\.supplier\.name\}`/, "the movement's source is the settlement + supplier, no branch");
    assert.match(strip(fnBody(actions, "createBranchGoodsSettlement")), /branchId: input\.branchId/, "Branch Goods Settlement still records ITS branch");
    const m = strip(read("lib/metrics.ts"));
    assert.match(m, /settlementSign \* settled\.cdf/); assert.doesNotMatch(m.slice(m.indexOf("export async function getCashLedger")), /supplierGoodsSettlement/, "a goods settlement never reaches the cash ledger");
  });
});
