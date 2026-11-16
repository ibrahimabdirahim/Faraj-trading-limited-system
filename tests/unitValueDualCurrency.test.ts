// Regression tests for the 2026-09-21 "Unit Value must show both currencies" display fix.
// lib/unitValue.ts is display-only and delegates to convertOneWay (the app's one canonical
// conversion); UnitValueEquivalent is the one component every screen renders it through.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { unitValueEquivalent, formatUnitValueEquivalent } from "../lib/unitValue";
import { convertOneWay } from "../lib/currencySettlementMath";
import { getBranchStockOptions } from "../lib/distribution";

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
    dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database";
  }
});
after(async () => {
  await prisma.$disconnect();
});

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const RATE = 2850;

describe("conversion: both directions, through the canonical helper only", () => {
  test("1: 1,900 CDF at 2,850 -> ≈ $0.67", () => {
    assert.equal(formatUnitValueEquivalent(1900, "CDF", RATE), "≈ $0.67");
    assert.deepEqual(unitValueEquivalent(1900, "CDF", RATE), { amount: convertOneWay(1900, "CDF", RATE), currency: "USD" });
  });

  test("2: $5 at 2,850 -> ≈ 14,250 FC", () => {
    assert.equal(formatUnitValueEquivalent(5, "USD", RATE), "≈ 14,250 FC");
  });

  test("3: editing the source 1,900 -> 2,000 FC recalculates ≈ $0.67 -> ≈ $0.70; the source itself is whatever was typed", () => {
    assert.equal(formatUnitValueEquivalent(1900, "CDF", RATE), "≈ $0.67");
    assert.equal(formatUnitValueEquivalent(2000, "CDF", RATE), "≈ $0.70");
    assert.equal(formatUnitValueEquivalent(2200, "CDF", RATE), "≈ $0.77");
  });

  test("10: changing the exchange rate changes only the equivalent", () => {
    assert.equal(formatUnitValueEquivalent(1900, "CDF", 2850), "≈ $0.67");
    assert.equal(formatUnitValueEquivalent(1900, "CDF", 1900), "≈ $1");
  });

  test("no applicable rate, or nothing entered -> nothing shown, never a guess", () => {
    for (const rate of [null, undefined, 0, -1, NaN]) assert.equal(formatUnitValueEquivalent(1900, "CDF", rate), null);
    assert.equal(formatUnitValueEquivalent(0, "CDF", RATE), null);
  });

  test("no double conversion: the equivalent of the equivalent returns to the source", () => {
    const usd = unitValueEquivalent(1900, "CDF", RATE)!;
    const back = unitValueEquivalent(usd.amount, usd.currency, RATE)!;
    assert.equal(back.currency, "CDF");
    assert.ok(Math.abs(back.amount - 1900) < 1e-6);
  });

  test("no second conversion formula and no hardcoded rate in the helper or the component", () => {
    const lib = read("lib/unitValue.ts");
    assert.match(lib, /convertOneWay\(amount, currency, /);
    for (const src of [lib, read("components/shared/UnitValueEquivalent.tsx")]) {
      assert.doesNotMatch(src, /\b(2850|2800|2500|3000)\b/);
      assert.doesNotMatch(src, /amount ?[*/] ?rate|rate ?[*/] ?amount/);
    }
  });
});

describe("4–9: Branch Goods Settlement lines (real last purchase prices, mixed currencies)", () => {
  type Line = { productId: string | null; quantity: string; unitCost: string };
  const parseNum = (s: string) => Number(s) || 0;

  test("A = 1,900 FC and B = $40 each show their own pair; editing A or a quantity leaves the other line alone; totals follow the edited value", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const branch = await prisma.branch.create({ data: { name: `[test] uv-branch ${tag}`, type: "branch" } });
    const supplier = await prisma.supplier.create({ data: { name: `[test] uv-supplier ${tag}` } });
    const [a, b] = await Promise.all(["A", "B"].map((n) => prisma.product.create({ data: { name: `[test] uv-${n} ${tag}`, unit: "Unit", baseCost: 1, currency: "CDF" } })));
    try {
      const buy = (productId: string, unitCost: number, currency: string) => prisma.supplierPurchase.create({ data: { supplierId: supplier.id, currency, totalAmount: unitCost, date: new Date("2026-09-21T00:00:00.000Z"), lines: { create: [{ productId, productName: "x", quantity: 1, unitCost, lineTotal: unitCost }] } } });
      await buy(a.id, 1900, "CDF");
      await buy(b.id, 40, "USD");
      const rows = await getBranchStockOptions(branch.id);
      // Exactly the form's own effectiveUnitCost / effectiveCurrency expressions.
      const select = (productId: string): { line: Line; currency: "CDF" | "USD" } => {
        const opt = rows.find((r) => r.productId === productId)!;
        return { line: { productId, quantity: "", unitCost: String(opt.lastPurchasePrice ?? opt.unitCost ?? 0) }, currency: ((opt.lastPurchasePrice != null ? opt.lastPurchaseCurrency : opt.currency) ?? "CDF") as "CDF" | "USD" };
      };
      const A = select(a.id), B = select(b.id);
      assert.deepEqual([A.line.unitCost, A.currency, formatUnitValueEquivalent(parseNum(A.line.unitCost), A.currency, RATE)], ["1900", "CDF", "≈ $0.67"]);
      assert.deepEqual([B.line.unitCost, B.currency, formatUnitValueEquivalent(parseNum(B.line.unitCost), B.currency, RATE)], ["40", "USD", "≈ 114,000 FC"]);

      let lines = [A.line, B.line];
      const update = (i: number, patch: Partial<Line>) => { lines = lines.map((x, j) => (j === i ? { ...x, ...patch } : x)); };
      update(0, { quantity: "10" });
      assert.equal(lines[0].unitCost, "1900", "8: changing Quantity never resets Unit Value");
      assert.equal(parseNum(lines[0].quantity) * parseNum(lines[0].unitCost), 19000, "9: total = qty × the current Unit Value");
      update(0, { unitCost: "2000" });
      assert.equal(parseNum(lines[0].quantity) * parseNum(lines[0].unitCost), 20000);
      assert.equal(formatUnitValueEquivalent(parseNum(lines[0].unitCost), A.currency, RATE), "≈ $0.70");
      assert.equal(lines[1].unitCost, "40", "7: editing A never touches B");
    } finally {
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.product.deleteMany({ where: { id: { in: [a.id, b.id] } } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });
});

describe("wiring: every audited Unit Value renders the one shared component with THAT screen's own rate", () => {
  const SITES: [string, RegExp][] = [
    ["components/branches/accounts/RecordBranchGoodsSettlementForm.tsx", /<UnitValueEquivalent amount=\{parseNum\(l\.unitCost\)\} currency=\{goodsCurrency\} rate=\{rateVal\} \/>/],
    ["components/suppliers/RecordGoodsSettlementForm.tsx", /<UnitValueEquivalent amount=\{parseNum\(l\.value\)\} currency=\{lineCurrency as "CDF" \| "USD"\} rate=\{rateVal\} \/>/],
    ["components/branches/accounts/RecordBranchDispatchForm.tsx", /<UnitValueEquivalent amount=\{parseNum\(l\.unitPrice\)\} currency=\{currency as "CDF" \| "USD"\} rate=\{rateNum\} \/>/],
    ["components/suppliers/TransactionProductLines.tsx", /<UnitValueEquivalent amount=\{price\} currency=\{currency\} rate=\{rateNum\} \/>/],
    ["components/customers/CustomerPaymentDetailModal.tsx", /<UnitValueEquivalent amount=\{l\.unitPrice\} currency=\{currency\} rate=\{sale\.exchangeRate\} \/>/],
    ["components/inventory/DeclarerStockDetailModal.tsx", /<UnitValueEquivalent amount=\{p\.unitCost\} currency=\{cur\(p\.currency\)\} rate=\{p\.exchangeRate\} \/>/],
    ["components/reports/StatementLedger.tsx", /<UnitValueEquivalent amount=\{r\.unitValueValue\} currency=\{r\.currency\} rate=\{r\.rateValue\} \/>/],
    ["components/suppliers/RecordTransportForm.tsx", /<UnitValueEquivalent amount=\{l\.unitCost\} currency=\{lineCurrency\(l\)\} rate=\{sourceCurrency \? sourceExchangeRate : null\} \/>/],
    ["components/customers/SaleProductLines.tsx", /<UnitValueEquivalent amount=\{price\} currency=\{currency\} rate=\{exchangeRate\} \/>/],
    ["components/customers/SaleDetailModal.tsx", /rate=\{sale\.exchangeRate\}/],
    ["components/customers/ReceiveCustomerPaymentForm.tsx", /rate=\{selectedSale\.exchangeRate\}/],
    ["components/suppliers/GoodsSettlementDetailModal.tsx", /rate=\{row\.exchangeRate\}/],
    ["components/branches/accounts/BranchGoodsSettlementDetailModal.tsx", /rate=\{row\.exchangeRate\}/],
    ["components/branches/accounts/BranchDispatchDetailModal.tsx", /rate=\{row\.exchangeRate\}/],
  ];
  for (const [file, pattern] of SITES) test(file, () => assert.match(read(file), pattern));

  test("the editable source inputs are untouched — still bound to their own line state, never to the converted value", () => {
    assert.match(read("components/branches/accounts/RecordBranchGoodsSettlementForm.tsx"), /<input className="num" style=\{\{ textAlign: "right" \}\} placeholder="0" value=\{l\.unitCost\} onChange=\{\(e\) => \{ updateLine\(i, \{ unitCost: e\.target\.value \}\); setError\(null\); \}\} \/>/);
    assert.match(read("components/customers/SaleProductLines.tsx"), /value=\{l\.unitPrice\} onChange=\{\(e\) => updateLine\(i, \{ unitPrice: e\.target\.value \}\)\} \/>/);
    assert.doesNotMatch(read("components/shared/UnitValueEquivalent.tsx"), /<input|onChange/);
  });

  test("detail pop-ups no longer print a bare, currency-less unit value", () => {
    assert.doesNotMatch(read("components/suppliers/GoodsSettlementDetailModal.tsx"), /<td className="num">\{fmt\(l\.value\)\}<\/td>/);
    assert.doesNotMatch(read("components/branches/accounts/BranchGoodsSettlementDetailModal.tsx"), /<td className="num">\{fmt\(l\.unitCost,/);
    assert.doesNotMatch(read("components/branches/accounts/BranchDispatchDetailModal.tsx"), /<td className="num">\{fmt\(l\.unitPrice,/);
  });

  // Final audit (2026-09-21): a historical or weighted-average value is NEVER converted at today's
  // company rate just to show two currencies — only a record's own stored rate, or the rate typed
  // into the form being filled in, is ever handed to the component.
  test("historical value -> its own stored rate: the same 1,900 FC reads differently under each record's rate, and not at all without one", () => {
    assert.equal(formatUnitValueEquivalent(1900, "CDF", 2850), "≈ $0.67");
    assert.equal(formatUnitValueEquivalent(1900, "CDF", 2000), "≈ $0.95");
    assert.equal(formatUnitValueEquivalent(1900, "CDF", null), null);
  });

  test("no screen passes the company's CURRENT rate to a unit value", () => {
    const walk = (dir: string, out: string[] = []): string[] => {
      for (const e of fs.readdirSync(path.join(__dirname, "..", dir), { withFileTypes: true })) {
        if (e.isDirectory()) walk(`${dir}/${e.name}`, out);
        else if (e.name.endsWith(".tsx")) out.push(`${dir}/${e.name}`);
      }
      return out;
    };
    for (const file of [...walk("components"), ...walk("app")]) {
      for (const m of read(file).matchAll(/<UnitValueEquivalent[^>]*rate=\{([^}]*)\}/g)) {
        assert.doesNotMatch(m[1], /currentRate|companyRate|getCurrentExchangeRate/, `${file}: ${m[0]}`);
      }
    }
  });

  test("weighted-average / catalog unit costs stay single-currency but are always currency-labelled", () => {
    const dispatchForm = read("components/suppliers/DeclarerDispatchForm.tsx");
    assert.doesNotMatch(dispatchForm, /UnitValueEquivalent/, "its unit cost is a historical weighted cost and the form has no rate of its own");
    assert.match(dispatchForm, /unitMoney\(c\.unit, c\.cur\)/, "the FIFO cost of the units this line takes (2026-11-16), still currency-labelled");
    for (const f of ["components/inventory/WarehouseStockTable.tsx", "components/inventory/BranchStockTable.tsx"]) {
      const src = read(f);
      assert.doesNotMatch(src, /UnitValueEquivalent/, f);
      // Central Stock (2026-10-29, owner request): the table no longer shows unit-cost columns at all (Product, Quantity, Landed Stock Value, Status).
      // 2026-11-17: Central Stock gained a Price per Product column — the one unitMoney call, fed only by centralUnitPrice (never a raw cost).
      if (f.includes("WarehouseStockTable")) { assert.equal((src.match(/unitMoney\(/g) ?? []).length, 1, f); assert.match(src, /unitMoney\(price, currency\)/, f); assert.doesNotMatch(src, /unitMoney\(r\.unitCost/, f); }
      else assert.match(src, /unitMoney\(r\.unitCost, r\.costCurrency as "CDF" \| "USD"\)/, f);
    }
    assert.doesNotMatch(read("lib/stockCosting.ts"), /unitValue|UnitValueEquivalent/);
  });

  test("the last bare, currency-less unit values are labelled", () => {
    assert.doesNotMatch(read("components/inventory/BranchStockTable.tsx"), /\{fmt\(r\.unitCost\)\} \{r\.costCurrency\}/);
    assert.match(read("components/suppliers/SupplierDetailModal.tsx"), /@ \$\{unitMoney\(l\.unitCost, p\.currency as "CDF" \| "USD"\)\}/);
    assert.doesNotMatch(read("components/suppliers/RecordTransportForm.tsx"), /\{fmt\(l\.unitCost, 2\)\}/);
  });

  test("Customer Payment detail and Declarer Stock history receive the SOURCE record's stored rate from the server", () => {
    assert.match(read("lib/customers.ts"), /currency: s\.currency, exchangeRate: s\.exchangeRate,/);
    assert.match(read("lib/declarers.ts"), /currency: l\.purchase\.currency, exchangeRate: l\.purchase\.exchangeRate,/);
  });

  test("no schema change and no stored converted value came with this", () => {
    const schema = read("database/prisma/schema.prisma");
    assert.doesNotMatch(schema, /unitValueUsd|unitValueCdf|unitCostUsd|unitCostCdf/);
  });
});
