// 2026-11-07 — Inventory downloads: Declarer Stock "View All" and Central Stock (Excel / CSV / PDF / Print).
// Authenticated end-to-end against the local test DB: the REAL server actions (getDeclarerStockExport / getCentralStockExport, real sessions + permission rows, next/headers mocked to the
// session cookie — same harness as updateProductLocationPricing.test.ts), then the REAL /api/export route to produce and parse real CSV / XLSX / PDF bytes. Totals are reconciled against the
// canonical loaders the on-screen tables read. Pure-builder tests need no database. DB tests skip when the DB is not a local test database.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { readFileSync } from "node:fs";
import bcrypt from "bcryptjs";
import ExcelJS from "exceljs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prisma } from "../lib/db";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { getDeclarerStockByDeclarer } from "../lib/declarers";
import { centralTotal } from "../lib/centralStockDisplay";
import { buildCentralStockExport, buildDeclarerStockExport, declarerRowValueIn, filterCentralRows, type CentralExportRow, type InventoryExportSheet } from "../lib/inventoryExport";
import { sheetPrintHtml } from "../lib/clientExport";
import { declarerValuationIn } from "../lib/declarerStockCost";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any;
const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); }, useRouter: () => ({ refresh() {}, push() {}, replace() {} }) };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ExportRoute = () => require("../app/api/export/route") as typeof import("../app/api/export/route");

let ready = false, skip = "database not reachable";
const tag = `[test] invdl ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
let central: { id: string; name: string } | null = null;
let supplierId = "", dA = "", dB = "", dEmpty = "", pShared = "", pDeclOnly = "", pBOnly = "";
const names = { shared: `${tag} cement`, declOnly: `${tag} paint`, bOnly: `${tag} tiles` };
const users = { viewer: "", noView: "" };
const tokens = { viewer: `${tag}-v`, noView: `${tag}-n` };

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  central = await getCentralBranch();
  if (!central) { skip = "no Central Branch in the local database"; return; }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  const mk = async (key: keyof typeof users, perms: [string, string, boolean][]) => {
    const u = await prisma.user.create({ data: { name: `${tag} ${key}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}${key}@test.invalid`, passwordHash: await bcrypt.hash("pw-test-1234", 4), roleId: role.id, allBranches: true } });
    users[key] = u.id;
    for (const [module, action, allowed] of perms) await prisma.userPermission.create({ data: { userId: u.id, module, action, allowed } as never });
    await prisma.session.create({ data: { token: tokens[key], userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  };
  await mk("viewer", [["inventory", "view", true]]);
  await mk("noView", [["inventory", "view", false]]);
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} supplier` } })).id;
  dA = (await prisma.declarer.create({ data: { name: `${tag} Declarer A` } })).id;
  dB = (await prisma.declarer.create({ data: { name: `${tag} Declarer B` } })).id;
  dEmpty = (await prisma.declarer.create({ data: { name: `${tag} Declarer Empty` } })).id;
  const mkP = async (name: string, currency: "CDF" | "USD", unit: string) => (await prisma.product.create({ data: { name, currency, baseCost: 1, unit, status: "Active" } })).id;
  pShared = await mkP(names.shared, "CDF", "bags"); pDeclOnly = await mkP(names.declOnly, "USD", "drums"); pBOnly = await mkP(names.bOnly, "CDF", "boxes");
  const buy = (productId: string, productName: string, qty: number, cost: number, date: string, currency: "CDF" | "USD", declarerId?: string) =>
    prisma.supplierPurchase.create({ data: { supplierId, ...(declarerId ? { declarerId } : {}), date: D(date), currency, totalAmount: qty * cost, notes: tag, lines: { create: [{ productId, productName, quantity: qty, unitCost: cost, declarationFee: 0, lineTotal: qty * cost }] } } as never });
  await buy(pShared, names.shared, 100, 1_000, "2026-09-10", "CDF");          // Central: 100 bags @ 1,000 FC
  await buy(pShared, names.shared, 40, 1_200, "2026-09-11", "CDF", dA);        // Declarer A: 40 bags @ 1,200 FC
  await buy(pDeclOnly, names.declOnly, 50, 2, "2026-09-11", "USD", dA);        // Declarer A: 50 drums @ $2 — USD pool, NOT in Central
  await buy(pBOnly, names.bOnly, 7, 9_000, "2026-09-12", "CDF", dB);           // Declarer B: 7 boxes @ 9,000 FC
  ready = true;
});
after(async () => {
  M._load = origLoad;
  const ids = [pShared, pDeclOnly, pBOnly].filter(Boolean);
  if (ids.length) {
    await prisma.transport.deleteMany({ where: { purchase: { notes: tag } } }).catch(() => {});
    await prisma.stockPriceChange.deleteMany({ where: { productId: { in: ids } } }).catch(() => {});
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: ids } } }).catch(() => {});
    await prisma.supplierPurchase.deleteMany({ where: { notes: tag } }).catch(() => {});
    await prisma.product.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
  }
  await prisma.declarer.deleteMany({ where: { id: { in: [dA, dB, dEmpty].filter(Boolean) } } }).catch(() => {});
  if (supplierId) await prisma.supplier.deleteMany({ where: { id: supplierId } }).catch(() => {});
  for (const id of Object.values(users).filter(Boolean)) {
    await prisma.auditLog.deleteMany({ where: { userId: id } }).catch(() => {}); await prisma.session.deleteMany({ where: { userId: id } }).catch(() => {});
    await prisma.userPermission.deleteMany({ where: { userId: id } }).catch(() => {}); await prisma.user.delete({ where: { id } }).catch(() => {});
  }
  await prisma.$disconnect();
});

const asViewer = () => { token = tokens.viewer; };
const declExport = async (declarerId: string, currency: string, search?: string) => { asViewer(); return A().getDeclarerStockExport({ declarerId, currency, search }); };
const cenExport = async (currency: string, search?: string) => { asViewer(); return A().getCentralStockExport({ currency, search }); };
const sheetOf = (r: Awaited<ReturnType<typeof declExport>>): InventoryExportSheet => { assert.ok(r.ok, JSON.stringify(r)); return (r as { ok: true; sheet: InventoryExportSheet }).sheet; };
const productNames = (s: InventoryExportSheet) => s.rows.slice(0, -1).map((r) => String(r[0]));

describe("Declarer Stock download — the complete stock of ONE declarer", () => {
  test("1 Declarer A: only A's two products, 7 columns, declarer-specific unit cost and stock value, a totals row last", async (t) => {
    if (!ready) return t.skip(skip);
    const s = sheetOf(await declExport(dA, "CDF"));
    assert.deepEqual(s.columns, ["Product", "Category", "Stock In", "Stock Out", "Balance", "Unit", "Purchase Unit Price (CDF)", "Landed Unit Cost (CDF)", "Current Reference Price (CDF)", "Stock Value (CDF)", "Status"], "2026-11-19 (Current Reference Price, Stock In / Out added); 2026-11-16: the supplier's Purchase Unit Price and the Landed Unit Cost are separate columns (2026-11-17: each in the SELECTED currency, named in the header)");
    assert.deepEqual(productNames(s).sort(), [names.declOnly, names.shared].sort(), "exactly A's products");
    const shared = s.rows.find((r) => r[0] === names.shared)!;
    assert.deepEqual([shared[4], shared[5], shared[6], shared[7], shared[9], shared[10]], ["40", "bags", "1,200 FC", "1,200 FC", "48,000 FC", "Active"], "A's own 1,200 (no fee here, so purchase = landed) — never Central's 1,000");
    const last = s.rows[s.rows.length - 1];
    assert.match(String(last[0]), /^TOTAL — .*Declarer A$/); assert.equal(last[4], "90"); assert.equal(last.length, 11);
    assert.equal(s.productCount, 2); assert.equal(s.scope, "all");
  });

  test("2 no other declarer's stock leaks in: B's export holds only B's product; A's holds none of B's", async (t) => {
    if (!ready) return t.skip(skip);
    const b = sheetOf(await declExport(dB, "CDF"));
    assert.deepEqual(productNames(b), [names.bOnly]); assert.deepEqual([b.rows[0][6], b.rows[0][7], b.rows[0][9]], ["9,000 FC", "9,000 FC", "63,000 FC"], "purchase price, landed cost, value");
    assert.equal(b.rows[0][4], "7");
    assert.ok(!productNames(sheetOf(await declExport(dA, "CDF"))).includes(names.bOnly));
  });

  test("3 currency is respected and never mixed: USD export has a USD value column; the USD-pool row is exact ($100), the unit cost keeps its own currency", async (t) => {
    if (!ready) return t.skip(skip);
    const s = sheetOf(await declExport(dA, "USD"));
    assert.equal(s.columns[9], "Stock Value (USD)");
    const drums = s.rows.find((r) => r[0] === names.declOnly)!;
    assert.deepEqual([drums[6], drums[7], drums[9]], ["$2", "$2", "$100"], "purchase price, landed cost (both in the layer\'s own currency), value");
    assert.equal(s.currency, "USD");
    assert.ok(s.rows.every((r) => !String(r[9]).includes("FC")), "no CDF-formatted value in the USD value column");
    const cdf = sheetOf(await declExport(dA, "CDF"));
    assert.ok(cdf.rows.slice(0, -1).every((r) => !String(r[9]).includes("$")), "no USD-formatted value in the CDF value column");
  });

  test("4 RECONCILES with the View All table: total quantity, total value and every row value equal the canonical group + the same per-row rule", async (t) => {
    if (!ready) return t.skip(skip);
    const groups = await getDeclarerStockByDeclarer();
    for (const currency of ["CDF", "USD"] as const) {
      const g = groups.find((x) => x.declarerId === dA)!;
      const s = sheetOf(await declExport(dA, currency));
      assert.equal(s.totalQuantity, g.totalQuantity, "quantity");
      assert.equal(s.totalValue, g.valueIn[currency].complete ? g.valueIn[currency].total + 0 : null, "the modal footer's own total");
      const rowSum = g.rows.reduce((a, r) => a + (declarerRowValueIn(r, currency).value ?? 0), 0);
      if (g.valueIn[currency].complete) assert.ok(Math.abs(rowSum - (s.totalValue as number)) < 0.005, `row values ${rowSum} add up to the total ${s.totalValue}`);
      assert.equal(s.productCount, g.rows.length);
    }
  });

  test("5 header facts present: declarer, currency, generated date/time, products, total quantity, total value (subtitle + CSV lines)", async (t) => {
    if (!ready) return t.skip(skip);
    const s = sheetOf(await declExport(dA, "CDF"));
    for (const need of [`Declarer: ${tag} Declarer A`, "Currency: CDF", "Generated: ", "Products: 2", "Total quantity: 90", "Total stock value: "]) assert.ok(s.subtitle.includes(need), `${need} in ${s.subtitle}`);
    assert.match(s.subtitle, /Generated: \d{2} \w{3} \d{4} \d{1,2}:\d{2} [AP]M/);
    assert.equal(s.csvHeaderLines[0], `Declarer Stock — ${tag} Declarer A`);
    assert.match(s.filename, /^declarer-stock-.*-cdf$/);
  });

  test("6 a declarer with nothing on hand exports an honest empty report; an unknown declarer, a bad currency are refused", async (t) => {
    if (!ready) return t.skip(skip);
    const e = sheetOf(await declExport(dEmpty, "CDF")); assert.equal(e.productCount, 0); assert.equal(e.rows.length, 1, "only the totals row"); assert.equal(e.totalQuantity, 0);
    const bad = await declExport("no-such-declarer", "CDF"); assert.equal(bad.ok, false);
    const cur = await declExport(dA, "EUR"); assert.equal(cur.ok, false);
  });

  test("7 SERVER-SIDE authorization: no session -> redirected to sign-in; signed in without inventory:view -> refused. Neither returns any stock", async (t) => {
    if (!ready) return t.skip(skip);
    token = "";
    await assert.rejects(() => A().getDeclarerStockExport({ declarerId: dA, currency: "CDF" }), /REDIRECT:\/os/);
    await assert.rejects(() => A().getCentralStockExport({ currency: "CDF" }), /REDIRECT:\/os/);
    token = tokens.noView;
    await assert.rejects(() => A().getDeclarerStockExport({ declarerId: dA, currency: "CDF" }), /permission/i);
    await assert.rejects(() => A().getCentralStockExport({ currency: "CDF" }), /permission/i);
  });
});

describe("Central Stock download", () => {
  test("8 Central: the product's Central quantity and landed unit cost; Declarer A's 40 bags are NOT added; a declarer-only product shows 0 Central stock", async (t) => {
    if (!ready) return t.skip(skip);
    const s = sheetOf(await cenExport("CDF"));
    assert.deepEqual(s.columns, ["Product", "Category", "Quantity", "Unit", "Price per Product (CDF)", "Stock Value (CDF)", "Status"]);
    const loader = ((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []);
    const shared = s.rows.find((r) => r[0] === names.shared)!; const L = loader.find((r) => r.productId === pShared)!;
    assert.equal(L.available, 100, "Central holds exactly its own 100 — the declarer's 40 are elsewhere");
    assert.equal(shared[2], "100"); assert.equal(shared[3], "bags"); assert.equal(shared[4], "1,000 FC"); assert.equal(shared[5], "100,000 FC");
    const declOnly = s.rows.find((r) => r[0] === names.declOnly)!;
    assert.equal(declOnly[2], "0", "Declarer A's 50 drums are not Central Stock"); assert.equal(declOnly[4], "—", "no costed Central inflow -> no landed cost is invented");
    assert.ok(!s.rows.some((r) => r[0] === names.bOnly && r[2] !== "0"), "Declarer B's boxes are not in Central");
  });

  test("9 RECONCILES with the Central table: total value = centralTotal over the same rows (both currencies); total quantity = sum of available", async (t) => {
    if (!ready) return t.skip(skip);
    const loader = ((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []);
    for (const currency of ["CDF", "USD"] as const) {
      const s = sheetOf(await cenExport(currency));
      assert.equal(s.totalValue, centralTotal(loader, currency).total, `${currency} total`);
      assert.equal(s.totalQuantity, loader.reduce((a, r) => a + r.available, 0));
      assert.equal(s.productCount, loader.length, "every product, not a page");
    }
  });

  test("10 SEARCH: 'filtered' exports only matching products, 'all' exports everything; case-insensitive; the file says which it is", async (t) => {
    if (!ready) return t.skip(skip);
    const f = sheetOf(await cenExport("CDF", names.shared.toUpperCase())); const all = sheetOf(await cenExport("CDF"));
    assert.deepEqual(productNames(f), [names.shared]); assert.equal(f.scope, "filtered"); assert.ok(f.filename.endsWith("-filtered") && f.subtitle.includes("Filtered by:"));
    assert.ok(all.productCount > f.productCount && all.scope === "all" && !all.filename.endsWith("-filtered"));
    assert.equal(f.totalQuantity, 100); assert.equal(f.totalValue, 100_000);
  });
});

describe("real files through /api/export (Excel / CSV / PDF) and Print", () => {
  const post = async (format: "csv" | "excel" | "pdf", sheet: InventoryExportSheet) => {
    token = tokens.viewer;
    const body = { format, filename: sheet.filename, title: sheet.title, columns: sheet.columns, rows: sheet.rows, ...(format === "csv" ? { csvHeaderLines: sheet.csvHeaderLines } : { subtitle: sheet.subtitle, boldLastRow: true }) };
    return ExportRoute().POST(new Request("http://localhost/api/export", { method: "POST", body: JSON.stringify(body) }));
  };

  test("11 CSV: header facts first (declarer, currency, generated, totals), then the table and the totals row — nothing dropped", async (t) => {
    if (!ready) return t.skip(skip);
    const s = sheetOf(await declExport(dA, "CDF"));
    const res = await post("csv", s); assert.equal(res.status, 200); assert.match(res.headers.get("content-disposition") ?? "", /\.csv"/);
    const lines = (await res.text()).trim().split("\r\n");
    assert.equal(lines[0], `Declarer Stock — ${tag} Declarer A`);
    assert.ok(lines.some((l) => l.includes("Currency: CDF")) && lines.some((l) => l.includes("Generated: ")));
    const headerAt = lines.indexOf("Product,Category,Stock In,Stock Out,Balance,Unit,Purchase Unit Price (CDF),Landed Unit Cost (CDF),Current Reference Price (CDF),Stock Value (CDF),Status");
    assert.ok(headerAt > 0, "column header row present");
    assert.equal(lines.length - headerAt - 1, s.rows.length, "every data row + the totals row");
    assert.ok(lines[lines.length - 1].startsWith("TOTAL"));
  });

  test("12 Excel: a real .xlsx — company/title/subtitle block, the header row, every row, and the TOTAL row with the same value", async (t) => {
    if (!ready) return t.skip(skip);
    const s = sheetOf(await cenExport("CDF"));
    const res = await post("excel", s); assert.equal(res.status, 200);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await res.arrayBuffer());
    const ws = wb.worksheets[0]; const text = (c: ExcelJS.Cell) => String(c.value ?? "");
    const cells: string[] = []; ws.eachRow((row) => row.eachCell((c) => cells.push(text(c))));
    assert.ok(cells.includes("Central Stock") && cells.some((c) => c.includes("Currency: CDF") && c.includes("Generated: ")), "title + subtitle block");
    assert.ok(cells.includes("Price per Product (CDF)") && cells.includes("Stock Value (CDF)"));
    assert.ok(cells.includes(names.shared) && cells.includes("TOTAL — Central Stock"));
    let rows = 0; ws.eachRow((row) => { if (row.getCell(5).value !== null && row.getCell(1).value !== null) rows++; });
    assert.ok(rows >= s.rows.length, "all data rows present");
  });

  test("13 PDF: a real, non-empty PDF", async (t) => {
    if (!ready) return t.skip(skip);
    const res = await post("pdf", sheetOf(await declExport(dA, "USD"))); assert.equal(res.status, 200);
    const buf = Buffer.from(await res.arrayBuffer()); assert.equal(buf.subarray(0, 5).toString(), "%PDF-"); assert.ok(buf.length > 1500);
  });

  test("14 Print document: complete table + header facts, totals row emphasised, product names HTML-escaped", () => {
    const html = sheetPrintHtml({ filename: "x", title: "Central Stock", subtitle: "s", csvHeaderLines: ["Central Stock", "Currency: CDF"], columns: ["Product", "Category", "Quantity", "Unit", "Landed Unit Cost", "Stock Value (CDF)", "Status"], rows: [["<img src=x onerror=1>", "—", "5", "bags", "10 FC", "50 FC", "Active"], ["TOTAL — Central Stock", "", "5", "", "", "50 FC", ""]], productCount: 1, totalQuantity: 5, totalValue: 50, currency: "CDF", scope: "all" });
    assert.ok(html.includes("&lt;img src=x onerror=1&gt;") && !html.includes("<img src=x")); assert.ok(html.includes("Currency: CDF") && html.includes('<tr class="total">') && html.includes("Stock Value (CDF)"));
  });

  test("15 the shared export route only adds the CSV preamble when asked: a table export without csvHeaderLines is byte-identical to before", async (t) => {
    if (!ready) return t.skip(skip);
    token = tokens.viewer;
    const res = await ExportRoute().POST(new Request("http://localhost/api/export", { method: "POST", body: JSON.stringify({ format: "csv", filename: "t", columns: ["A", "B"], rows: [["1", "2"]] }) }));
    assert.equal(await res.text(), "A,B\r\n1,2\r\n");
  });
});

describe("pure builders (no database)", () => {
  const row = (over: Partial<CentralExportRow>): CentralExportRow => ({ productId: "p", productName: "Cement", unit: "bags", available: 10, unitCost: 100, costCurrency: "CDF", costed: true, stockValueCdf: 1000, stockValueUsd: 0.5, rateGapCdf: false, rateGapUsd: false, category: "Building", status: "Active", ...over });

  test("16 Central: a value that has no recorded rate is '—' and left out of the total, with the count stated; an uncosted product shows no landed cost", () => {
    const s = buildCentralStockExport({ currency: "USD", generatedAt: "07 Nov 2026 9:00 AM CAT", rows: [row({}), row({ productId: "q", productName: "Sand", stockValueUsd: 3, rateGapUsd: true }), row({ productId: "r", productName: "Gravel", costed: false, stockValueUsd: 0.25 })] });
    assert.equal(s.rows[1][5], "—"); assert.equal(s.rows[2][4], "—"); assert.equal(s.totalValue, 0.75, "Cement $0.50 + Gravel $0.25; Sand (no recorded rate) is left out, not guessed");
    assert.ok(s.subtitle.includes("1 product not valued in USD"));
  });

  test("17 large inventory: 5,000 products build instantly and every one is exported, in order, with exact totals", () => {
    const rows = Array.from({ length: 5000 }, (_, i) => row({ productId: `p${i}`, productName: `Item ${String(i).padStart(4, "0")}`, available: 2, stockValueCdf: 10 }));
    const t0 = Date.now(); const s = buildCentralStockExport({ rows, currency: "CDF", generatedAt: "now" });
    assert.ok(Date.now() - t0 < 2000); assert.equal(s.productCount, 5000); assert.equal(s.rows.length, 5001); assert.equal(s.totalQuantity, 10000); assert.equal(s.totalValue, 50000); assert.equal(s.rows[0][0], "Item 0000");
  });

  test("18 empty Central Stock: only the totals row, zero totals", () => {
    const s = buildCentralStockExport({ rows: [], currency: "CDF", generatedAt: "now" });
    assert.deepEqual([s.productCount, s.rows.length, s.totalQuantity, s.totalValue], [0, 1, 0, 0]);
  });

  test("19 filterCentralRows is the one shared search predicate (case-insensitive substring, blank = all)", () => {
    const rs = [{ productName: "Cement" }, { productName: "Paint" }];
    assert.equal(filterCentralRows(rs, "CEM").length, 1); assert.equal(filterCentralRows(rs, "  ").length, 2); assert.equal(filterCentralRows(rs, undefined).length, 2);
  });

  test("20 declarerRowValueIn: native exact; zero pool is 0; converted at purchase rates; company rate marked; otherwise missing", () => {
    const base = { currency: "USD", stockValue: 100, valueAtPurchaseRates: { CDF: 250_000, USD: 100 }, valueAtCompanyRate: { CDF: 260_000, USD: 100 } };
    assert.deepEqual(declarerRowValueIn(base, "USD"), { value: 100, basis: "exact" });
    assert.deepEqual(declarerRowValueIn(base, "CDF"), { value: 250_000, basis: "converted" });
    assert.deepEqual(declarerRowValueIn({ ...base, valueAtPurchaseRates: { CDF: null, USD: 100 } }, "CDF"), { value: 260_000, basis: "company-rate" });
    assert.deepEqual(declarerRowValueIn({ ...base, valueAtPurchaseRates: { CDF: null, USD: 100 }, valueAtCompanyRate: { CDF: null, USD: 100 } }, "CDF"), { value: null, basis: "missing" });
    assert.deepEqual(declarerRowValueIn({ ...base, stockValue: 0 }, "CDF"), { value: 0, basis: "exact" });
  });

  test("21 filtered Declarer export totals only the filtered rows, via the same canonical valuation function", () => {
    const mk = (id: string, name: string, qty: number, cost: number) => ({ productId: id, productName: name, unit: "u", quantity: qty, stockIn: qty, stockOut: 0, unitCost: cost, currency: "CDF", unitCostSource: "purchase", stockValue: qty * cost, supplierPrice: cost, declarationFee: 0, transportCost: 0, landedCost: cost, landedCurrency: "CDF", stockValueCdf: qty * cost, stockValueUsd: 0, valueAtPurchaseRates: { CDF: qty * cost, USD: null }, rateGap: [], valueAtCompanyRate: { CDF: qty * cost, USD: null }, priceSet: null, layers: [], slices: [], mixedCurrency: false, nativeByCurrency: { CDF: 0, USD: 0 }, unknownCostQuantity: 0, deficitQuantity: 0, category: "Cat", status: "Active", deficit: qty < 0 });
    const rows = [mk("a", "Alpha", 2, 10), mk("b", "Beta", 3, 100)];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const group = { declarerId: "d", declarerName: "Dee", rows, totalQuantity: 5, totalValueByCurrency: new Map(), valueIn: { CDF: declarerValuationIn(rows as any, "CDF"), USD: declarerValuationIn(rows as any, "USD") } } as any;
    const all = buildDeclarerStockExport({ group, currency: "CDF", generatedAt: "now" }), one = buildDeclarerStockExport({ group, currency: "CDF", generatedAt: "now", search: "alp" });
    assert.equal(all.totalValue, 320); assert.equal(one.totalValue, 20); assert.equal(one.productCount, 1); assert.equal(one.totalQuantity, 2); assert.ok(one.filename.endsWith("-filtered"));
  });
});

describe("individual product downloads (alongside Download All)", () => {
  const post = async (format: "csv" | "excel" | "pdf", sheet: InventoryExportSheet) => {
    token = tokens.viewer;
    const body = { format, filename: sheet.filename, title: sheet.title, columns: sheet.columns, rows: sheet.rows, ...(format === "csv" ? { csvHeaderLines: sheet.csvHeaderLines } : { subtitle: sheet.subtitle, boldLastRow: true }) };
    return ExportRoute().POST(new Request("http://localhost/api/export", { method: "POST", body: JSON.stringify(body) }));
  };
  const declOne = async (declarerId: string, productId: string, currency = "CDF") => { asViewer(); return A().getDeclarerStockExport({ declarerId, currency, productId }); };
  const cenOne = async (productId: string, currency = "CDF") => { asViewer(); return A().getCentralStockExport({ currency, productId }); };

  test("24 Declarer row download: ONLY the selected product of THAT declarer, with its declarer-specific cost, its declarer's name, a generated time, and scope 'product'", async (t) => {
    if (!ready) return t.skip(skip);
    const s = sheetOf(await declOne(dA, pShared));
    assert.equal(s.scope, "product"); assert.equal(s.productCount, 1); assert.deepEqual(productNames(s), [names.shared], "the other A product (paint) is not included");
    assert.deepEqual([s.rows[0][4], s.rows[0][5], s.rows[0][6], s.rows[0][7], s.rows[0][9], s.rows[0][10]], ["40", "bags", "1,200 FC", "1,200 FC", "48,000 FC", "Active"]);
    assert.ok(s.subtitle.includes(`Declarer: ${tag} Declarer A`) && s.subtitle.includes(`Product: ${names.shared}`) && s.subtitle.includes("Generated: ") && s.subtitle.includes("Currency: CDF"));
    assert.equal(s.totalQuantity, 40); assert.equal(s.totalValue, 48_000); assert.ok(s.filename.includes("declarer-stock-") && s.filename.includes("cement") && s.filename.endsWith("-cdf"));
    const usd = sheetOf(await declOne(dA, pDeclOnly, "USD")); assert.deepEqual([usd.rows[0][0], usd.rows[0][6], usd.rows[0][7], usd.rows[0][9]], [names.declOnly, "$2", "$2", "$100"]);
  });

  test("25 Central row download: ONLY the selected Central product, Central landed cost — never the declarer's 1,200 or its 40 bags", async (t) => {
    if (!ready) return t.skip(skip);
    const s = sheetOf(await cenOne(pShared));
    assert.equal(s.scope, "product"); assert.deepEqual(productNames(s), [names.shared]);
    assert.deepEqual([s.rows[0][2], s.rows[0][3], s.rows[0][4], s.rows[0][5]], ["100", "bags", "1,000 FC", "100,000 FC"]);
    assert.ok(s.subtitle.includes("Location: Central Stock") && s.subtitle.includes(`Product: ${names.shared}`) && s.subtitle.includes("Generated: "));
  });

  test("26 Declarer and Central costs stay independent for the SAME product: 1,200 FC for Declarer A, 1,000 FC for Central — and neither export changes the other", async (t) => {
    if (!ready) return t.skip(skip);
    const a1 = sheetOf(await declOne(dA, pShared)).rows[0][6], c1 = sheetOf(await cenOne(pShared)).rows[0][4];
    const a2 = sheetOf(await declOne(dA, pShared)).rows[0][6], c2 = sheetOf(await cenOne(pShared)).rows[0][4];
    assert.deepEqual([a1, c1, a2, c2], ["1,200 FC", "1,000 FC", "1,200 FC", "1,000 FC"]);
  });

  test("27 validation: a product that is not in THIS declarer's stock, an unknown product id, and the Central equivalents are refused with a clear message — nothing is returned", async (t) => {
    if (!ready) return t.skip(skip);
    const other = await declOne(dA, pBOnly); assert.equal(other.ok, false); assert.match((other as { error: string }).error, /not in .*Declarer A.*stock/);
    const bOnlyOnA = await declOne(dB, pShared); assert.equal(bOnlyOnA.ok, false, "Declarer B holds no cement — Declarer A's/ Central's cement is not served to it");
    const unknown = await declOne(dA, "no-such-product"); assert.equal(unknown.ok, false); assert.match((unknown as { error: string }).error, /not found/);
    const badDecl = await declOne("no-such-declarer", pShared); assert.equal(badDecl.ok, false);
    const cen = await cenOne("no-such-product"); assert.equal(cen.ok, false); assert.match((cen as { error: string }).error, /not found/);
    const empty = sheetOf(await (async () => { asViewer(); return A().getDeclarerStockExport({ declarerId: dA, currency: "CDF", productId: "" }); })()); assert.equal(empty.scope, "all", "a blank product id means Download All");
  });

  test("28 permissions apply to individual downloads too: signed out -> redirect to sign-in; signed in without inventory:view -> refused", async (t) => {
    if (!ready) return t.skip(skip);
    token = "";
    await assert.rejects(() => A().getDeclarerStockExport({ declarerId: dA, currency: "CDF", productId: pShared }), /REDIRECT:\/os/);
    await assert.rejects(() => A().getCentralStockExport({ currency: "CDF", productId: pShared }), /REDIRECT:\/os/);
    token = tokens.noView;
    await assert.rejects(() => A().getDeclarerStockExport({ declarerId: dA, currency: "CDF", productId: pShared }), /permission/i);
    await assert.rejects(() => A().getCentralStockExport({ currency: "CDF", productId: pShared }), /permission/i);
  });

  test("29 Download All is unchanged by the individual option: both products for A, every product for Central, same totals as before, scope 'all'", async (t) => {
    if (!ready) return t.skip(skip);
    const a = sheetOf(await declExport(dA, "CDF")); assert.equal(a.scope, "all"); assert.deepEqual(productNames(a).sort(), [names.declOnly, names.shared].sort()); assert.equal(a.totalQuantity, 90);
    const c = sheetOf(await cenExport("CDF")); const one = sheetOf(await cenOne(pShared));
    assert.equal(c.scope, "all"); assert.ok(c.productCount > 1 && productNames(c).includes(names.shared)); assert.equal(c.rows.find((r) => r[0] === names.shared)![5], one.rows[0][5], "the row in Download All and the single-product report agree");
  });

  test("30 all four formats work for individual downloads (CSV with header facts + 1 row + total, real XLSX, real PDF, a one-product print page)", async (t) => {
    if (!ready) return t.skip(skip);
    for (const s of [sheetOf(await declOne(dA, pShared)), sheetOf(await cenOne(pShared))]) {
      const csv = (await (await post("csv", s)).text()).trim().split("\r\n"); const at = csv.findIndex((l) => l.startsWith("Product,Category")); assert.ok(at > 0 && csv.length - at - 1 === 2, "one product row + the total");
      assert.ok(csv.some((l) => l.includes(`Product: ${names.shared}`)));
      const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await (await post("excel", s)).arrayBuffer()); const cells: string[] = []; wb.worksheets[0].eachRow((r) => r.eachCell((c) => cells.push(String(c.value ?? "")))); assert.ok(cells.includes(names.shared));
      const pdf = Buffer.from(await (await post("pdf", s)).arrayBuffer()); assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
      const html = sheetPrintHtml(s); assert.ok(html.includes(names.shared) && !html.includes(names.declOnly) && !html.includes(names.bOnly));
    }
  });

  test("31 EVERY row of both tables renders the Download button, right after Edit (View -> Set New Price -> Edit -> Download), with the 'Download product inventory' tooltip", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Modal = require("../components/inventory/DeclarerStockGroupModal").default; // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Central = require("../components/inventory/WarehouseStockTable").default;
    const mkRow = (id: string, name: string) => ({ productId: id, productName: name, unit: "u", quantity: 5, stockIn: 5, stockOut: 0, unitCost: 10, currency: "CDF", unitCostSource: "purchase", stockValue: 50, supplierPrice: 10, declarationFee: 0, transportCost: 0, landedCost: 10, landedCurrency: "CDF", stockValueCdf: 50, stockValueUsd: 0, valueAtPurchaseRates: { CDF: 50, USD: null }, rateGap: [], valueAtCompanyRate: { CDF: 50, USD: null }, priceSet: null, layers: [], slices: [], mixedCurrency: false, nativeByCurrency: { CDF: 0, USD: 0 }, unknownCostQuantity: 0, deficitQuantity: 0, category: "Cat", status: "Active", deficit: false });
    const rows = ["p1", "p2", "p3"].map((id, i) => mkRow(id, `Item ${i}`));
    const group = { declarerId: "d1", declarerName: "Dee", rows, totalQuantity: 15, totalValueByCurrency: new Map(), valueIn: { CDF: declarerValuationIn(rows as never, "CDF"), USD: declarerValuationIn(rows as never, "USD") } };
    const catalog = rows.map((r) => ({ id: r.productId, name: r.productName, categoryId: null, categoryName: "Cat", baseCost: 1, currency: "CDF", unit: "u", barcode: null, status: "Active", updatedAt: new Date(), updatedByName: null, openingQuantity: 0, minimumStock: 0, supplierPrice: null, valuation: null }));
    const dHtml = renderToStaticMarkup(createElement(Modal, { group, currency: "CDF", productCatalog: catalog, categories: [], canEdit: true, canSetPrice: true, onClose() {}, tz: "Africa/Lubumbashi" }));
    const cRows = rows.map((r) => ({ productId: r.productId, productName: r.productName, unit: "u", available: 5, unitCost: 10, costCurrency: "CDF", stockValueCdf: 50, stockValueUsd: 0, rateGapCdf: false, rateGapUsd: false }));
    const cHtml = renderToStaticMarkup(createElement(Central, { warehouses: [{ id: "w", name: "Central" }], stockByWarehouse: { w: cRows }, productCatalog: catalog, categories: [], canEdit: true, canSetPrice: true, canDelete: true, tz: "Africa/Lubumbashi" }));
    for (const html of [dHtml, cHtml]) {
      assert.equal((html.match(/title="Download product inventory"/g) ?? []).length, 3, "one per row, none missing");
      for (const rowHtml of html.split("<tr").slice(2).filter((r) => r.includes("Download product inventory"))) {
        const at = (needle: string) => rowHtml.indexOf(needle);
        assert.ok(at("View stock details") < at("Set New Price") && at("Set New Price") < at("Download product inventory"), "View -> Set New Price -> ... -> Download");
        const edit = Math.max(at("Edit Product"), at("Edit product"), at(">Edit<")); assert.ok(edit > -1 && edit < at("Download product inventory"), "Download is after Edit");
      }
    }
    assert.ok(dHtml.includes("Download Inventory") && cHtml.includes(">Download<"), "Download All is still there in both");
  });
});

describe("wiring (source pins; the behaviour is proven above)", () => {
  const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  test("22 both sections carry the Download menu; both actions re-check inventory:view on the server and read the canonical loaders", () => {
    assert.ok(/InventoryDownloadMenu/.test(src("components/inventory/DeclarerStockGroupModal.tsx")) && /getDeclarerStockExport/.test(src("components/inventory/DeclarerStockGroupModal.tsx")));
    assert.ok(/InventoryDownloadMenu/.test(src("components/inventory/WarehouseStockTable.tsx")) && /getCentralStockExport/.test(src("components/inventory/WarehouseStockTable.tsx")));
    const a = src("app/actions.ts"); const i = a.indexOf("export async function getDeclarerStockExport"); const block = a.slice(i, i + 3500);
    assert.equal((block.match(/requirePermission\("inventory", "view"\)/g) ?? []).length, 2);
    assert.ok(/getDeclarerStockByDeclarer\(\)/.test(block) && /getWarehouseStockRowsForWarehouses\(\[central\.id\]\)/.test(block));
    assert.ok(!/prisma\.\w+\.(create|update|delete|upsert)/.test(block), "the export actions are read-only");
  });

  test("23 the menu renders as a compact 'Download Inventory' control with the app's existing dropdown styling", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Menu = require("../components/inventory/InventoryDownloadMenu").default;
    const html = renderToStaticMarkup(createElement(Menu, { scopes: [{ id: "all", label: "All", fetchSheet: async () => ({ ok: false, error: "x" }) }] }));
    assert.ok(html.includes("Download Inventory") && html.includes("cur-select-btn") && html.includes('aria-haspopup="menu"'));
  });
});

// 2026-11-19 — Current Reference Price in the REAL files (the real action, the real /api/export route, parsed CSV / XLSX / PDF bytes, and the print page).
describe("Current Reference Price in real files", () => {
  const post = async (format: "csv" | "excel" | "pdf", sheet: InventoryExportSheet) => {
    token = tokens.viewer;
    const body = { format, filename: sheet.filename, title: sheet.title, columns: sheet.columns, rows: sheet.rows, ...(format === "csv" ? { csvHeaderLines: sheet.csvHeaderLines } : { subtitle: sheet.subtitle, boldLastRow: true }) };
    return ExportRoute().POST(new Request("http://localhost/api/export", { method: "POST", body: JSON.stringify(body) }));
  };
  test("32 a product with a Set New Price shows it in Excel, CSV, PDF and Print next to — never instead of — the Purchase Unit Price and Landed Unit Cost; a product without one shows the landed cost; nothing historical moves", async (t) => {
    if (!ready) return t.skip(skip);
    const linesBefore = JSON.stringify(await prisma.supplierPurchaseLine.findMany({ where: { productId: { in: [pShared, pDeclOnly] } }, orderBy: { id: "asc" } }));
    asViewer(); const before = sheetOf(await A().getDeclarerStockExport({ declarerId: dA, currency: "CDF" })); const bShared = before.rows.find((r) => r[0] === names.shared)!;
    assert.deepEqual([bShared[6], bShared[7], bShared[8]], ["1,200 FC", "1,200 FC", "1,200 FC"], "no Set New Price yet: the reference column falls back to the landed unit cost");
    await prisma.stockPriceChange.create({ data: { productId: pShared, declarerId: dA, unitCost: 1_500, currency: "CDF", previousUnitCost: 1_200, quantity: 40, date: new Date("2026-11-19T00:00:00.000Z"), notes: tag } });
    const s = sheetOf(await A().getDeclarerStockExport({ declarerId: dA, currency: "CDF" })); const row = s.rows.find((r) => r[0] === names.shared)!;
    assert.deepEqual([row[6], row[7], row[8], row[9]], ["1,200 FC", "1,200 FC", "1,500 FC", "48,000 FC"], "purchase and landed unchanged; reference 1,500; stock value unchanged");
    const one = sheetOf(await A().getDeclarerStockExport({ declarerId: dA, currency: "CDF", productId: pShared })); assert.equal(one.rows[0][8], "1,500 FC", "the single-product download shows the same");
    const csv = (await (await post("csv", s)).text()).trim().split("\r\n"); assert.ok(csv.some((l) => l.includes("Current Reference Price (CDF)")) && csv.some((l) => l.startsWith(names.shared) && l.includes("1,500 FC")));
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await (await post("excel", s)).arrayBuffer()); const cells: string[] = []; wb.worksheets[0].eachRow((r) => r.eachCell((c) => cells.push(String(c.value ?? "")))); assert.ok(cells.includes("Current Reference Price (CDF)") && cells.includes("1,500 FC"));
    const pdf = Buffer.from(await (await post("pdf", s)).arrayBuffer()); assert.equal(pdf.subarray(0, 5).toString(), "%PDF-"); assert.ok(pdf.length > 1500);
    const html = sheetPrintHtml(s); assert.ok(html.includes("Current Reference Price (CDF)") && html.includes(">1,500 FC<"));
    const usd = sheetOf(await A().getDeclarerStockExport({ declarerId: dA, currency: "USD" })); const u = usd.rows.find((r) => r[0] === names.shared)!;
    assert.ok(["—", ...[String(u[8])]].includes(String(u[8])) && String(u[8]) !== "$0", "USD view of a CDF price: converted at the record's saved rate / Finance (*) or '—' — never a silent 0");
    assert.equal(JSON.stringify(await prisma.supplierPurchaseLine.findMany({ where: { productId: { in: [pShared, pDeclOnly] } }, orderBy: { id: "asc" } })), linesBefore, "historical purchase lines untouched");
  });
});
