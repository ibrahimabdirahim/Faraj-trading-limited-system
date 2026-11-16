// 2026-09-25 "Apply Per-Unit Transport Calculation to Purchase Forms".
//
// Purchase now follows the exact Declarer Dispatch model: the form enters Transport / Unit, the
// stored SupplierPurchaseLine.transportCost is quantity × per unit, derived on the SERVER by the
// one canonical helper (resolveLineTransportAmount → lineTransportFromPerUnit, lib/lineTransport.ts).
// Everything downstream (the line-allocated Transport obligation, the Transport page, statements,
// stock costing which never sees transport) keeps consuming the stored LINE amount, unchanged.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { lineTransportFromPerUnit, lineTransportPerUnit, resolveLineTransportAmount, lineTransportTotal, syncLineTransport, validateLineTransport } from "../lib/lineTransport";
import { transactionLineTransport, transactionTransportTotal, transactionLineTotals } from "../components/suppliers/TransactionProductLines";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*)/.test(l)).join("\n");
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const DATE = new Date("2026-09-25T00:00:00.000Z");
const META = { transporterName: "[test] per-unit transporter", currency: "USD" as const };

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

// The server's own line pipeline (createSupplierPurchase/updateSupplierPurchase), reproduced with
// the same helpers in the same order: resolve each line's amount, save the lines, sync the one
// obligation — server actions themselves need a session and can't be called from here.
type Spec = { name: string; qty: number; price: number; transportPerUnit?: number; transportCost?: number };
async function savePurchase(purchaseId: string, specs: Spec[], userId: string) {
  const lines = specs.map((l) => ({ ...l, transportCost: resolveLineTransportAmount({ quantity: l.qty, transportPerUnit: l.transportPerUnit, transportCost: l.transportCost }) }));
  return prisma.$transaction(async (tx) => {
    await tx.supplierPurchaseLine.deleteMany({ where: { purchaseId } });
    await tx.supplierPurchaseLine.createMany({ data: lines.map((l) => ({ purchaseId, productName: l.name, quantity: l.qty, unitCost: l.price, lineTotal: l.qty * l.price, transportCost: l.transportCost })) });
    return syncLineTransport(tx, { purchaseId }, lineTransportTotal(lines), META, DATE, userId);
  });
}

async function withPurchase(fn: (ctx: { purchaseId: string; userId: string }) => Promise<void>) {
  const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
  const u = uniq();
  const user = await prisma.user.create({ data: { name: `[test] per-unit ${u}`, email: `perunit-${u}@example.invalid`, username: `perunit${u}`, passwordHash: "x", roleId: role.id, allBranches: true } });
  const supplier = await prisma.supplier.create({ data: { name: `[test] per-unit supplier ${u}` } });
  const purchase = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: DATE, totalAmount: 1000, currency: "USD" } });
  try {
    await fn({ purchaseId: purchase.id, userId: user.id });
  } finally {
    await prisma.transport.deleteMany({ where: { purchaseId: purchase.id } });
    await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
    await prisma.supplier.delete({ where: { id: supplier.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
}

describe("Tests 1–5: quantity × transport per unit, through the one canonical helper", () => {
  test("1: 100 × $2 = $200 · 2: 1 × $2 = $2 · 3: 0 × $2 = $0 · 4: 12.5 × $2 = $25", () => {
    assert.equal(lineTransportFromPerUnit(100, 2), 200);
    assert.equal(lineTransportFromPerUnit(1, 2), 2);
    assert.equal(lineTransportFromPerUnit(0, 2), 0);
    assert.equal(lineTransportFromPerUnit(12.5, 2), 25);
    // The purchase table's own line/total figures are the same helper, not a second formula.
    const line = { productId: null, productName: "Rice", quantity: "100", unitCost: "10", declarationFee: "", transportPerUnit: "2" };
    assert.equal(transactionLineTransport(line), 200);
    assert.equal(transactionTransportTotal([line, { ...line, quantity: "12.5" }]), 225);
    assert.equal(transactionLineTotals([line], "hidden").supplierTotal, 1000, "goods total = 100 × $10, transport never inside it");
  });

  test("5: currency — the amount is a number in the purchase's transport currency; USD 100 × $2 = $200 stored and owed in USD", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withPurchase(async ({ purchaseId, userId }) => {
      const res = await savePurchase(purchaseId, [{ name: "Rice", qty: 100, price: 10, transportPerUnit: 2 }], userId);
      assert.deepEqual(res, { action: "created", transporterName: META.transporterName, amount: 200, currency: "USD" });
      const line = await prisma.supplierPurchaseLine.findFirstOrThrow({ where: { purchaseId } });
      assert.equal(line.transportCost, 200, "stored LINE amount = 100 × 2");
      assert.equal(line.lineTotal, 1000, "goods line total = 100 × $10");
      const p = await prisma.supplierPurchase.findUniqueOrThrow({ where: { id: purchaseId } });
      assert.equal(p.totalAmount, 1000, "supplier amount untouched by transport");
    });
  });
});

describe("Tests 6–8: edit, historical, server authority", () => {
  test("6: edit — 100 × $2 = $200; quantity 100 → 200 gives $400; per unit $2 → $3 gives $600 (recomputed on the same obligation row)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withPurchase(async ({ purchaseId, userId }) => {
      await savePurchase(purchaseId, [{ name: "Rice", qty: 100, price: 10, transportPerUnit: 2 }], userId);
      const before = await prisma.transport.findFirstOrThrow({ where: { purchaseId } });
      await savePurchase(purchaseId, [{ name: "Rice", qty: 200, price: 10, transportPerUnit: 2 }], userId);
      let after = await prisma.transport.findFirstOrThrow({ where: { purchaseId } });
      assert.equal(after.id, before.id); assert.equal(after.amount, 400);
      assert.equal((await prisma.supplierPurchaseLine.findFirstOrThrow({ where: { purchaseId } })).transportCost, 400);
      await savePurchase(purchaseId, [{ name: "Rice", qty: 200, price: 10, transportPerUnit: 3 }], userId);
      after = await prisma.transport.findFirstOrThrow({ where: { purchaseId } });
      assert.equal(after.amount, 600);
      assert.equal(await prisma.transport.count({ where: { purchaseId } }), 1, "still one obligation");
    });
  });

  test("7: historical — a stored $200 on 100 units displays as $2/unit; re-saving it untouched stores $200 again (and the awkward 1000 ÷ 300 case too)", async (t) => {
    assert.equal(lineTransportPerUnit(200, 100), 2);
    for (const [amount, qty] of [[200, 100], [1000, 300], [999.99, 7], [1400, 7], [25, 12.5]] as [number, number][]) {
      assert.equal(lineTransportFromPerUnit(qty, lineTransportPerUnit(amount, qty)), amount, `${amount} on ${qty} units round-trips`);
    }
    assert.equal(lineTransportPerUnit(0, 100), 0); assert.equal(lineTransportPerUnit(200, 0), 0); assert.equal(lineTransportPerUnit(null, 100), 0);
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withPurchase(async ({ purchaseId, userId }) => {
      // A pre-2026-09-25 purchase: its line amount was stored directly, never via a per-unit figure.
      await savePurchase(purchaseId, [{ name: "Rice", qty: 100, price: 10, transportCost: 200 }], userId);
      const stored = await prisma.supplierPurchaseLine.findFirstOrThrow({ where: { purchaseId } });
      assert.equal(stored.transportCost, 200, "legacy line amount preserved as-is");
      // Opening it in the form reconstructs $2/unit; saving without changes stores exactly $200.
      const perUnit = lineTransportPerUnit(stored.transportCost, stored.quantity);
      assert.equal(perUnit, 2);
      const res = await savePurchase(purchaseId, [{ name: "Rice", qty: 100, price: 10, transportPerUnit: perUnit }], userId);
      assert.equal(res, null, "nothing changed → the obligation is not rewritten");
      assert.equal((await prisma.supplierPurchaseLine.findFirstOrThrow({ where: { purchaseId } })).transportCost, 200);
    });
  });

  test("8: server authority — quantity 100, transportPerUnit 2, clientTransportTotal 999999 → stored 200; a negative per unit is rejected", () => {
    assert.equal(resolveLineTransportAmount({ quantity: 100, transportPerUnit: 2, transportCost: 999_999 }), 200);
    assert.equal(validateLineTransport([{ transportPerUnit: -1 }], META), "Transport per unit can't be negative.");
    const actions = code("app/actions.ts");
    // Both purchase save paths resolve the amount server-side BEFORE saving/summing the lines.
    const create = actions.slice(actions.indexOf("export async function createSupplierPurchase("), actions.indexOf("export async function updateSupplierPurchase("));
    const update = actions.slice(actions.indexOf("export async function updateSupplierPurchase("));
    for (const [name, src] of [["create", create], ["update", update.slice(0, update.indexOf("\n}\n"))]]) {
      assert.match(src, /\.filter\(\(l\) => l\.productName\?\.trim\(\) && l\.quantity > 0\)\.map\(\(l\) => \(\{ \.\.\.l, transportCost: resolveLineTransportAmount\(l\) \}\)\);/, `${name}SupplierPurchase`);
      assert.match(src, /validateLineTransport\(input\.lines \?\? \[\], input\.transport\)/, `${name}: per-unit validated`);
    }
    assert.match(actions, /export type SupplierPurchaseLineInput = \{ productId\?: string; productName: string; quantity: number; unitCost: number; declarationFee\?: number; transportCost\?: number; transportPerUnit\?: number \};/);
    const form = code("components/suppliers/RecordPurchaseForm.tsx");
    assert.match(form, /transportPerUnit: canRecordTransport \? parseNum\(l\.transportPerUnit \?\? ""\) : undefined/, "the form sends per unit only");
    assert.doesNotMatch(form, /transportCost: canRecordTransport/, "no client-computed line total in the payload");
  });
});

describe("Test 9 + parity: inventory costing untouched; Purchase and Declarer Dispatch share one helper", () => {
  test("9: purchase transport never enters lineTotal, the supplier amount, the pure moving-average formula/engine, or Supplier balance metrics; the obligation stays a separate Transport row. It DOES feed landed/stock cost as of 2026-09-28 (tests/purchaseTransportLandedCost.test.ts) — see that fix's own comment in lib/distribution.ts for why this is not a contradiction: the cost AGGREGATION seam folds transport in before the pure formula/engine ever sees a value.", () => {
    for (const f of ["lib/stockCosting.ts", "lib/metrics.ts", "lib/centralStockPrice.ts"]) assert.doesNotMatch(read(f), /transportCost|transportPerUnit/, f);
    const actions = code("app/actions.ts");
    assert.match(actions, /transportCost: input\.transport \? l\.transportCost \|\| 0 : 0, lineTotal: calculateLineTotal\(l\.quantity, l\.unitCost\)/, "lineTotal = qty × unitCost, transport beside it, never inside");
    assert.doesNotMatch(actions, /totalAmount:\s*input\.totalAmount\s*\+/, "the supplier amount is never inflated by transport");
    const table = code("components/suppliers/TransactionProductLines.tsx");
    const totalsFn = table.slice(table.indexOf("export function transactionLineTotals("), table.indexOf("\n}\n", table.indexOf("export function transactionLineTotals(")));
    assert.doesNotMatch(totalsFn, /transport/i, "goods/declaration/stock totals never include transport");
  });

  test("parity: no purchase-specific transport formula — every per-unit multiplication is lineTransportFromPerUnit / resolveLineTransportAmount from lib/lineTransport.ts", () => {
    const files = ["app/actions.ts", "components/suppliers/RecordPurchaseForm.tsx", "components/suppliers/TransactionProductLines.tsx", "components/suppliers/DeclarerDispatchForm.tsx"];
    for (const f of files) {
      const src = code(f);
      assert.doesNotMatch(src, /purchaseTransportFromPerUnit|purchaseTransport\(|transportPerUnit\s*\*\s*|\*\s*transportPerUnit|parseNum\(l\.transportPerUnit[^)]*\)\s*\*/, `${f}: no second multiplication`);
    }
    assert.match(code("components/suppliers/TransactionProductLines.tsx"), /import \{ transportInCurrency, lineTransportFromPerUnit \} from "@\/lib\/lineTransport";/);
    assert.match(code("components/suppliers/TransactionProductLines.tsx"), /return lineTransportFromPerUnit\(parseLineNum\(l\.quantity\), parseLineNum\(l\.transportPerUnit\)\);/);
    assert.match(code("components/suppliers/DeclarerDispatchForm.tsx"), /const transport = lineTransportFromPerUnit\(qty, transportPerUnit\);/);
    assert.match(code("app/actions.ts"), /transportCost: resolveLineTransportAmount\(l\) \}\);/, "dispatch resolver (FIFO 2026-11-16: the line is pushed with its own cost; transport stays the line amount computed here)");
    // Same UI vocabulary in both forms: "Transport / Unit" entry + derived "Total Transport".
    for (const f of ["components/suppliers/TransactionProductLines.tsx", "components/suppliers/DeclarerDispatchForm.tsx"]) {
      assert.match(code(f), /Transport \/ Unit \(/, f); assert.match(code(f), /Total Transport \(/, f);
    }
    // The purchase summary (2026-09-26): Supplier Total · Declarer Total · Transport Total ·
    // Inventory Value — one block, each party's own figure, transport labelled as a separate obligation.
    const form = code("components/suppliers/RecordPurchaseForm.tsx");
    for (const label of ["Supplier Total", "Declarer Total", "Transport Total", "Inventory Value"]) assert.match(form, new RegExp(`<span className="rl"[^>]*>${label}</span>`));
    assert.match(form, /never added to the Supplier amount/);
  });
});
