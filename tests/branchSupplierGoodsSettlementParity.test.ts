// Regression tests for the 2026-09-19 "FINAL BUSINESS RULE — make Branch Goods Settlement match
// Supplier Goods Settlement" ticket.
//
// Canonical rule (Supplier Goods Settlement, lib/metrics.ts's foldOpeningBalance +
// settleGoodsSettlements, and buildSupplierStatement's own settlement loop, lib/statementReport.ts):
// a Goods Settlement ADDS to the balance unconditionally (reduces debt, same direction as a cash
// payment), via applyCurrencySettlementDirection's "both" formula on the settlement's real
// amountCdf/amountUsd; a zero-amount "legacy" row (recorded before amountCdf/amountUsd existed)
// falls back to its own totalValue/currency instead of contributing 0. On the statement, it is
// `kind: "settlement"` (so buildCurrencyStatement's totalSettlements correctly sums its credit),
// shows real per-product Qty/Unit Value when the settlement has lines (0 lines -> one plain row;
// 1 line -> the real credit row itself carries Qty/Unit Value; 2+ lines -> one zero-delta
// informational row per product, then ONE real credit row per affected currency).
//
// Audit found Branch Goods Settlement's DIRECTION was already correct (fixed 2026-09-18/09-19 —
// see tests/branchGoodsSettlementDirection.test.ts) but three concrete pieces of the SAME formula
// were missing or diverged: (1) buildBranchStatement typed its settlement rows `kind: "goods"`
// instead of `"settlement"`, so a Branch Settlement's real credit was invisible to
// totalSettlements/every summary total built from it; (2) BRANCH_INCLUDE never fetched
// branchGoodsSettlements.lines at all, so a Branch Settlement never showed its per-product
// Qty/Unit Value on the statement, unlike Supplier's; (3) foldBranchGoodsBalance's settlement
// term had no legacy-row (totalValue/currency) fallback, unlike settleGoodsSettlements'. All
// three are fixed here to be byte-for-byte the same formula/shape as Supplier's, never a second
// one. This file proves parity directly: the SAME business event (same amounts, same line
// shapes) produces the SAME statement behavior for both entity types.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { foldOpeningBalance, foldBranchGoodsBalance } from "../lib/metrics";
import { getSupplierStatement, getBranchStatement, type StatementRow } from "../lib/statementReport";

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
  const looksLikeTestDb = /localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl);
  if (!looksLikeTestDb) {
    dbAvailable = false;
    dbSkipReason = `refusing to run write tests — DATABASE_URL doesn't look like a local test database (${databaseUrl.replace(/:[^:@]*@/, ":***@")})`;
  }
});
after(async () => {
  await prisma.$disconnect();
});

describe("Canonical fold formula parity (no DB) — foldOpeningBalance (Supplier) vs foldBranchGoodsBalance (Branch)", () => {
  test("positive opening: a Goods Settlement of 300,000 ADDS identically for both entity types", () => {
    const supplier = foldOpeningBalance([], [], [{ totalValue: 300_000, currency: "CDF", amountCdf: 300_000, amountUsd: 0, date: new Date("2026-02-01") }], { amountCdf: 2_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") });
    const branch = foldBranchGoodsBalance([], [], { amountCdf: 2_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") }, [{ amountCdf: 300_000, amountUsd: 0, date: new Date("2026-02-01"), exchangeRate: null }]);
    assert.equal(supplier.balanceCdf, 2_300_000);
    assert.equal(branch.balanceCdf, 2_300_000);
    assert.equal(supplier.balanceCdf - 2_000_000, branch.balanceCdf - 2_000_000, "the settlement's own effect on the balance must be identical");
  });

  test("negative opening: a Goods Settlement of 300,000 ADDS identically for both entity types (reduces debt, never deepens it)", () => {
    const supplier = foldOpeningBalance([], [], [{ totalValue: 300_000, currency: "CDF", amountCdf: 300_000, amountUsd: 0, date: new Date("2026-02-01") }], { amountCdf: -1_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") });
    const branch = foldBranchGoodsBalance([], [], { amountCdf: -1_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") }, [{ amountCdf: 300_000, amountUsd: 0, date: new Date("2026-02-01"), exchangeRate: null }]);
    assert.equal(supplier.balanceCdf, -700_000);
    assert.equal(branch.balanceCdf, -700_000);
  });

  test("USD: identical settlement effect for both entity types", () => {
    const supplier = foldOpeningBalance([], [], [{ totalValue: 150, currency: "USD", amountCdf: 0, amountUsd: 150, date: new Date("2026-02-01") }], { amountCdf: 0, amountUsd: -400, effectiveDate: new Date("2026-01-01") });
    const branch = foldBranchGoodsBalance([], [], { amountCdf: 0, amountUsd: -400, effectiveDate: new Date("2026-01-01") }, [{ amountCdf: 0, amountUsd: 150, date: new Date("2026-02-01"), exchangeRate: null }]);
    assert.equal(supplier.balanceUsd, -250);
    assert.equal(branch.balanceUsd, -250);
  });

  test("multiple settlements: identical cumulative effect for both entity types", () => {
    const settlements = [
      { totalValue: 100_000, currency: "CDF", amountCdf: 100_000, amountUsd: 0, date: new Date("2026-02-01") },
      { totalValue: 50_000, currency: "CDF", amountCdf: 50_000, amountUsd: 0, date: new Date("2026-02-05") },
    ];
    const supplier = foldOpeningBalance([], [], settlements, { amountCdf: -500_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") });
    const branch = foldBranchGoodsBalance([], [], { amountCdf: -500_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") }, settlements.map((s) => ({ amountCdf: s.amountCdf, amountUsd: s.amountUsd, date: s.date, exchangeRate: null })));
    assert.equal(supplier.balanceCdf, -350_000);
    assert.equal(branch.balanceCdf, -350_000);
  });

  test("legacy-row fallback (amountCdf/amountUsd both 0, falls back to totalValue/currency) — identical for both entity types", () => {
    const legacyRow = { totalValue: 200_000, currency: "CDF", amountCdf: 0, amountUsd: 0, date: new Date("2026-02-01"), exchangeRate: null };
    const supplier = foldOpeningBalance([], [], [legacyRow], { amountCdf: -1_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") });
    const branch = foldBranchGoodsBalance([], [], { amountCdf: -1_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") }, [legacyRow]);
    assert.equal(supplier.balanceCdf, -800_000, "Supplier's legacy fallback must fall back to totalValue/currency, not contribute 0");
    assert.equal(branch.balanceCdf, -800_000, "Branch's legacy fallback (2026-09-19 fix) must behave identically to Supplier's own, never a separate/omitted rule");
  });

  test("a Goods Settlement produces the exact same effect as a cash Payment of the same amount, for both entity types", () => {
    const supplierViaSettlement = foldOpeningBalance([], [], [{ totalValue: 400_000, currency: "CDF", amountCdf: 400_000, amountUsd: 0, date: new Date("2026-02-01") }], { amountCdf: -1_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") });
    const supplierViaPayment = foldOpeningBalance([], [{ amountCdf: 400_000, amountUsd: 0, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null, date: new Date("2026-02-01") }], [], { amountCdf: -1_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") });
    const branchViaSettlement = foldBranchGoodsBalance([], [], { amountCdf: -1_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") }, [{ amountCdf: 400_000, amountUsd: 0, date: new Date("2026-02-01"), exchangeRate: null }]);
    const branchViaPayment = foldBranchGoodsBalance([], [{ amountCdf: 400_000, amountUsd: 0, date: new Date("2026-02-01"), flowDirection: "branch_to_us" }], { amountCdf: -1_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") }, []);
    assert.equal(supplierViaSettlement.balanceCdf, supplierViaPayment.balanceCdf);
    assert.equal(branchViaSettlement.balanceCdf, branchViaPayment.balanceCdf);
    assert.equal(supplierViaSettlement.balanceCdf, branchViaSettlement.balanceCdf);
  });
});

describe("Statement summary card formula parity — StatementLedger.tsx (source inspection)", () => {
  test("Branch's 'Payments Received' and Supplier's 'Total Payments' use the identical totalPayments + totalSettlements formula", () => {
    const src = fs.readFileSync(path.join(__dirname, "../components/reports/StatementLedger.tsx"), "utf8");
    assert.match(src, /label:\s*"Payments Received",\s*value:\s*statement\.totalPayments\s*\+\s*statement\.totalSettlements/, "Branch's card must combine totalPayments+totalSettlements, exactly like Supplier's own Total Payments card below it");
    assert.match(src, /label:\s*"Total Payments",\s*value:\s*statement\.totalPayments\s*\+\s*statement\.totalSettlements/, "Supplier's own combined formula, unchanged — the canonical rule Branch now also follows");
  });
});

describe("Statement row structure parity (DB-backed) — Supplier vs Branch, same settlement shape", () => {
  async function makeSupplierWithSettlement(opts: { openingCdf: number; amountCdf: number; lines?: { productName: string; quantity: number; unitValue: number; lineTotal: number }[] }) {
    const supplier = await prisma.supplier.create({ data: { name: `[test] parity supplier ${Date.now()}-${Math.random()}` } });
    const branch = await prisma.branch.create({ data: { name: `[test] parity supplier-branch ${Date.now()}-${Math.random()}`, type: "branch" } });
    await prisma.supplierOpeningBalance.create({ data: { supplierId: supplier.id, amountCdf: opts.openingCdf, amountUsd: 0, effectiveDate: new Date("2026-01-01") } });
    const settlement = await prisma.supplierGoodsSettlement.create({
      data: {
        supplierId: supplier.id, branchId: branch.id, date: new Date("2026-02-10"), currency: "CDF", totalValue: opts.amountCdf,
        amountCdf: opts.amountCdf, amountUsd: 0, status: "approved",
        lines: opts.lines ? { create: opts.lines } : undefined,
      },
    });
    return {
      supplierId: supplier.id,
      cleanup: async () => {
        await prisma.supplierGoodsSettlementLine.deleteMany({ where: { settlementId: settlement.id } });
        await prisma.supplierGoodsSettlement.delete({ where: { id: settlement.id } });
        await prisma.supplierOpeningBalance.deleteMany({ where: { supplierId: supplier.id } });
        await prisma.supplier.delete({ where: { id: supplier.id } });
        await prisma.branch.delete({ where: { id: branch.id } });
      },
    };
  }
  async function makeBranchWithSettlement(opts: { openingCdf: number; amountCdf: number; lines?: { productName: string; quantity: number; unitCost: number; lineTotal: number }[] }) {
    const branch = await prisma.branch.create({ data: { name: `[test] parity branch ${Date.now()}-${Math.random()}`, type: "branch" } });
    await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: opts.openingCdf, amountUsd: 0, effectiveDate: new Date("2026-01-01") } });
    const settlement = await prisma.branchGoodsSettlement.create({
      data: {
        branchId: branch.id, date: new Date("2026-02-10"), currency: "CDF", totalValue: opts.amountCdf,
        amountCdf: opts.amountCdf, amountUsd: 0, status: "approved",
        lines: opts.lines ? { create: opts.lines } : undefined,
      },
    });
    return {
      branchId: branch.id,
      cleanup: async () => {
        await prisma.branchGoodsSettlementLine.deleteMany({ where: { settlementId: settlement.id } });
        await prisma.branchGoodsSettlement.delete({ where: { id: settlement.id } });
        await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: branch.id } });
        await prisma.branch.delete({ where: { id: branch.id } });
      },
    };
  }
  const settlementRow = (rows: StatementRow[]) => rows.find((r) => r.kind === "settlement" && r.credit > 0);

  test("0 lines: one plain settlement row, kind 'settlement', identical credit/delta shape for Supplier and Branch", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplierWithSettlement({ openingCdf: -1_000_000, amountCdf: 300_000 });
    const b = await makeBranchWithSettlement({ openingCdf: -1_000_000, amountCdf: 300_000 });
    try {
      const supplierStmt = await getSupplierStatement({ supplierId: s.supplierId, from: new Date("2026-02-01"), to: new Date("2026-03-01"), currency: "CDF" });
      const branchStmt = await getBranchStatement({ branchId: b.branchId, from: new Date("2026-02-01"), to: new Date("2026-03-01"), currency: "CDF" });
      const sRow = settlementRow(supplierStmt!.statements[0].rows)!;
      const bRow = settlementRow(branchStmt!.statements[0].rows)!;
      assert.equal(sRow.kind, "settlement");
      assert.equal(bRow.kind, "settlement", "Branch's settlement row must be kind 'settlement', matching Supplier — this is the core parity fix");
      assert.equal(sRow.credit, 300_000);
      assert.equal(bRow.credit, 300_000);
      assert.equal(sRow.debit, 0);
      assert.equal(bRow.debit, 0);
      assert.equal(supplierStmt!.statements[0].totalSettlements, 300_000);
      assert.equal(branchStmt!.statements[0].totalSettlements, 300_000, "Branch's totalSettlements must correctly sum the real credit, matching Supplier — previously always 0 for Branch");
    } finally {
      await s.cleanup();
      await b.cleanup();
    }
  });

  test("1 line: the real credit row itself carries productName/quantity/unitValue, identically for Supplier and Branch", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplierWithSettlement({ openingCdf: -1_000_000, amountCdf: 250_000, lines: [{ productName: "Widget", quantity: 5, unitValue: 50_000, lineTotal: 250_000 }] });
    const b = await makeBranchWithSettlement({ openingCdf: -1_000_000, amountCdf: 250_000, lines: [{ productName: "Widget", quantity: 5, unitCost: 50_000, lineTotal: 250_000 }] });
    try {
      const supplierStmt = await getSupplierStatement({ supplierId: s.supplierId, from: new Date("2026-02-01"), to: new Date("2026-03-01"), currency: "CDF" });
      const branchStmt = await getBranchStatement({ branchId: b.branchId, from: new Date("2026-02-01"), to: new Date("2026-03-01"), currency: "CDF" });
      const sRow = settlementRow(supplierStmt!.statements[0].rows)!;
      const bRow = settlementRow(branchStmt!.statements[0].rows)!;
      assert.equal(sRow.productName, "Widget");
      assert.equal(bRow.productName, "Widget", "Branch's settlement row must carry the real productName, matching Supplier — previously Branch never fetched/showed settlement lines at all");
      assert.equal(sRow.quantity, 5);
      assert.equal(bRow.quantity, 5);
      assert.equal(sRow.unitValue, 50_000);
      assert.equal(bRow.unitValue, 50_000);
      assert.equal(sRow.credit, 250_000);
      assert.equal(bRow.credit, 250_000);
    } finally {
      await s.cleanup();
      await b.cleanup();
    }
  });

  test("2+ lines: one zero-delta informational row per product, then ONE real credit row — identical row count/shape for Supplier and Branch", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplierWithSettlement({
      openingCdf: -1_000_000, amountCdf: 300_000,
      lines: [{ productName: "Alpha", quantity: 2, unitValue: 50_000, lineTotal: 100_000 }, { productName: "Beta", quantity: 4, unitValue: 50_000, lineTotal: 200_000 }],
    });
    const b = await makeBranchWithSettlement({
      openingCdf: -1_000_000, amountCdf: 300_000,
      lines: [{ productName: "Alpha", quantity: 2, unitCost: 50_000, lineTotal: 100_000 }, { productName: "Beta", quantity: 4, unitCost: 50_000, lineTotal: 200_000 }],
    });
    try {
      const supplierStmt = await getSupplierStatement({ supplierId: s.supplierId, from: new Date("2026-02-01"), to: new Date("2026-03-01"), currency: "CDF" });
      const branchStmt = await getBranchStatement({ branchId: b.branchId, from: new Date("2026-02-01"), to: new Date("2026-03-01"), currency: "CDF" });
      const sSettlementRows = supplierStmt!.statements[0].rows.filter((r) => r.kind === "settlement");
      const bSettlementRows = branchStmt!.statements[0].rows.filter((r) => r.kind === "settlement");
      assert.equal(sSettlementRows.length, 3, "sanity: 2 informational product rows + 1 real credit row");
      assert.equal(bSettlementRows.length, 3, "Branch must produce the SAME 3-row shape as Supplier for a multi-product settlement");
      const sInfoRows = sSettlementRows.filter((r) => r.debit === 0 && r.credit === 0);
      const bInfoRows = bSettlementRows.filter((r) => r.debit === 0 && r.credit === 0);
      assert.equal(sInfoRows.length, 2);
      assert.equal(bInfoRows.length, 2, "Branch's 2 informational per-product rows must exist, matching Supplier — previously Branch had none at all");
      assert.deepEqual(new Set(sInfoRows.map((r) => r.productName)), new Set(["Alpha", "Beta"]));
      assert.deepEqual(new Set(bInfoRows.map((r) => r.productName)), new Set(["Alpha", "Beta"]));
      const sReal = sSettlementRows.find((r) => r.credit > 0)!;
      const bReal = bSettlementRows.find((r) => r.credit > 0)!;
      assert.equal(sReal.credit, 300_000);
      assert.equal(bReal.credit, 300_000, "the running balance must only move by the ONE real settlement amount, never a fabricated per-product allocation — identical for Branch");
      // Running balance must only move once, by the real amount, not per informational line.
      // Supplier's statement never inverts its own deltas for display (only Branch/Customer do —
      // see invertForDisplay's own comment), so its closingBalance IS the canonical
      // `opening + settlementDelta` directly: -1,000,000 + 300,000 = -700,000.
      assert.equal(supplierStmt!.statements[0].closingBalance, -700_000);
      // Branch's statement DOES invert every entry's delta for display (2026-09-18 "positive =
      // Faraj owes them" rule, unrelated to this ticket and already covered by
      // tests/settlementReportDirection.test.ts) — its displayed closingBalance is therefore
      // `2*opening - canonical closing`, i.e. 2*(-1,000,000) - (-700,000) = -1,300,000. This
      // confirms the settlement's own credit still moved the running balance by exactly one real
      // amount (never per informational line) on the Branch side too, just expressed through
      // that already-established, separately-tested display transform.
      assert.equal(branchStmt!.statements[0].closingBalance, 2 * -1_000_000 - -700_000);
    } finally {
      await s.cleanup();
      await b.cleanup();
    }
  });
});
