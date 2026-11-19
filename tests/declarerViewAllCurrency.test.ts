// 2026-11-17 — Declarer Stock "View All" follows the display currency selected on the Declarer Stock card.
// BUG (JEFF): with USD selected the table and Stock Value showed USD, but Purchase Unit Price and Landed Unit Cost still showed FC (each batch's own recorded currency).
// RULES: a batch bought in the selected currency is shown exactly as recorded; a batch bought in the OTHER currency is converted at ITS OWN saved exchange rate — never today's company rate; with no usable
// saved rate the cell says "—". Recorded purchase amounts, saved rates, FIFO costs and quantities are never changed.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prisma } from "../lib/db";
import { getDeclarerStockByDeclarer, getDeclarerProductStockDetail } from "../lib/declarers";
import { buildDeclarerStockExport, declarerRowValueIn, declarerPurchasePriceIn, declarerReferencePriceIn, declarerLandedCostIn, declarerLayersValueIn, declarerExtraIn } from "../lib/inventoryExport";
import { unitMoney, money } from "../lib/format";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/navigation") return { redirect() {}, notFound() {}, useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/inventory", useSearchParams: () => new URLSearchParams() };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/headers") return { cookies: async () => ({ get: () => undefined, set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const GroupModal = require("../components/inventory/DeclarerStockGroupModal").default;
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

const tag = `[test] vac ${Date.now()}`; const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
let ready = false, skip = "database not reachable"; let supplierId = ""; const decl: string[] = [], prod: string[] = [], dispatches: string[] = [];
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} supplier` } })).id; ready = true;
});
after(async () => {
  M._load = origLoad;
  if (ready) {
    await prisma.declarerDispatch.deleteMany({ where: { OR: [{ id: { in: dispatches } }, { declarerId: { in: decl } }] } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: prod } } }); await prisma.supplierPurchase.deleteMany({ where: { notes: tag } });
    await prisma.product.deleteMany({ where: { id: { in: prod } } }); await prisma.declarer.deleteMany({ where: { id: { in: decl } } }); await prisma.supplier.deleteMany({ where: { id: supplierId } });
  }
  await prisma.$disconnect();
});

const declarer = async (n: string) => { const d = await prisma.declarer.create({ data: { name: `${tag} ${n}` } }); decl.push(d.id); return d.id; };
const product = async (n: string) => { const p = await prisma.product.create({ data: { name: `${tag} ${n}`, baseCost: 777, currency: "CDF", unit: "pcs", status: "Active" } }); prod.push(p.id); return p; };
const buy = (declarerId: string, p: { id: string; name: string }, date: string, qty: number, unitCost: number, currency: "CDF" | "USD", rate: number | null, fee = 0) =>
  prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: D(date), currency, exchangeRate: rate, totalAmount: qty * unitCost, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: qty, unitCost, declarationFee: fee, transportCost: 0, lineTotal: qty * unitCost }] } } as never });
const dispatch = async (declarerId: string, productId: string, date: string, qty: number, unitCost: number, currency: string) => { const d = await prisma.declarerDispatch.create({ data: { declarerId, date: D(date), status: "approved", locked: true, notes: tag, lines: { create: [{ productId, quantity: qty, unitCost, currency, transportCost: 0 }] } } as never }); dispatches.push(d.id); };
const modal = (g: Awaited<ReturnType<typeof getDeclarerStockByDeclarer>>[number], currency: "CDF" | "USD") => renderToStaticMarkup(createElement(GroupModal as never, { group: g, currency, productCatalog: [], categories: [], canEdit: false, canSetPrice: false, onClose() {}, tz: "Africa/Lubumbashi" }));
const cell = (html: string, col: string, name: string) => { const r = html.split("<tr").find((x) => x.includes(`${tag} ${name}`)) ?? ""; return (new RegExp(`data-col="${col}"[^>]*>([\\s\\S]*?)</td>`).exec(r)?.[1] ?? "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim(); };
// the Purchase Unit Price is hidden in the View table (2026-11-19); its value is read from the same shared helper the download uses
const pcell = (g: { rows: { productName: string }[] }, cur: "USD" | "CDF", name: string) => declarerPurchasePriceIn(g.rows.find((r) => r.productName.includes(name)) as never, cur).text;
// 2026-11-18: the simplified screen no longer shows Stock Value — the value check reads the SAME per-row value from the Download (buildDeclarerStockExport), the authoritative cells.
const sheetValue = (g: Parameters<typeof buildDeclarerStockExport>[0]["group"], cur: "USD" | "CDF", name: string) => String(buildDeclarerStockExport({ group: g, currency: cur, generatedAt: "now" }).rows.find((x) => String(x[0]).endsWith(name))![9]).split(" ≈")[0];

describe("View All follows the selected display currency", () => {
  test("1–3 every monetary column is in the selected currency; native batches exact, other-currency batches at THEIR saved rate; mixed batches ranged; values hand-computed; no company rate", async (t) => {
    if (!ready) return t.skip(skip);
    const j = await declarer("JEFF");
    const a = await product("a-cdf"), b = await product("b-usd"), c = await product("c-mixed");
    await buy(j, a, "2026-10-01", 100, 1_000, "CDF", 2300, 100);                     // price 1,000 FC, landed 1,100 FC
    await buy(j, b, "2026-10-02", 40, 5, "USD", 2400, 1);                             // price $5, landed $6
    await buy(j, c, "2026-10-03", 10, 5, "USD", 2400);                                // $5 (layer rate 2,400)
    await buy(j, c, "2026-10-04", 20, 11_000, "CDF", 2300, 500);                      // 11,000 FC, landed 11,500 FC = $5 at 2,300
    const g = (await getDeclarerStockByDeclarer()).find((x) => x.declarerId === j)!;
    const usd = modal(g, "USD"), cdf = modal(g, "CDF");
    // A — CDF-bought product
    assert.equal(pcell(g, "USD", "a-cdf"), unitMoney(1_000 / 2300, "USD")); assert.equal(cell(usd, "landed-unit-cost", "a-cdf"), unitMoney(1_100 / 2300, "USD"));
    assert.equal(pcell(g, "CDF", "a-cdf"), "1,000 FC"); assert.equal(cell(cdf, "landed-unit-cost", "a-cdf"), "1,100 FC");
    assert.equal(sheetValue(g, "USD", "a-cdf"), money(110_000 / 2300, "USD")); assert.equal(sheetValue(g, "CDF", "a-cdf"), "110,000 FC");
    // B — USD-bought product
    assert.equal(pcell(g, "USD", "b-usd"), "$5"); assert.equal(cell(usd, "landed-unit-cost", "b-usd"), "$6");
    assert.equal(pcell(g, "CDF", "b-usd"), "12,000 FC"); assert.equal(cell(cdf, "landed-unit-cost", "b-usd"), "14,400 FC");
    assert.equal(sheetValue(g, "USD", "b-usd"), "$240"); assert.equal(sheetValue(g, "CDF", "b-usd"), "576,000 FC");
    // C — mixed-currency batches: each converted at ITS OWN saved rate (2,400 for the USD batch, 2,300 for the CDF batch)
    assert.equal(pcell(g, "USD", "c-mixed"), `${unitMoney(11_000 / 2300, "USD")} – ${unitMoney(5, "USD")}`);
    assert.equal(cell(usd, "landed-unit-cost", "c-mixed"), "$5", "$5 and 11,500 FC ÷ 2,300 = $5 — equal, so one plain value");
    assert.match(usd, /unit-price-conversion-note[^>]*>Prices are shown in USD\. A batch bought in the other currency is converted at the exchange rate saved on its own purchase/, "2026-11-18: the conversion explanation is a small ⓘ tooltip above the table, not a visible paragraph"); assert.match(usd, /class="fp-info"/);
    assert.equal(pcell(g, "CDF", "c-mixed"), `${unitMoney(11_000, "CDF")} – ${unitMoney(12_000, "CDF")}`);
    assert.match(cell(cdf, "landed-unit-cost", "c-mixed"), new RegExp(`^≈ ${unitMoney((10 * 12_000 + 20 * 11_500) / 30, "CDF").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.equal(sheetValue(g, "USD", "c-mixed"), money(10 * 5 + 20 * 11_500 / 2300, "USD")); assert.equal(sheetValue(g, "CDF", "c-mixed"), money(10 * 12_000 + 20 * 11_500, "CDF"));
    // no mixing: USD view has no FC in any unit cell, CDF view has no "$"
    for (const n of ["a-cdf", "b-usd", "c-mixed"]) { assert.doesNotMatch(cell(usd, "landed-unit-cost", n), /FC/); assert.doesNotMatch(cell(cdf, "landed-unit-cost", n), /\$/); assert.doesNotMatch(pcell(g, "USD", n), /FC/); assert.doesNotMatch(pcell(g, "CDF", n), /\$/); }
    assert.doesNotMatch(usd, /Purchase Unit Price/); assert.match(usd, /Landed Unit Cost \(USD\)/); assert.match(cdf, /Landed Unit Cost \(CDF\)/);
    // reconciles with the authoritative FIFO valuation: remaining units × landed (converted per layer) == the row's valuation
    for (const cur of ["USD", "CDF"] as const) for (const r of g.rows) near(declarerLayersValueIn(r, cur)!, declarerRowValueIn(r, cur).value!, 1e-6 * Math.max(1, declarerRowValueIn(r, cur).value!));
    // 2026-11-18: the simplified dialog footer totals quantities (Stock In / Out / Balance); the currency valuation total stays on the card above and in the Download
    assert.match(usd, /Total — /);
  });

  test("4/7 the recorded purchase lines, currencies and saved rates are exactly what was entered after the screens were built (nothing rewritten); partial dispatch keeps the remaining batch's converted price", async (t) => {
    if (!ready) return t.skip(skip);
    const p = await declarer("PRINCE"); const d = await product("d-partial");
    await buy(p, d, "2026-10-05", 100, 1_000, "CDF", 2300, 100); await dispatch(p, d.id, "2026-10-06", 40, 1_100, "CDF");
    const g = (await getDeclarerStockByDeclarer()).find((x) => x.declarerId === p)!;
    assert.equal(pcell(g, "USD", "d-partial"), unitMoney(1_000 / 2300, "USD")); assert.equal(sheetValue(g, "USD", "d-partial"), money(60 * 1_100 / 2300, "USD"), "60 units left");
    const line = await prisma.supplierPurchaseLine.findFirstOrThrow({ where: { productId: d.id }, include: { purchase: true } });
    assert.deepEqual([line.unitCost, line.declarationFee, line.purchase.currency, line.purchase.exchangeRate, line.quantity], [1_000, 100, "CDF", 2300, 100]);
  });

  test("3 a batch with NO saved exchange rate cannot be converted: the unit cells say '—' (not an invented rate) in the other currency, and stay exact in its own", async (t) => {
    if (!ready) return t.skip(skip);
    const q = await declarer("JEDO"); const e = await product("e-norate");
    await buy(q, e, "2026-10-07", 20, 800, "CDF", null);
    const g = (await getDeclarerStockByDeclarer()).find((x) => x.declarerId === q)!; const r = g.rows[0];
    // 2026-11-17 owner rule: a saved rate wins; with none the ACTIVE Finance rate (carried on the layer as fallbackRate) is used and the cell is flagged "*"; with NO Finance rate either the cell stays "—".
    const bare = { ...r, layers: r.layers.map((l) => ({ ...l, fallbackRate: null })) }; // no Finance rate available
    assert.deepEqual(declarerPurchasePriceIn(bare, "USD"), { text: "—", unavailable: true }); assert.equal(declarerLandedCostIn(bare, "USD").text, "—"); assert.match(declarerLandedCostIn(bare, "USD").note ?? "", /no saved exchange rate/);
    assert.equal(declarerPurchasePriceIn(r, "CDF").text, "800 FC"); assert.equal(declarerLandedCostIn(r, "CDF").text, "800 FC"); assert.equal(declarerExtraIn(bare, "declarationFee", "USD"), "—");
    const fbRate = r.layers[0].fallbackRate;
    if (fbRate) { assert.equal(declarerPurchasePriceIn(r, "USD").text, `${unitMoney(800 / fbRate, "USD")}*`); assert.match(declarerLandedCostIn(r, "USD").note ?? "", /active Finance exchange rate \(fallback\)/); }
    const sheet = buildDeclarerStockExport({ group: { ...g, rows: [bare] }, currency: "USD", generatedAt: "now" }); assert.equal(sheet.rows[0][6], "—"); assert.match(sheet.subtitle, /no saved exchange rate/);
  });

  test("9 the DOWNLOAD (all products and one product) shows exactly the cells of the screen, in the selected currency, with the currency named in the headers", async (t) => {
    if (!ready) return t.skip(skip);
    const g = (await getDeclarerStockByDeclarer()).find((x) => x.declarerName === `${tag} JEFF`)!;
    for (const cur of ["USD", "CDF"] as const) {
      const html = modal(g, cur); const sheet = buildDeclarerStockExport({ group: g, currency: cur, generatedAt: "now" });
      assert.deepEqual(sheet.columns.slice(6, 10), [`Purchase Unit Price (${cur})`, `Landed Unit Cost (${cur})`, `Current Reference Price (${cur})`, `Stock Value (${cur})`]);
      for (const r of g.rows) {
        const name = r.productName.replace(`${tag} `, ""); const exp = sheet.rows.find((x) => x[0] === r.productName)!;
        assert.equal(exp[6], pcell(g, cur, name)); assert.equal(exp[8], declarerReferencePriceIn(r as never, cur).text); assert.ok(!html.includes('data-col="purchase-unit-price"') && !html.includes('data-col="reference-price"'), "2026-11-19: hidden on screen, still in the download"); assert.equal(String(exp[7]).split(" — ")[0], cell(html, "landed-unit-cost", name).replace(/ \d+ cost layers.*$/, ""));
        const one = buildDeclarerStockExport({ group: g, currency: cur, generatedAt: "now", productId: r.productId }); assert.equal(one.rows[0][6], exp[6]); assert.equal(one.rows[0][7], exp[7]); assert.equal(one.rows[0][8], exp[8]); assert.equal(one.rows[0][9], exp[9]);
      }
    }
  });

  test("detail view: the summary lines follow the same currency and equal the View All row", async (t) => {
    if (!ready) return t.skip(skip);
    const g = (await getDeclarerStockByDeclarer()).find((x) => x.declarerName === `${tag} JEFF`)!; const r = g.rows.find((x) => x.productName.endsWith("c-mixed"))!;
    const detail = await getDeclarerProductStockDetail(g.declarerId, r.productId); assert.ok(detail);
    for (const cur of ["USD", "CDF"] as const) { assert.equal(declarerPurchasePriceIn(detail!, cur).text, declarerPurchasePriceIn(r, cur).text); assert.equal(declarerLandedCostIn(detail!, cur).text, declarerLandedCostIn(r, cur).text); near(declarerLayersValueIn(detail!, cur)!, declarerLayersValueIn(r, cur)!, 1e-6); }
  });

  test("5/6/8 the parent's selection is the single source of truth: the modal takes `currency` from the Declarer Stock card (no state of its own), re-opening keeps it; unit columns use the selected-currency helpers; no company-rate conversion", () => {
    const table = read("components/inventory/DeclarerStockTable.tsx"), modalSrc = read("components/inventory/DeclarerStockGroupModal.tsx"), detail = read("components/inventory/DeclarerStockDetailModal.tsx");
    assert.match(table, /const \[currency, setCurrency\] = useState<CurrencyCode>\(defaultCurrency\);/); assert.match(table, /<DeclarerStockGroupModal[^>]*currency=\{currency\}/);
    assert.doesNotMatch(modalSrc, /useState<CurrencyCode>|setCurrency/, "the modal never owns the currency");
    assert.match(modalSrc, /declarerPurchasePriceIn\(r, currency\)/); assert.match(modalSrc, /declarerLandedCostIn\(r, currency\)/); assert.match(modalSrc, /currency=\{currency\}/);
    assert.match(detail, /declarerLandedCostIn\(detail, dcur\)/); assert.match(detail, /declarerLayersValueIn\(detail, dcur\)/);
    const lib = read("lib/inventoryExport.ts"); const fn = lib.slice(lib.indexOf("const layerValueIn"), lib.indexOf("export function declarerLandedCostIn"));
    assert.match(fn, /convertForReporting\(amount, from === "USD" \? "USD" : "CDF", to, rate, fallback \?\? null\)/, "2026-11-19: the ONE shared reporting conversion — the batch's own saved rate first, the Finance rate carried on the layer as the marked fallback"); assert.doesNotMatch(fn, /getCurrentExchangeRate|companyRate|valueAtCompanyRate/, "never a rate read here: only the batch's own saved rate / the fallback it carries");
  });
});
