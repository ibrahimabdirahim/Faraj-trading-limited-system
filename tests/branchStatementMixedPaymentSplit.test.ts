// 2026-10-01 "Split every mixed FC/USD received payment in the Branch Statement".
// A Branch Payment that GENUINELY carries both a real FC component (amountCdf) and a real USD
// component (amountUsd) at a stored rate is shown as TWO adjacent rows (FC component first, USD
// component second) with the payment's own date + reference. The rows are the two terms of the one
// canonical fold (cdf = amountCdf + amountUsd × rate), so the running balance, totals and closing are
// identical to the single combined row. Convention (lib/accountSigns.ts): positive = the branch owes
// Faraj, so a received payment REDUCES the running balance (the ticket's "123,000,000 → 127,580,000"
// wording assumed the opposite direction; the effect here is 100,000,000 → 77,000,000 → 72,420,000).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchStatement } from "../lib/statementBuilders";
import { getBranchGoodsBalanceOnly } from "../lib/metrics";
import { buildEntityLedgerRows, buildCrossCurrencyEntityLedgerRows } from "../lib/statementExportRows";
import { branchPaymentNumber } from "../lib/format";

let dbAvailable = false;
let skipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

const FROM = new Date("2000-01-01"), TO = new Date("2100-01-01");
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
type PayInput = { date: string; amountCdf: number; amountUsd: number; direction?: string; rate?: number | null };

async function fixture(opening: number, fn: (c: { branchId: string; name: string; pay: (i: PayInput) => Promise<{ id: string; seq: number }> }) => Promise<void>) {
  const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const branch = await prisma.branch.create({ data: { name: `[test] mixsplit ${tag}`, type: "branch" } });
  const ids: string[] = [];
  if (opening) await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: opening, amountUsd: 0, convention: "business", effectiveDate: new Date("2026-01-01") } });
  const pay = async (i: PayInput) => {
    const p = await prisma.branchPayment.create({ data: { branchId: branch.id, date: new Date(i.date), amountCdf: i.amountCdf, amountUsd: i.amountUsd, settlementDirection: i.direction ?? "both", flowDirection: "branch_to_us", exchangeRate: i.rate === undefined ? 2_290 : i.rate, status: "approved", locked: true, method: "Cash" } });
    ids.push(p.id); return p;
  };
  try { await fn({ branchId: branch.id, name: branch.name, pay }); }
  finally {
    await prisma.branchPayment.deleteMany({ where: { id: { in: ids } } });
    await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: branch.id } });
    await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: branch.id } });
    await prisma.branch.delete({ where: { id: branch.id } });
  }
}
const cdfOf = async (branchId: string) => (await getBranchStatement({ branchId, from: FROM, to: TO }))!.statements.find((s) => s.currency === "CDF")!;
const usdOf = async (branchId: string) => (await getBranchStatement({ branchId, from: FROM, to: TO }))!.statements.find((s) => s.currency === "USD")!;

describe("a genuinely mixed payment (BP-1079 shape: 23,000,000 FC + $2,000 @ 2,290)", () => {
  test("1–5, 10: exactly two adjacent rows, FC first; original date + reference on both; FC row = 23,000,000, USD row = 4,580,000 FC with the original $2,000 shown; running balance 100,000,000 → 77,000,000 → 72,420,000; the pair equals the combined 27,580,000", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await fixture(100_000_000, async ({ branchId, pay }) => {
      const p = await pay({ date: "2026-09-20", amountCdf: 23_000_000, amountUsd: 2_000 });
      const stmt = await cdfOf(branchId);
      const rows = stmt.rows.filter((r) => r.kind === "payment");
      assert.equal(rows.length, 2);
      assert.deepEqual(rows.map((r) => r.reference), [branchPaymentNumber(p.seq), branchPaymentNumber(p.seq)]);
      assert.ok(rows.every((r) => r.date.getTime() === new Date("2026-09-20").getTime()), "original date on both");
      assert.match(rows[0].description, /FC component/); assert.match(rows[1].description, /USD component/);
      assert.deepEqual([rows[0].credit, rows[1].credit], [23_000_000, 4_580_000]);
      assert.deepEqual([rows[0].balance, rows[1].balance], [77_000_000, 72_420_000]);
      assert.equal(rows[0].credit + rows[1].credit, 27_580_000, "combined effect = the original payment");
      assert.equal(stmt.closingBalance, 72_420_000);
      assert.equal(stmt.totalPayments, 27_580_000, "payment total counted once");
      // Export row builder (UI table, PDF, Excel/CSV all call it): USD row names the original $2,000 and shows the rate.
      const ledger = buildEntityLedgerRows("B", stmt).filter((r) => r.kind === "data" && r.reference === branchPaymentNumber(p.seq));
      assert.equal(ledger.length, 2);
      const usdRow = ledger[1] as Extract<(typeof ledger)[number], { kind: "data" }>;
      assert.equal(usdRow.equivalentValue, 2_000); assert.match(usdRow.equivalent, /USD 2,000/); assert.equal(usdRow.rateValue, 2_290);
    });
  });

  test("14: the closing balance of BOTH currencies equals the canonical fold (getBranchGoodsBalanceOnly), and the USD statement is the mirror split with the same single effect", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await fixture(100_000_000, async ({ branchId, pay }) => {
      await pay({ date: "2026-09-20", amountCdf: 23_000_000, amountUsd: 2_000 });
      const cdf = await cdfOf(branchId), usd = await usdOf(branchId);
      const canon = await getBranchGoodsBalanceOnly(branchId);
      assert.ok(near(cdf.closingBalance, canon.balanceCdf) && near(usd.closingBalance, canon.balanceUsd), "closing = canonical fold, both currencies");
      const urows = usd.rows.filter((r) => r.kind === "payment");
      assert.equal(urows.length, 2);
      assert.ok(near(urows[0].credit, 23_000_000 / 2_290) && urows[1].credit === 2_000);
      assert.match(urows[0].description, /FC component/); assert.match(urows[1].description, /USD component/);
    });
  });

  test("6/7: FC-only and USD-only payments stay ONE row each — no empty USD row, no empty FC row, descriptions unchanged", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await fixture(0, async ({ branchId, pay }) => {
      await pay({ date: "2026-09-01", amountCdf: 500_000, amountUsd: 0, direction: "none", rate: null });
      await pay({ date: "2026-09-02", amountCdf: 0, amountUsd: 300, direction: "both" });
      const cdf = (await cdfOf(branchId)).rows.filter((r) => r.kind === "payment");
      assert.equal(cdf.length, 2, "FC-only → 1 row; USD-only → its single (existing) converted row");
      assert.ok(cdf.every((r) => !/component/.test(r.description)));
      assert.deepEqual([cdf[0].credit, cdf[1].credit], [500_000, 300 * 2_290]);
      assert.equal((await usdOf(branchId)).rows.filter((r) => r.kind === "payment").length, 1, "USD statement: only the USD-only payment");
    });
  });

  test("8/9/10: several mixed payments between other transactions — every one split, each pair adjacent, order by date preserved, running balance correct after each component and after later rows", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await fixture(50_000_000, async ({ branchId, pay }) => {
      await prisma.branchGoodsDispatch.create({ data: { branchId, date: new Date("2026-09-10"), currency: "CDF", totalValue: 1_000_000, status: "approved" } });
      const a = await pay({ date: "2026-09-05", amountCdf: 10_000_000, amountUsd: 1_000 });
      const b = await pay({ date: "2026-09-15", amountCdf: 4_000_000, amountUsd: 500 });
      await pay({ date: "2026-09-20", amountCdf: 700_000, amountUsd: 0, direction: "none", rate: null });
      const rows = (await cdfOf(branchId)).rows;
      assert.deepEqual(rows.map((r) => [r.reference.startsWith("BP") || r.kind === "payment" ? "P" : "D", r.credit || r.debit]).slice(0, 5), [["P", 10_000_000], ["P", 2_290_000], ["D", 1_000_000], ["P", 4_000_000], ["P", 1_145_000]]);
      assert.deepEqual(rows[0].reference, branchPaymentNumber(a.seq)); assert.equal(rows[3].reference, branchPaymentNumber(b.seq));
      // 50,000,000 −10,000,000 −2,290,000 +1,000,000 −4,000,000 −1,145,000 −700,000
      assert.deepEqual(rows.map((r) => r.balance), [40_000_000, 37_710_000, 38_710_000, 34_710_000, 33_565_000, 32_865_000]);
      assert.equal(rows.length, 6, "2 + 1 dispatch + 2 + 1 FC-only");
    });
  });

  test("12: a mixed payment with NO stored rate keeps the single-row shape — no rate is invented, no FC equivalent fabricated", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await fixture(0, async ({ branchId, pay }) => {
      await pay({ date: "2026-09-02", amountCdf: 1_000_000, amountUsd: 100, rate: null });
      const rows = (await cdfOf(branchId)).rows.filter((r) => r.kind === "payment");
      assert.equal(rows.length, 1); assert.equal(rows[0].credit, 1_000_000, "FC component only — the USD part has nothing valid to convert");
      assert.ok(!/component/.test(rows[0].description));
    });
  });

  test("11: nothing is written — payments before/after reading the statement are byte-identical, and exactly one BranchPayment exists (no synthetic rows)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await fixture(10_000_000, async ({ branchId, pay }) => {
      const p = await pay({ date: "2026-09-20", amountCdf: 23_000_000, amountUsd: 2_000 });
      const snap = async () => JSON.stringify(await prisma.branchPayment.findMany({ where: { branchId }, orderBy: { id: "asc" } }));
      const before = await snap();
      await cdfOf(branchId); await usdOf(branchId);
      assert.equal(await snap(), before);
      assert.equal(await prisma.branchPayment.count({ where: { branchId } }), 1);
      assert.equal((await prisma.branchPayment.findUniqueOrThrow({ where: { id: p.id } })).amountCdf, 23_000_000);
    });
  });

  test("13: exports — the combined cross-currency ledger (what the PDF/Excel/CSV and screen render) shows the pair once, never re-converted a second time, with totals counted once", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await fixture(100_000_000, async ({ branchId, name, pay }) => {
      const p = await pay({ date: "2026-09-20", amountCdf: 23_000_000, amountUsd: 2_000 });
      const stmts = (await getBranchStatement({ branchId, from: FROM, to: TO }))!.statements;
      const rows = buildCrossCurrencyEntityLedgerRows(name, stmts, "CDF");
      const data = rows.filter((r) => r.kind === "data" && r.reference === branchPaymentNumber(p.seq)) as Extract<(typeof rows)[number], { kind: "data" }>[];
      assert.equal(data.length, 2, "two rows, no third '(converted)' duplicate");
      assert.ok(data.every((r) => !/converted/.test(r.description)));
      const totals = rows.find((r) => r.kind === "totals") as Extract<(typeof rows)[number], { kind: "totals" }>;
      assert.equal(totals.byCurrency[0].totalCreditValue, 27_580_000, "total credit = the one payment, once");
      const closing = rows.find((r) => r.kind === "closing") as Extract<(typeof rows)[number], { kind: "closing" }>;
      assert.equal(closing.byCurrency[0].closingValue, 72_420_000);
    });
  });
});

describe("source — the split lives only in the canonical builder; unique row keys; no schema or creation-flow change", () => {
  const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
  test("the condition uses the stored components + rate (never a description), and the other statement code/UI keys are untouched", () => {
    const src = read("lib/statementBuilders.ts");
    assert.match(src, /const mixed = isBoth && p\.amountCdf !== 0 && p\.amountUsd !== 0 && !!p\.exchangeRate && p\.exchangeRate > 0;/);
    assert.match(src, /paymentEntry\(`\$\{lead\} — USD component`, p\.amountUsd \* rate, rate\)/);
    assert.match(read("components/reports/StatementLedger.tsx"), /<tr key=\{i\}>/, "rows keyed by index — unique even though the pair shares a reference");
  });
});
