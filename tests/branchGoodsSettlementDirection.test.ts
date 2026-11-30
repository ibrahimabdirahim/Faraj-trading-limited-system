// Regression tests for the 2026-09-19 "Branch Statement — some payments have the wrong direction"
// ticket.
//
// Root cause found: EVERY canonical direction formula (foldBranchGoodsBalance in lib/metrics.ts,
// buildBranchStatement in lib/statementReport.ts, the Before/After preview helpers in
// app/actions.ts) was already correct and mutually consistent per the 2026-09-17/09-18 fixes
// (see tests/branchPaymentFlowDirection.test.ts and tests/settlementReportDirection.test.ts). The
// ONE remaining stale implementation was components/branches/accounts/BranchGoodsDetailModal.tsx's
// own `buildLedger` — the "Transaction history" running-balance table inside the Branch Goods
// detail modal — whose Goods Settlement loop still SUBTRACTED the settlement amount (a leftover
// of the superseded pre-2026-09-18 rule), even though the Payment loop 20 lines above it in the
// SAME function had already been fixed. That made the modal's own running balance silently
// disagree with the "Outstanding balance" figure (foldBranchGoodsBalance) shown directly above it
// in the same modal, whenever a branch had any approved Goods Settlement.
//
// RULE under test throughout (2026-09-21, authoritative — lib/accountSigns.ts): the canonical
// signed balance every surface shows — POSITIVE = the branch owes Faraj; Goods Dispatched adds,
// Branch Payment reduces (flowDirection "branch_to_us") or — a stored historical "us_to_branch"
// row only — increases, Branch Goods Settlement always reduces, identical to a Payment.
//
// buildLedger is exported (2026-09-19, purely additive — no behavior change) specifically so this
// file can exercise the REAL, fixed function directly, never a parallel reimplementation that
// could hide the same class of bug (two independently-written formulas silently disagreeing) —
// exactly this codebase's own established testing philosophy (see settlementReportDirection.
// test.ts's own header comment).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { foldBranchGoodsBalance, getBranchGoodsDetail, type BranchGoodsDetail } from "../lib/metrics";
import { buildLedger } from "../components/branches/accounts/BranchGoodsDetailModal";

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

// Minimal BranchGoodsDetail fixture builder — every field buildLedger/foldBranchGoodsBalance
// actually read, nothing more.
function detail(opts: {
  openingCdf?: number; openingUsd?: number;
  dispatches?: BranchGoodsDetail["dispatches"];
  payments?: BranchGoodsDetail["payments"];
  settlements?: BranchGoodsDetail["settlements"];
}): BranchGoodsDetail {
  return {
    id: "b1", name: "Test Branch", manager: "",
    balanceCdf: 0, balanceUsd: 0,
    cashGiven: [], expenses: [], attributedPayments: [],
    openingCdf: opts.openingCdf ?? 0, openingUsd: opts.openingUsd ?? 0,
    openingEffectiveDate: "2026-01-01", openingNote: "",
    dispatches: opts.dispatches ?? [],
    payments: opts.payments ?? [],
    settlements: opts.settlements ?? [],
  };
}
const payment = (over: Partial<BranchGoodsDetail["payments"][number]>): BranchGoodsDetail["payments"][number] => ({
  id: `p-${Math.random()}`, seq: 1, date: "2026-02-01", amountCdf: 0, amountUsd: 0,
  settlementDirection: "none", flowDirection: "branch_to_us", exchangeRate: null,
  method: "cash", referenceNumber: "", notes: "", status: "approved", locked: true, createdByName: "Tester",
  ...over,
});
const settlement = (over: Partial<BranchGoodsDetail["settlements"][number]>): BranchGoodsDetail["settlements"][number] => ({
  id: `s-${Math.random()}`, seq: 1, date: "2026-02-01", amountCdf: 0, amountUsd: 0, exchangeRate: null,
  currency: "CDF", totalValue: 0, notes: "", status: "approved", lines: [],
  ...over,
});
const dispatch = (over: Partial<BranchGoodsDetail["dispatches"][number]>): BranchGoodsDetail["dispatches"][number] => ({
  id: `d-${Math.random()}`, seq: 1, date: "2026-02-01", currency: "CDF", totalValue: 0, notes: "", status: "approved",
  exchangeRate: null, lines: [],
  ...over,
});

// Cross-checks buildLedger's own final running balance against foldBranchGoodsBalance's
// canonical balanceCdf/balanceUsd for the exact same underlying data — this IS the bug: before
// the fix, these two could disagree the instant a Goods Settlement existed.
function canonicalBalance(d: BranchGoodsDetail, currency: "CDF" | "USD") {
  const { balanceCdf, balanceUsd } = foldBranchGoodsBalance(
    d.dispatches.map((x) => ({ totalValue: x.totalValue, currency: x.currency, date: new Date(x.date) })),
    d.payments.map((p) => ({ amountCdf: p.amountCdf, amountUsd: p.amountUsd, date: new Date(p.date), settlementDirection: p.settlementDirection, exchangeRate: p.exchangeRate, flowDirection: p.flowDirection })),
    // BranchGoodsDetail.openingCdf/Usd are already in the ACCOUNT convention (positive = owes Faraj),
    // not a stored row — `carriedForward` tells the fold to use them as-is.
    d.openingEffectiveDate ? { amountCdf: d.openingCdf, amountUsd: d.openingUsd, effectiveDate: new Date(d.openingEffectiveDate), carriedForward: true } : null,
    d.settlements.map((s) => ({ amountCdf: s.amountCdf, amountUsd: s.amountUsd, date: new Date(s.date), exchangeRate: s.exchangeRate })),
  );
  return currency === "CDF" ? balanceCdf : balanceUsd;
}
function finalLedgerBalance(d: BranchGoodsDetail, currency: "CDF" | "USD"): number {
  const rows = buildLedger(d, currency);
  return rows.length === 0 ? 0 : rows[rows.length - 1].balanceAfter;
}

describe("BranchGoodsDetailModal.buildLedger — every transaction type, cross-checked against the canonical foldBranchGoodsBalance", () => {
  test("Test 1 — normal Branch Payment (flowDirection branch_to_us) REDUCES: +1,000,000 owed, payment 500,000 -> +500,000 owed", () => {
    const d = detail({ openingCdf: 1_000_000, payments: [payment({ amountCdf: 500_000, flowDirection: "branch_to_us" })] });
    const rows = buildLedger(d, "CDF");
    const paymentRow = rows.find((r) => r.type === "Payment")!;
    assert.equal(paymentRow.amount, -500_000, "a branch_to_us payment must be a NEGATIVE change (reduces what is owed)");
    assert.equal(finalLedgerBalance(d, "CDF"), 500_000);
    assert.equal(finalLedgerBalance(d, "CDF"), canonicalBalance(d, "CDF"), "must agree with the canonical fold");
  });

  test("Test 2 — historical/legacy payment (flowDirection defaults to branch_to_us, the pre-2026-09-14 shape) REDUCES exactly like a normal payment", () => {
    // Every payment recorded before BranchPayment.flowDirection existed was backfilled to
    // "branch_to_us" (see lib/currencySettlementMath.ts's own comment) — this is that case.
    const d = detail({ openingCdf: 2_000_000, payments: [payment({ amountCdf: 800_000, flowDirection: "branch_to_us" })] });
    assert.equal(finalLedgerBalance(d, "CDF"), 1_200_000, "a legacy/historical payment must reduce debt exactly like a current one");
    assert.equal(finalLedgerBalance(d, "CDF"), canonicalBalance(d, "CDF"));
  });

  test("Test 3 — reverse payment (flowDirection us_to_branch, e.g. paying down a branch credit) INCREASES the balance", () => {
    const d = detail({ openingCdf: -1_000_000, payments: [payment({ amountCdf: 300_000, flowDirection: "us_to_branch" })] });
    const paymentRow = buildLedger(d, "CDF").find((r) => r.type === "Payment")!;
    assert.equal(paymentRow.amount, 300_000, "a us_to_branch payment must be a POSITIVE change (the only payment that increases what is owed)");
    assert.equal(finalLedgerBalance(d, "CDF"), -700_000);
    assert.equal(finalLedgerBalance(d, "CDF"), canonicalBalance(d, "CDF"));
  });

  test("Test 4 — Branch Goods Settlement REDUCES what is owed: +1,000,000 owed, settlement 400,000 -> +600,000 owed (not +1,400,000)", () => {
    const d = detail({ openingCdf: 1_000_000, settlements: [settlement({ amountCdf: 400_000 })] });
    const settlementRow = buildLedger(d, "CDF").find((r) => r.type === "Goods Settlement")!;
    assert.equal(settlementRow.amount, -400_000, "a Goods Settlement must be a NEGATIVE change (reduces what is owed), the same direction as a Payment");
    assert.equal(finalLedgerBalance(d, "CDF"), 600_000);
    assert.equal(finalLedgerBalance(d, "CDF"), canonicalBalance(d, "CDF"), "the modal's own running balance must agree with the Outstanding Balance figure shown above it in the same modal");
  });

  test("Test 5 — Goods Settlement behaves IDENTICALLY to a branch_to_us Payment of the same amount (economically identical, per the ticket's own framing)", () => {
    const viaSettlement = detail({ openingCdf: 1_000_000, settlements: [settlement({ amountCdf: 400_000 })] });
    const viaPayment = detail({ openingCdf: 1_000_000, payments: [payment({ amountCdf: 400_000, flowDirection: "branch_to_us" })] });
    assert.equal(finalLedgerBalance(viaSettlement, "CDF"), finalLedgerBalance(viaPayment, "CDF"));
  });

  test("Test 6 — Goods Dispatched ADDS (deepens debt)", () => {
    const d = detail({ openingCdf: 500_000, dispatches: [dispatch({ currency: "CDF", totalValue: 300_000 })] });
    const dispatchRow = buildLedger(d, "CDF").find((r) => r.type === "Goods Dispatched")!;
    assert.equal(dispatchRow.amount, 300_000);
    assert.equal(finalLedgerBalance(d, "CDF"), 800_000);
    assert.equal(finalLedgerBalance(d, "CDF"), canonicalBalance(d, "CDF"));
  });

  test("Test 7 — NEGATIVE opening balance (Faraj already owes the branch): dispatch still adds, payment and settlement still reduce", () => {
    const d = detail({
      openingCdf: -2_000_000,
      dispatches: [dispatch({ currency: "CDF", totalValue: 500_000 })],
      payments: [payment({ amountCdf: 100_000, flowDirection: "branch_to_us" })],
      settlements: [settlement({ amountCdf: 200_000 })],
    });
    // -2,000,000 + 500,000 - 100,000 - 200,000 = -1,800,000
    assert.equal(finalLedgerBalance(d, "CDF"), -1_800_000);
    assert.equal(finalLedgerBalance(d, "CDF"), canonicalBalance(d, "CDF"));
  });

  test("Test 8 — POSITIVE opening balance (the branch owes Faraj): same formula, still agrees with the canonical fold", () => {
    const d = detail({
      openingCdf: 2_000_000,
      dispatches: [dispatch({ currency: "CDF", totalValue: 500_000 })],
      payments: [payment({ amountCdf: 100_000, flowDirection: "branch_to_us" })],
      settlements: [settlement({ amountCdf: 200_000 })],
    });
    // 2,000,000 + 500,000 - 100,000 - 200,000 = 2,200,000
    assert.equal(finalLedgerBalance(d, "CDF"), 2_200_000);
    assert.equal(finalLedgerBalance(d, "CDF"), canonicalBalance(d, "CDF"));
  });

  test("Test 9 — FC (CDF): a full mixed scenario across every transaction type stays internally consistent", () => {
    const d = detail({
      openingCdf: 1_500_000,
      dispatches: [dispatch({ currency: "CDF", totalValue: 600_000 }), dispatch({ currency: "CDF", totalValue: 400_000 })],
      payments: [payment({ amountCdf: 300_000, flowDirection: "branch_to_us" }), payment({ amountCdf: 50_000, flowDirection: "us_to_branch" })],
      settlements: [settlement({ amountCdf: 250_000 })],
    });
    // 1,500,000 + 600,000 + 400,000 - 300,000 + 50,000 - 250,000 = 2,000,000
    assert.equal(finalLedgerBalance(d, "CDF"), 2_000_000);
    assert.equal(finalLedgerBalance(d, "CDF"), canonicalBalance(d, "CDF"));
  });

  test("Test 10 — USD: the identical mixed scenario, independent currency, own running total, still consistent", () => {
    const d = detail({
      openingUsd: 800,
      dispatches: [dispatch({ currency: "USD", totalValue: 200 })],
      payments: [payment({ amountUsd: 150, flowDirection: "branch_to_us" })],
      settlements: [settlement({ amountUsd: 100 })],
    });
    // 800 + 200 - 150 - 100 = 750
    assert.equal(finalLedgerBalance(d, "USD"), 750);
    assert.equal(finalLedgerBalance(d, "USD"), canonicalBalance(d, "USD"));
  });

  test("Test 11 — CDF and USD activity never bleed into each other (each currency's own running total is independent)", () => {
    const d = detail({
      openingCdf: 1_000_000, openingUsd: -500,
      settlements: [settlement({ amountCdf: 300_000 }), settlement({ amountUsd: 100 })],
    });
    assert.equal(finalLedgerBalance(d, "CDF"), 700_000);
    assert.equal(finalLedgerBalance(d, "USD"), -600);
  });

  test("Test 12 — running balance: every intermediate row's balanceAfter is a strict running sum, never a re-derivation from the end", () => {
    const d = detail({
      openingCdf: 0,
      settlements: [settlement({ amountCdf: 100, date: "2026-01-01" })],
      payments: [payment({ amountCdf: 50, flowDirection: "us_to_branch", date: "2026-01-02" })],
      dispatches: [dispatch({ currency: "CDF", totalValue: 30, date: "2026-01-03" })],
    });
    const rows = buildLedger(d, "CDF");
    assert.equal(rows.length, 3);
    assert.equal(rows[0].balanceAfter, -100, "after settlement: 0 - 100");
    assert.equal(rows[1].balanceAfter, -50, "after reverse (us_to_branch) payment: -100 + 50");
    assert.equal(rows[2].balanceAfter, -20, "after dispatch: -50 + 30");
  });

  test("Test 13 — pending/rejected/cancelled transactions of every type are excluded entirely, never counted in the running balance", () => {
    const d = detail({
      openingCdf: 0,
      dispatches: [dispatch({ currency: "CDF", totalValue: 999, status: "submitted" })],
      payments: [payment({ amountCdf: 999, status: "pending" })],
      settlements: [settlement({ amountCdf: 999, status: "rejected" })],
    });
    assert.deepEqual(buildLedger(d, "CDF"), []);
  });
});

describe("Statement/export consistency (DB-backed) — getBranchGoodsDetail + buildLedger agree with the real, persisted data", () => {
  test("a real branch with an opening balance, an approved dispatch, an approved payment, and an approved Goods Settlement: the modal's own running balance equals the canonical Outstanding Balance", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await prisma.branch.create({ data: { name: `[test] branchGoodsSettlementDirection ${Date.now()}-${Math.random()}`, type: "branch" } });
    try {
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: -1_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") } });
      await prisma.branchGoodsDispatch.create({ data: { branchId: branch.id, date: new Date("2026-02-01"), currency: "CDF", totalValue: 400_000, status: "approved" } });
      await prisma.branchPayment.create({ data: { branchId: branch.id, date: new Date("2026-02-05"), amountCdf: 150_000, flowDirection: "branch_to_us", status: "approved" } });
      await prisma.branchGoodsSettlement.create({ data: { branchId: branch.id, date: new Date("2026-02-10"), currency: "CDF", totalValue: 200_000, amountCdf: 200_000, status: "approved" } });

      const detailReal = await getBranchGoodsDetail(branch.id);
      assert.ok(detailReal);
      // stored opening −1,000,000 (owes) = +1,000,000; + 400,000 − 150,000 − 200,000 = +1,050,000
      assert.equal(detailReal!.balanceCdf, 1_050_000, "sanity: the canonical Outstanding Balance itself");
      assert.equal(finalLedgerBalance(detailReal!, "CDF"), detailReal!.balanceCdf, "the modal's own 'Transaction history' running balance must land on the exact same figure as the 'Outstanding balance' shown directly above it");
    } finally {
      await prisma.branchGoodsSettlement.deleteMany({ where: { branchId: branch.id } });
      await prisma.branchPayment.deleteMany({ where: { branchId: branch.id } });
      await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: branch.id } });
      await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: branch.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });
});
