// Regression tests for "Customer New Sale — auto-prefill Unit Price from the most recent purchase"
// (2026-09-21).
//
// Root cause: the Sales page handed the form products as {id, name, unit, barcode} only — no price
// data at all — and SaleProductLines' product-selection handler never wrote unitPrice. Fix: the
// page uses the existing canonical builder getDispatchProductOptions (last purchase unit price per
// exact product id, catalog cost fallback), and selection writes the default ONCE via
// lib/productDefaultPrice.ts. The server was already correct: it saves the submitted unitPrice.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getDispatchProductOptions } from "../lib/distribution";
import { defaultUnitPriceIn, savedProductPrice, defaultCentralPriceIn } from "../lib/productDefaultPrice";
import { formatUnitValueEquivalent } from "../lib/unitValue";
import { convertOneWay } from "../lib/currencySettlementMath";
import { foldCustomerBalance } from "../lib/customers";
import { calculateLineTotal } from "../lib/calc";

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
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const RATE = 2850;

// The form's own selection + edit transitions, using the real helper. The wiring tests below pin
// SaleProductLines to these exact expressions. 2026-10-08 owner rule: the sale's default is the
// CURRENT CENTRAL STOCK PRICE (defaultCentralPriceIn), no longer the last purchase price —
// defaultUnitPriceIn/savedProductPrice (still exercised below) now serve the Purchase form only.
type Line = { productId: string | null; quantity: string; unitPrice: string };
type Option = Awaited<ReturnType<typeof getDispatchProductOptions>>[number];
const select = (lines: Line[], i: number, productId: string, options: Option[], currency: "CDF" | "USD", rate: number | null): Line[] => {
  const matched = options.find((p) => p.id === productId) ?? null;
  const changed = productId !== lines[i].productId;
  const price = changed ? defaultCentralPriceIn(matched, currency, rate) : null;
  return lines.map((x, j) => (j === i ? { ...x, productId, ...(changed ? { unitPrice: price != null ? String(price) : "" } : {}) } : x));
};
const update = (lines: Line[], i: number, patch: Partial<Line>) => lines.map((x, j) => (j === i ? { ...x, ...patch } : x));
const total = (l: Line) => calculateLineTotal(Number(l.quantity) || 0, Number(l.unitPrice) || 0);
const BLANK: Line = { productId: null, quantity: "", unitPrice: "" };

describe("price lookup (real database) — the canonical builder the Sales page now uses", () => {
  test("1–6, 11, 12, 14, 15: latest purchase UNIT price per exact product id; never a total, transport, an older or a voided purchase", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const tag = uniq();
    const supplier = await prisma.supplier.create({ data: { name: `[test] sale-price-supplier ${tag}` } });
    const mk = (name: string, baseCost = 0) => prisma.product.create({ data: { name: `[test] ${name} ${tag}`, unit: "Unit", baseCost, currency: "CDF" } });
    const [africa, single, usd, never, twin] = await Promise.all([mk("AFRICA"), mk("SINGLE"), mk("USDPROD"), mk("NEVER", 640), mk("AFRICA")]);
    const ids = [africa, single, usd, never, twin].map((p) => p.id);
    try {
      const buy = async (productId: string, unitCost: number, date: string, currency = "CDF", extra: { quantity?: number; transportCost?: number; voided?: boolean } = {}) => {
        const quantity = extra.quantity ?? 1;
        await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, currency, totalAmount: unitCost * quantity, date: new Date(`${date}T00:00:00.000Z`), voidedAt: extra.voided ? new Date() : null, lines: { create: [{ productId, productName: "x", quantity, unitCost, lineTotal: unitCost * quantity, transportCost: extra.transportCost ?? 0 }] } } });
        await new Promise((r) => setTimeout(r, 5));
      };
      await buy(africa.id, 10_000, "2026-09-01");
      await buy(africa.id, 15_000, "2026-09-20", "CDF", { quantity: 400, transportCost: 1_000 }); // the latest real one
      await buy(africa.id, 12_000, "2026-09-10"); // entered later, but an OLDER business date
      await buy(africa.id, 99_999, "2026-09-25", "CDF", { voided: true });
      await buy(single.id, 14_652, "2026-09-15");
      await buy(usd.id, 5, "2026-09-15", "USD");
      await buy(twin.id, 777, "2026-09-15"); // same NAME as AFRICA, different id

      const options = await getDispatchProductOptions();
      const opt = (id: string) => options.find((p) => p.id === id)!;
      for (const id of ids) assert.ok(opt(id), "13: every saved product is in the New Sale picker list");

      assert.equal(defaultUnitPriceIn(opt(single.id), "CDF", RATE), 14_652, "1: one purchase");
      assert.equal(defaultUnitPriceIn(opt(africa.id), "CDF", RATE), 15_000, "2/4/5/6: latest by business date — not 10,000 / 12,000, not 6,000,000 (total), not 16,000 (with transport), not the voided 99,999");
      assert.equal(defaultUnitPriceIn(opt(twin.id), "CDF", RATE), 777, "3: exact product id, never the name");
      assert.deepEqual(savedProductPrice(opt(usd.id)), { amount: 5, currency: "USD" }, "15: a USD purchase stays USD");
      assert.deepEqual(savedProductPrice(opt(never.id)), { amount: 640, currency: "CDF" }, "12: never purchased -> the existing catalog-cost fallback");

      // 11: selecting another product loads ITS price (the Central Stock price — a direct purchase is a
      // Central inflow, so a single-purchase product's Central price IS that purchase); 7–10: edits
      // survive quantity / rate changes.
      let lines: Line[] = [{ ...BLANK }];
      lines = select(lines, 0, single.id, options, "CDF", RATE);
      assert.equal(lines[0].unitPrice, "14652");
      lines = select(lines, 0, twin.id, options, "CDF", RATE);
      assert.equal(lines[0].unitPrice, "777");
      assert.equal(opt(never.id).centralUnitCost, undefined, "never costed into Central -> no Central price -> no default (the catalog cost is NOT used)");
      assert.equal(defaultCentralPriceIn(opt(never.id), "CDF", RATE), null);
      lines = update(lines, 0, { unitPrice: "16500" });
      lines = update(lines, 0, { quantity: "10" });
      assert.equal(lines[0].unitPrice, "16500", "9: changing Quantity never resets the edited Unit Price");
      assert.equal(total(lines[0]), 165_000, "8: total follows the edited Unit Price");
      lines = select(lines, 0, twin.id, options, "CDF", 3000);
      assert.equal(lines[0].unitPrice, "16500", "10: a different rate / re-confirming the same product never resets it");
    } finally {
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.product.deleteMany({ where: { id: { in: ids } } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });

  test("15 (same-date): two purchases on the same business date resolve deterministically to the one entered last", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const tag = uniq();
    const supplier = await prisma.supplier.create({ data: { name: `[test] sale-price-sameday ${tag}` } });
    const product = await prisma.product.create({ data: { name: `[test] SAMEDAY ${tag}`, unit: "Unit", baseCost: 0, currency: "CDF" } });
    try {
      for (const c of [1_500, 1_900, 2_100]) {
        await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, currency: "CDF", totalAmount: c, date: new Date("2026-09-21T00:00:00.000Z"), lines: { create: [{ productId: product.id, productName: "x", quantity: 1, unitCost: c, lineTotal: c }] } } });
        await new Promise((r) => setTimeout(r, 10));
      }
      for (let i = 0; i < 3; i++) assert.equal(defaultUnitPriceIn((await getDispatchProductOptions()).find((p) => p.id === product.id), "CDF", null), 2_100);
    } finally {
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });

  test("17: the server stores exactly the Unit Price it is sent (an edited price is what gets saved)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const customer = await prisma.customer.create({ data: { name: `[test] sale-price-customer ${uniq()}` } });
    try {
      const sale = await prisma.customerSale.create({ data: { customerId: customer.id, date: new Date("2026-09-21T00:00:00.000Z"), currency: "CDF", amountCdf: 165_000, lines: { create: [{ productName: "AFRICA", quantity: 10, unitPrice: 16_500, lineTotal: calculateLineTotal(10, 16_500) }] } }, include: { lines: true } });
      assert.equal(sale.lines[0].unitPrice, 16_500);
      const actions = read("app/actions.ts");
      for (const fn of ["createCustomerSale", "updateCustomerSale"]) {
        const body = actions.slice(actions.indexOf(`export async function ${fn}(`));
        const src = body.slice(0, body.indexOf("\n}\n"));
        assert.match(src, /unitPrice: l\.unitPrice, lineTotal: calculateLineTotal\(l\.quantity, l\.unitPrice\)/, `${fn} persists the submitted unitPrice`);
        assert.doesNotMatch(src, /getLatestPurchasePriceByProduct|getDispatchProductOptions|lastPurchasePrice/, `${fn} never replaces it with a server-side lookup`);
      }
    } finally {
      await prisma.customerSale.deleteMany({ where: { customerId: customer.id } });
      await prisma.customer.delete({ where: { id: customer.id } });
    }
  });
});

describe("currency handling of the default", () => {
  test("14/16: CDF price in a CDF sale is used as-is, with its USD equivalent at the form's rate", () => {
    const p = { lastPurchasePrice: 1_900, lastPurchaseCurrency: "CDF" };
    assert.equal(defaultUnitPriceIn(p, "CDF", RATE), 1_900);
    assert.equal(formatUnitValueEquivalent(1_900, "CDF", RATE), "≈ $0.67");
  });

  test("15/16: a USD price in a USD sale is used as-is, with its FC equivalent", () => {
    const p = { lastPurchasePrice: 5, lastPurchaseCurrency: "USD" };
    assert.equal(defaultUnitPriceIn(p, "USD", RATE), 5);
    assert.equal(formatUnitValueEquivalent(5, "USD", RATE), "≈ 14,250 FC");
  });

  test("§8/§20: a price in the OTHER currency is converted by the canonical helper — never copied as a bare number, never guessed", () => {
    const usdPurchase = { lastPurchasePrice: 10, lastPurchaseCurrency: "USD" };
    assert.equal(defaultUnitPriceIn(usdPurchase, "CDF", RATE), Math.round(convertOneWay(10, "USD", RATE)!));
    assert.notEqual(defaultUnitPriceIn(usdPurchase, "CDF", RATE), 10, "$10 must never become 10 FC");
    assert.equal(defaultUnitPriceIn({ lastPurchasePrice: 1_900, lastPurchaseCurrency: "CDF" }, "USD", RATE), 0.67);
    assert.equal(defaultUnitPriceIn(usdPurchase, "CDF", null), null, "no rate -> left blank for the user");
  });

  test("12: no purchase and no catalog cost -> null (field stays empty), never a fabricated price; nothing crashes", () => {
    for (const p of [null, undefined, {}, { baseCost: 0, currency: "CDF" }, { lastPurchasePrice: 0, lastPurchaseCurrency: "CDF" }]) assert.equal(defaultUnitPriceIn(p, "CDF", RATE), null);
    const src = read("lib/productDefaultPrice.ts");
    assert.doesNotMatch(src, /\b(2850|2800|2500|3000)\b/);
    assert.match(src, /convertOneWay\(saved\.amount, saved\.currency,/);
  });
});

describe("wiring", () => {
  const table = read("components/customers/SaleProductLines.tsx");
  const form = read("components/customers/RecordSaleForm.tsx");
  const page = read("app/(app)/customers/sales/page.tsx");

  test("the Sales page reuses the canonical product builder — no second last-purchase lookup, no product filter", () => {
    assert.match(page, /getDispatchProductOptions\(\),/);
    assert.doesNotMatch(page, /prisma\.product\.findMany/);
    const builder = read("lib/distribution.ts");
    const fn = builder.slice(builder.indexOf("export async function getDispatchProductOptions("));
    assert.match(fn.slice(0, fn.indexOf("\n}\n")), /prisma\.product\.findMany\(\{ orderBy: \{ name: "asc" \}, select:/);
    assert.match(fn.slice(0, fn.indexOf("\n}\n")), /getLatestPurchasePriceByProduct\(\)/);
    assert.equal((read("lib/distribution.ts") + read("lib/customers.ts") + read("app/actions.ts")).split("supplierPurchaseLine.findMany({\n    where: { productId: { not: null }, unitCost: { gt: 0 }").length - 1, 1, "exactly one latest-purchase query exists");
  });

  test("7: selection writes the default once, by product id; the input stays a plain editable field bound to the line", () => {
    assert.match(table, /const matched = v\.productId \? products\.find\(\(p\) => p\.id === v\.productId\) : null;/);
    assert.match(table, /const productChanged = v\.productId !== l\.productId;/);
    assert.match(table, /const price = productChanged \? defaultCentralPriceIn\(matched, switchTo \?\? currency, exchangeRate\) : null;/);
    assert.match(table, /const saved = centralProductPrice\(matched\);/);
    assert.doesNotMatch(table, /defaultUnitPriceIn|savedProductPrice|lastPurchasePrice/, "the sale never reads the last purchase price any more");
    assert.match(table, /\.\.\.\(productChanged \? \{ unitPrice: price != null \? String\(price\) : "" \} : \{\}\),/);
    assert.match(table, /<input className="field num" placeholder="0" value=\{l\.unitPrice\} onChange=\{\(e\) => updateLine\(i, \{ unitPrice: e\.target\.value \}\)\} \/>/);
    assert.match(table, /<UnitValueEquivalent amount=\{price\} currency=\{currency\} rate=\{exchangeRate\} \/>/);
    const writes = table.split("\n").filter((line) => /unitPrice:/.test(line) && !/^export type|^\s*\/\//.test(line));
    assert.equal(writes.length, 3, `unitPrice is written in exactly three places (the empty line, selection, the input): ${writes.join(" | ")}`);
    assert.doesNotMatch(table + form, /useEffect\([^)]*unitPrice/);
  });

  test("the sale's currency is only ever suggested for the FIRST product of a NEW sale — never while editing", () => {
    assert.match(table, /const switchTo = productChanged && saved && saved\.currency !== currency && othersBlank && onCurrencySuggested \? saved\.currency : null;/);
    assert.match(form, /onCurrencySuggested=\{editing \? undefined : \(next, nextLines\) => \{/);
  });

  test("18: sale totals and the customer balance are computed exactly as before", () => {
    assert.match(table, /total \+= calculateLineTotal\(parseLineNum\(l\.quantity\), parseLineNum\(l\.unitPrice\)\);/);
    const b = foldCustomerBalance([{ amountCdf: 1_465_200, amountUsd: 0, date: new Date("2026-09-21") }], [], { amountCdf: -1_000_000, amountUsd: 0 });
    assert.equal(b.balanceCdf, 2_465_200, "a sale still increases what the customer owes");
    assert.equal(calculateLineTotal(100, 14_652), 1_465_200);
  });
});
