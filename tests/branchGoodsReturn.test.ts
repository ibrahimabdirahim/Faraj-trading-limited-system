// 2026-09-27 "Goods Settlement redesign: goods returns, branch balance & Central Stock".
//
// Rules proven here (each against the real local test database unless it is a pure or source pin):
//   • A goods return is NOT limited by the branch's calculated stock — a branch showing 0 can return
//     goods; nothing is fabricated (the branch's own stock reads negative, Central Stock +qty).
//   • The returned goods' value is part of the settlement's stored effect, counted ONCE through the
//     one existing fold; an additional amount adds to it; a settlement saved before this (goodsAccounted
//     false) keeps folding on its entered amount only — no historical balance changes.
//   • Approved returns raise Central Stock, valued at the accepted unit value (goodsAccounted) or the
//     catalogue base cost (historical) through the canonical moving average; drafts do nothing.
//   • The arithmetic is qty × unit value (70 × 3,680 = 257,600; 2,576,000 is 70 × 36,800).
//   • Server-side: computed on the server, one transaction, line-aware duplicate guard, permissions.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchGoodsBalanceOnly, getBranchGoodsDetail } from "../lib/metrics";
import { buildLedger } from "../lib/branchGoodsLedger";
import { getCentralBranch, getBranchStockRowsForBranches, getWarehouseStockRowsForWarehouses, getProductTransactionHistoryPage } from "../lib/distribution";
import { computeBranchGoodsSettlementEffect } from "../lib/currencySettlementMath";
import { goodsReturnedValue, settlementEffectAmounts, additionalFromEffect, unitCostInCurrency, goodsSettlementError } from "../lib/goodsSettlementTotals";
import { branchGoodsSettlementNumber } from "../lib/format";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*)/.test(l)).join("\n");
const RATE = 2290;
const OPENING_DATE = new Date("2026-01-01T00:00:00.000Z");
const DATE = new Date("2026-09-27T00:00:00.000Z");
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch (err) {
    dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`;
    return;
  }
  const databaseUrl = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl))) {
    dbAvailable = false;
    dbSkipReason = "DATABASE_URL doesn't look like a local test database";
  }
});
after(async () => { await prisma.$disconnect(); });

describe("the arithmetic (screenshot investigation) and the shared totals", () => {
  test("70 × 3,680 FC = 257,600 FC — the 2,576,000 in the screenshot is 70 × 36,800, not a display or calculation defect", () => {
    assert.equal(goodsReturnedValue([{ quantity: 70, unitCost: 3680 }]), 257_600);
    assert.equal(goodsReturnedValue([{ quantity: 70, unitCost: 36_800 }]), 2_576_000);
  });

  test("goods value sums lines; unstarted lines (zero quantity / zero value) add nothing; effect = goods in its currency + the additional amounts", () => {
    const lines = [{ quantity: 70, unitCost: 3680 }, { quantity: 10, unitCost: 500 }, { quantity: 0, unitCost: 999 }, { quantity: 5, unitCost: 0 }];
    assert.equal(goodsReturnedValue(lines), 257_600 + 5_000);
    assert.deepEqual(settlementEffectAmounts(262_600, "CDF", 100_000, 20), { amountCdf: 362_600, amountUsd: 20 });
    assert.deepEqual(settlementEffectAmounts(160, "USD", 0, 0), { amountCdf: 0, amountUsd: 160 });
    assert.deepEqual(additionalFromEffect(362_600, 20, 262_600, "CDF"), { additionalCdf: 100_000, additionalUsd: 20 }, "re-opening a saved settlement splits it back losslessly");
  });

  test("currency + rate rules: a default price in the other currency needs a valid rate — null otherwise, never a guess; validation messages are specific", () => {
    assert.equal(unitCostInCurrency(3680, "CDF", "CDF", null), 3680);
    assert.equal(unitCostInCurrency(2290, "CDF", "USD", RATE), 1);
    assert.equal(unitCostInCurrency(1.6, "USD", "CDF", RATE), 1.6 * RATE);
    for (const bad of [null, 0, -3, NaN]) assert.equal(unitCostInCurrency(1.6, "USD", "CDF", bad as number | null), null);
    assert.equal(goodsSettlementError({ goodsValue: 257_600, hasLines: true, additionalCdf: 0, additionalUsd: 0, rate: RATE }), null, "goods alone is a valid settlement — no separate amount required");
    assert.equal(goodsSettlementError({ goodsValue: 257_600, hasLines: true, additionalCdf: 0, additionalUsd: 0, rate: null }), "Enter the exchange rate.");
    assert.equal(goodsSettlementError({ goodsValue: 0, hasLines: true, additionalCdf: 0, additionalUsd: 0, rate: RATE }), "Enter a unit value for the returned goods, or an additional settlement amount.");
    assert.equal(goodsSettlementError({ goodsValue: 0, hasLines: false, additionalCdf: 0, additionalUsd: 0, rate: RATE }), "Enter a CDF amount, a USD amount, or both.");
    assert.equal(goodsSettlementError({ goodsValue: 5, hasLines: true, additionalCdf: -1, additionalUsd: 0, rate: RATE }), "Amount settled can't be negative.");
  });
});

// A branch (opening 1,000,000 FC owed), a fresh product with catalogue base cost 100 FC, and the ONE
// Central Branch. `recordReturn` reproduces createBranchGoodsSettlement's write set exactly — same
// shared helpers, same rows (settlement + lines + the branch stock-out movements) in ONE transaction.
async function withFixture(fn: (ctx: { branchId: string; productId: string; secondProductId: string; centralId: string; userId: string; recordReturn: (input: { lines: { productId: string; quantity: number; unitCost: number }[]; goodsCurrency?: "CDF" | "USD"; additionalCdf?: number; additionalUsd?: number; accounted?: boolean; legacyAmountCdf?: number }) => Promise<{ id: string; seq: number }>; approve: (id: string) => Promise<void> }) => Promise<void>) {
  const central = await getCentralBranch();
  if (!central) throw new Error("no Central Branch in the local test database");
  const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
  const user = await prisma.user.create({ data: { name: `[test] return ${tag}`, email: `return-${tag}@example.invalid`, username: `return${tag}`, passwordHash: "x", roleId: role.id, allBranches: true } });
  const branch = await prisma.branch.create({ data: { name: `[test] return-branch ${tag}`, type: "branch" } });
  const product = await prisma.product.create({ data: { name: `[test] BISC AMAZON ${tag}`, unit: "Unit", baseCost: 100, currency: "CDF" } });
  const second = await prisma.product.create({ data: { name: `[test] BISC TWO ${tag}`, unit: "Unit", baseCost: 200, currency: "CDF" } });
  await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: 1_000_000, amountUsd: 0, convention: "business", effectiveDate: OPENING_DATE, createdById: user.id } });
  const ids: string[] = [];
  const recordReturnFn = async (input: { lines: { productId: string; quantity: number; unitCost: number }[]; goodsCurrency?: "CDF" | "USD"; additionalCdf?: number; additionalUsd?: number; accounted?: boolean; legacyAmountCdf?: number }) => {
    const goodsCurrency = input.goodsCurrency ?? "CDF";
    const goodsValue = goodsReturnedValue(input.lines);
    const accounted = input.accounted !== false;
    const effect = accounted ? settlementEffectAmounts(goodsValue, goodsCurrency, input.additionalCdf ?? 0, input.additionalUsd ?? 0) : { amountCdf: input.legacyAmountCdf ?? 0, amountUsd: 0 };
    return prisma.$transaction(async (tx) => {
      const created = await tx.branchGoodsSettlement.create({
        data: {
          branchId: branch.id, centralBranchId: central.id, date: DATE, currency: goodsCurrency, totalValue: goodsValue, notes: "", amountCdf: effect.amountCdf, amountUsd: effect.amountUsd,
          exchangeRate: RATE, goodsAccounted: accounted, createdById: user.id,
          lines: { create: input.lines.map((l) => ({ productId: l.productId, productName: "x", quantity: l.quantity, unitCost: l.unitCost, lineTotal: l.quantity * l.unitCost })) },
        },
      });
      await tx.stockMovement.createMany({ data: input.lines.map((l) => ({ settlementId: created.id, branchId: branch.id, productId: l.productId, type: "settlement", quantity: -l.quantity, fromName: branch.name, toName: central.name, date: DATE })) });
      ids.push(created.id);
      return created;
    }).then((c) => c);
  };
  const approve = async (id: string) => { await prisma.branchGoodsSettlement.update({ where: { id }, data: { status: "approved", approvedById: user.id, approvedAt: new Date() } }); };
  try {
    await fn({ branchId: branch.id, productId: product.id, secondProductId: second.id, centralId: central.id, userId: user.id, recordReturn: recordReturnFn, approve });
  } finally {
    await prisma.stockMovement.deleteMany({ where: { settlementId: { in: ids } } });
    await prisma.branchGoodsSettlement.deleteMany({ where: { id: { in: ids } } });
    await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: branch.id } });
    await prisma.branch.delete({ where: { id: branch.id } });
    await prisma.product.deleteMany({ where: { id: { in: [product.id, second.id] } } });
    await prisma.user.delete({ where: { id: user.id } });
  }
}

const centralRow = async (centralId: string, productId: string) => (await getWarehouseStockRowsForWarehouses([centralId])).get(centralId)!.find((r) => r.productId === productId)!;
const branchQty = async (branchId: string, productId: string) => (await getBranchStockRowsForBranches([branchId])).get(branchId)!.find((r) => r.productId === productId)!.quantity;

describe("a return is recorded when the branch's calculated stock is 0 — nothing is fabricated", () => {
  test("real DB: branch stock reads 0, the return is saved; nothing changes while it is a draft; once approved Central Stock +70 and the branch's own stock reads −70 (recorded, not clamped, no fake balance)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ branchId, productId, centralId, recordReturn, approve }) => {
      assert.equal(await branchQty(branchId, productId), 0, "the calculated branch stock really is 0");
      const s = await recordReturn({ lines: [{ productId, quantity: 70, unitCost: 3680 }] });
      assert.equal((await centralRow(centralId, productId)).available, 0, "draft: no Central Stock effect");
      assert.equal(await branchQty(branchId, productId), 0, "draft: no branch stock effect");
      assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), { balanceCdf: 1_000_000, balanceUsd: 0 }, "draft: no balance effect");
      await approve(s.id);
      assert.equal((await centralRow(centralId, productId)).available, 70, "Central Stock +70");
      assert.equal(await branchQty(branchId, productId), -70, "the movement is recorded against the branch; the calculated stock is not clamped or patched");
    });
  });

  test("real DB: several products in one return each raise Central Stock by their own quantity", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ productId, secondProductId, centralId, recordReturn, approve }) => {
      const s = await recordReturn({ lines: [{ productId, quantity: 70, unitCost: 3680 }, { productId: secondProductId, quantity: 12, unitCost: 500 }] });
      await approve(s.id);
      assert.deepEqual([(await centralRow(centralId, productId)).available, (await centralRow(centralId, secondProductId)).available], [70, 12]);
    });
  });
});

describe("branch balance: the goods' value reduces what the branch owes — once, with the existing sign and conversion", () => {
  test("real DB: opening 1,000,000 FC owed; 70 × 3,680 FC returned at 2,290 → CDF 742,400 and USD −112.49 (the existing 'both' cross effect); the fold equals computeBranchGoodsSettlementEffect", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ branchId, productId, recordReturn, approve }) => {
      const s = await recordReturn({ lines: [{ productId, quantity: 70, unitCost: 3680 }] });
      await approve(s.id);
      const bal = await getBranchGoodsBalanceOnly(branchId);
      assert.ok(near(bal.balanceCdf, 742_400) && near(bal.balanceUsd, -257_600 / RATE), `${bal.balanceCdf} / ${bal.balanceUsd}`);
      const viaEffect = computeBranchGoodsSettlementEffect(1_000_000, 0, 257_600, 0, RATE);
      assert.ok(near(bal.balanceCdf, viaEffect.afterCdf) && near(bal.balanceUsd, viaEffect.afterUsd), "one canonical function, one result");
    });
  });

  test("real DB: an additional settlement amount adds to the goods value (never replaces or doubles it): 257,600 goods + 100,000 additional → CDF 642,400", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ branchId, productId, recordReturn, approve }) => {
      const s = await recordReturn({ lines: [{ productId, quantity: 70, unitCost: 3680 }], additionalCdf: 100_000 });
      await approve(s.id);
      assert.ok(near((await getBranchGoodsBalanceOnly(branchId)).balanceCdf, 642_400));
      const row = await prisma.branchGoodsSettlement.findUniqueOrThrow({ where: { id: s.id } });
      assert.deepEqual([row.amountCdf, row.totalValue, row.goodsAccounted], [357_600, 257_600, true]);
    });
  });

  test("real DB: USD goods — 100 × $1.60 = $160 reduces USD by 160 and CDF by 160 × 2,290 = 366,400; the goods currency is stored on the settlement", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ branchId, productId, recordReturn, approve }) => {
      const s = await recordReturn({ lines: [{ productId, quantity: 100, unitCost: 1.6 }], goodsCurrency: "USD" });
      await approve(s.id);
      const bal = await getBranchGoodsBalanceOnly(branchId);
      assert.ok(near(bal.balanceCdf, 1_000_000 - 366_400) && near(bal.balanceUsd, -160), `${bal.balanceCdf} / ${bal.balanceUsd}`);
      assert.equal((await prisma.branchGoodsSettlement.findUniqueOrThrow({ where: { id: s.id } })).currency, "USD");
    });
  });

  test("real DB: another branch's balance is untouched; the statement ledger's running balance lands on the same figure as the balance reader", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ branchId, productId, recordReturn, approve }) => {
      const other = await prisma.branch.create({ data: { name: `[test] other-branch ${Date.now()}`, type: "branch" } });
      try {
        const before = await getBranchGoodsBalanceOnly(other.id);
        const s = await recordReturn({ lines: [{ productId, quantity: 70, unitCost: 3680 }] });
        await approve(s.id);
        assert.deepEqual(await getBranchGoodsBalanceOnly(other.id), before, "unrelated branch unchanged");
        const detail = (await getBranchGoodsDetail(branchId))!;
        const ledger = buildLedger(detail, "CDF");
        const settlementRow = ledger.find((x) => x.type === "Goods Settlement");
        assert.ok(settlementRow && settlementRow.reference === branchGoodsSettlementNumber((await prisma.branchGoodsSettlement.findUniqueOrThrow({ where: { id: s.id } })).seq), "the return is its own identifiable transaction");
        assert.ok(near(settlementRow!.amount, -257_600), "with the established sign: reduces what the branch owes");
        assert.ok(near(ledger[ledger.length - 1].balanceAfter, detail.balanceCdf), "ledger running balance = the balance reader");
      } finally { await prisma.branch.delete({ where: { id: other.id } }); }
    });
  });
});

describe("historical compatibility — a settlement saved before the redesign is untouched", () => {
  test("real DB: goodsAccounted false — the balance folds on its ENTERED amount only (descriptive lines add nothing), and Central Stock still values its units at the catalogue base cost", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ branchId, productId, centralId, recordReturn, approve }) => {
      const s = await recordReturn({ lines: [{ productId, quantity: 70, unitCost: 3680 }], accounted: false, legacyAmountCdf: 50_000 });
      await approve(s.id);
      assert.ok(near((await getBranchGoodsBalanceOnly(branchId)).balanceCdf, 950_000), "1,000,000 − 50,000 only");
      const row = await centralRow(centralId, productId);
      assert.deepEqual([row.available, row.unitCost, row.stockValue], [70, 100, 7_000], "catalogue base cost 100, exactly as before");
      assert.equal((await prisma.branchGoodsSettlement.findUniqueOrThrow({ where: { id: s.id } })).goodsAccounted, false);
    });
  });

  test("source: the migration is one additive column with a false default — every existing row keeps its old behaviour", () => {
    const dir = fs.readdirSync(path.join(__dirname, "../database/prisma/migrations")).find((d) => d.includes("branch_settlement_goods_accounted"));
    assert.ok(dir);
    const sql = read(`database/prisma/migrations/${dir}/migration.sql`);
    assert.match(sql, /ALTER TABLE "BranchGoodsSettlement" ADD COLUMN\s+"goodsAccounted" BOOLEAN NOT NULL DEFAULT false;/);
    assert.doesNotMatch(sql, /DROP|DELETE|UPDATE |CREATE TABLE/i);
  });
});

describe("Central Stock valuation and history", () => {
  test("real DB: a goods-accounted return enters Central Stock at its accepted unit value through the canonical moving average (70 @ 3,680 → unit cost 3,680, value 257,600); a USD-priced return converts at THE SETTLEMENT'S stored rate", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ productId, secondProductId, centralId, recordReturn, approve }) => {
      await approve((await recordReturn({ lines: [{ productId, quantity: 70, unitCost: 3680 }] })).id);
      const cdf = await centralRow(centralId, productId);
      assert.deepEqual([cdf.available, cdf.unitCost, cdf.stockValue], [70, 3680, 257_600]);
      await approve((await recordReturn({ lines: [{ productId: secondProductId, quantity: 10, unitCost: 1.6 }], goodsCurrency: "USD" })).id);
      const usd = await centralRow(centralId, secondProductId);
      assert.ok(near(usd.unitCost, 1.6 * RATE) && near(usd.stockValue, 10 * 1.6 * RATE), `${usd.unitCost}`);
    });
  });

  test("real DB: the product history shows the Central Stock inflow (with value, currency and a reference to the originating settlement) and the branch-side stock-out", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ productId, recordReturn, approve }) => {
      const s = await recordReturn({ lines: [{ productId, quantity: 70, unitCost: 3680 }] });
      await approve(s.id);
      const number = branchGoodsSettlementNumber(s.seq);
      const items = (await getProductTransactionHistoryPage(productId, 0, 50)).items;
      const inflow = items.find((r) => r.label === "Goods Return (branch → Central Stock)");
      assert.ok(inflow, "the inflow is listed");
      assert.deepEqual([inflow!.quantity, inflow!.value, inflow!.currency], [70, 257_600, "CDF"]);
      assert.ok(inflow!.reference.includes(number), "linked to the originating settlement");
      assert.deepEqual(items.filter((r) => r.label === "Goods Return (branch stock out)").map((r) => r.quantity), [-70]);
    });
  });
});

describe("immutability, atomicity and duplicate protection", () => {
  test("real DB: recording and approving a return never touches saved reports or statement snapshots", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const before = { reports: await prisma.generatedReport.count(), statements: await prisma.savedStatement.count(), newest: await prisma.generatedReport.findFirst({ orderBy: { generatedAt: "desc" } }) };
    await withFixture(async ({ productId, recordReturn, approve }) => { await approve((await recordReturn({ lines: [{ productId, quantity: 70, unitCost: 3680 }] })).id); });
    assert.deepEqual({ reports: await prisma.generatedReport.count(), statements: await prisma.savedStatement.count(), newest: await prisma.generatedReport.findFirst({ orderBy: { generatedAt: "desc" } }) }, before);
  });

  test("real DB: a failure partway through the write set leaves NO settlement and NO stock movement (one transaction)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ branchId, productId, centralId, userId }) => {
      const counts = async () => [await prisma.branchGoodsSettlement.count({ where: { branchId } }), await prisma.stockMovement.count({ where: { branchId, type: "settlement" } })];
      const before = await counts();
      await assert.rejects(prisma.$transaction(async (tx) => {
        const created = await tx.branchGoodsSettlement.create({ data: { branchId, centralBranchId: centralId, date: DATE, currency: "CDF", totalValue: 1, amountCdf: 1, exchangeRate: RATE, goodsAccounted: true, createdById: userId, lines: { create: [{ productId, productName: "x", quantity: 1, unitCost: 1, lineTotal: 1 }] } } });
        await tx.stockMovement.createMany({ data: [{ settlementId: created.id, branchId, productId, type: "settlement", quantity: -1, fromName: "a", toName: "b", date: DATE }] });
        throw new Error("simulated failure after both writes");
      }));
      assert.deepEqual(await counts(), before);
    });
  });

  test("source: the server computes the effect itself, in one locked transaction, with a line-aware duplicate guard; the stock gate is gone; unexpected failures return a generic message and are logged", () => {
    const actions = code("app/actions.ts");
    const create = actions.slice(actions.indexOf("export async function createBranchGoodsSettlement("), actions.indexOf("function branchGoodsSettlementSnapshot("));
    assert.match(create, /const e = await buildBranchSettlementEffect\(v, input\.branchId, input\.exchangeRate\);/);
    assert.match(create, /withAdvisoryLocks\(\[\[LOCK\.CREATE_DEDUP, input\.branchId\], \[LOCK\.BRANCH_STOCK, input\.branchId\]\], async \(tx\) => \{/);
    assert.match(create, /candidates\.some\(\(c\) => settlementLinesSignature\(c\.lines\) === incoming\)\) throw new RejectedError\(DUPLICATE_SUBMIT_ERROR\)/);
    assert.match(create, /await tx\.stockMovement\.createMany\(\{ data: movements \}\)/);
    assert.match(create, /console\.error\("createBranchGoodsSettlement failed", err\);\n\s+return \{ ok: false, error: "The settlement could not be saved\. Nothing was recorded — please try again\." \};/);
    assert.doesNotMatch(actions, /checkBranchGoodsSettlementStock|Insufficient Branch Stock/);
    const approveFn = actions.slice(actions.indexOf("export async function approveBranchGoodsSettlement("), actions.indexOf("export async function unapproveBranchGoodsSettlement("));
    assert.doesNotMatch(approveFn, /stockCheck|Insufficient/);
    assert.match(approveFn, /updateMany\(\{ where: \{ id, status: "submitted" \}, data: \{ status: "approved"/, "approval is still a single guarded claim");
    for (const f of ["lib/goodsSettlementTotals.ts", "components/branches/accounts/RecordBranchGoodsSettlementForm.tsx"]) assert.doesNotMatch(code(f), /Math\.abs\(/, f);
  });

  test("source: permissions are enforced on the server for create, edit, approve — plus own-branch access; validation messages for real errors", () => {
    const actions = code("app/actions.ts");
    const gate = (fn: string) => actions.slice(actions.indexOf(`export async function ${fn}(`)).match(/requirePermission\("([a-z]+)", "([a-z]+)"\)/)!.slice(1, 3).join(":");
    assert.deepEqual([gate("createBranchGoodsSettlement"), gate("updateBranchGoodsSettlement"), gate("approveBranchGoodsSettlement")], ["branches:create", "branches:edit", "branches:approve"]);
    assert.match(actions.slice(actions.indexOf("export async function createBranchGoodsSettlement(")), /checkBranchAccess\(user\.id, user\.roleRef\?\.key, v\.branch\.id\)/);
    const validate = actions.slice(actions.indexOf("async function validateBranchSettlementInput("), actions.indexOf("export async function getBranchStockOptionsAction("));
    for (const msg of ["Return quantity must be greater than zero for every product.", "Branch not found.", "Unit price can't be negative."]) assert.ok(validate.includes(msg), msg);
    assert.match(actions, /Product not found: /);
    assert.match(actions, /No valid exchange rate to express/);
  });
});
