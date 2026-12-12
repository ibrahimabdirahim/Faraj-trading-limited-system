// 2026-11-18 — Expenses → Manage Categories: the Balance column shows ONE amount per category, in the selected display currency (CDF or USD) — never both. PURE presentation of the same canonical balances:
// an amount already in the chosen currency is exact; the other currency is converted at the rate saved on ITS OWN expense, else the Finance → Exchange Rate in force on its date (marked ≈, 2026-12-11), else it is reported as NOT CONVERTED
// (never invented, never a silent 0). Category balances, transactions, rates and records are untouched.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prisma } from "../lib/db";
import { convertCategoryLines, getExpenseCategoryDisplayBalances, getExpenseCategoryTotals } from "../lib/expenses";
import { financeRateOn, getFinanceRateHistory } from "../lib/expenseCurrency";
import { noTestDatabase } from "./testDb";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/navigation") return { redirect() {}, notFound() {}, useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/finance/expenses/categories", useSearchParams: () => new URLSearchParams() };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/headers") return { cookies: async () => ({ get: () => undefined, set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const CategoriesTable = require("../components/expenses/CategoriesTable").default;
const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

describe("convertCategoryLines (pure): saved rate → Finance rate on the date → not converted", () => {
  const L = (categoryId: string, currency: "CDF" | "USD", amount: number, rate: number | null) => ({ categoryId, currency, amount, rate, date: "2026-09-10" });
  const finance = (rate: number, day = "2026-01-01") => [{ day, rate }];
  test("CDF-only category: CDF exact; in USD each expense at ITS OWN saved rate (never today's), so two rates do not blend", () => {
    const m = convertCategoryLines([L("a", "CDF", 2_800_000, 2_800), L("a", "CDF", 2_900_000, 2_900)], finance(2_350)).get("a")!;
    assert.equal(m.CDF.amount, 5_700_000); near(m.USD.amount, 1_000 + 1_000); assert.equal(m.USD.estimated, false); assert.equal(m.USD.notConverted, 0);
  });
  test("USD-only category: USD exact; in CDF at the saved rate of each expense", () => {
    const m = convertCategoryLines([L("b", "USD", 100, 2_800), L("b", "USD", 50, 2_900)], finance(2_350)).get("b")!;
    assert.equal(m.USD.amount, 150); near(m.CDF.amount, 280_000 + 145_000);
  });
  test("mixed-currency category: native parts exact, the other currency converted; the two are summed only AFTER conversion; negatives (settlements / decreases) keep their sign", () => {
    const m = convertCategoryLines([L("c", "CDF", 560_000, 2_800), L("c", "USD", 40, 2_800), L("c", "CDF", -280_000, 2_800)], []).get("c")!;
    near(m.USD.amount, 200 + 40 - 100); near(m.CDF.amount, 560_000 - 280_000 + 40 * 2_800); assert.deepEqual([m.native.CDF, m.native.USD], [280_000, 40]);
  });
  test("an amount with no saved rate uses the Finance rate in force on its date and is flagged ≈ (estimated); a saved rate always wins", () => {
    const m = convertCategoryLines([L("d", "CDF", 235_000, null), L("d", "CDF", 280_000, 2_800)], finance(2_350)).get("d")!;
    near(m.USD.amount, 100 + 100); assert.equal(m.USD.estimated, true);
    assert.equal(convertCategoryLines([L("e", "CDF", 280_000, 2_800)], finance(9_999)).get("e")!.USD.estimated, false, "a saved rate is never replaced by the Finance rate");
  });
  test("a Finance rate entered AFTER the expense's date is never applied to it", () => {
    const m = convertCategoryLines([L("l", "CDF", 500_000, null)], finance(2_350, "2026-09-11")).get("l")!;
    assert.deepEqual([m.USD.amount, m.USD.notConverted, m.USD.estimated], [0, 500_000, false]);
  });
  test("no saved rate AND no Finance rate: the amount is NOT converted — kept out of the figure and reported (native, signed), never 0-as-value", () => {
    const m = convertCategoryLines([L("f", "CDF", 500_000, null), L("f", "USD", 10, null)], []).get("f")!;
    assert.deepEqual([m.USD.amount, m.USD.notConverted, m.USD.notConvertedCurrency], [10, 500_000, "CDF"]); assert.deepEqual([m.CDF.amount, m.CDF.notConverted, m.CDF.notConvertedCurrency], [500_000, 10, "USD"]);
    const only = convertCategoryLines([L("g", "CDF", 500_000, null)], []).get("g")!; assert.deepEqual([only.USD.amount, only.USD.notConverted], [0, 500_000]);
  });
  test("zero balances: a category with nothing (or amounts that net to zero) has no converted part and nothing flagged", () => {
    assert.equal(convertCategoryLines([], finance(2_350)).get("z"), undefined);
    const m = convertCategoryLines([L("h", "CDF", 1_000, 2_000), L("h", "CDF", -1_000, 2_000)], finance(2_350)).get("h")!; assert.deepEqual([m.USD.amount, m.USD.notConverted, m.CDF.amount], [0, 0, 0]);
  });
});

describe("the table shows ONE currency in the Balance column", () => {
  const amt = (amount: number, notConverted = 0, estimated = false, nc: "CDF" | "USD" = "CDF") => ({ amount, estimated, notConverted, notConvertedCurrency: nc });
  const row = (id: string, name: string, display: Record<"CDF" | "USD", ReturnType<typeof amt>> | undefined) => ({ id, name, code: null, description: "", icon: null, color: null, status: "Active", createdByName: "Admin", createdAt: new Date("2026-10-01T00:00:00Z"), expenseCount: 1, openingBalanceCount: 0, openingBalances: [], balances: [{ currency: "CDF" as const, amount: 55_000 }, { currency: "USD" as const, amount: 46_014 }], display });
  const rows = [
    row("1", "Both Currencies", { CDF: amt(180_000), USD: amt(100) }), row("2", "Estimated", { CDF: amt(10), USD: amt(46_014, 0, true) }),
    row("3", "No Rate", { CDF: amt(0, 5, false, "USD"), USD: amt(0, 500_000, false, "CDF") }), row("4", "Partial", { CDF: amt(100), USD: amt(20, 700_000, false, "CDF") }), row("5", "Zero", undefined),
  ];
  const render = (currency: "CDF" | "USD") => renderToStaticMarkup(createElement(CategoriesTable as never, { categories: rows, canEdit: true, canDelete: true, tz: "Africa/Lubumbashi", defaultCurrency: currency }));
  const cell = (html: string, name: string) => ((html.split("<tr").find((x) => x.includes(name)) ?? "").match(/data-col="balance"[^>]*>([\s\S]*?)<\/td>/)?.[1] ?? "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  test("USD selected: every category shows exactly one USD amount (no FC beside it); CDF selected: exactly one FC amount (no $)", () => {
    const usd = render("USD"), cdf = render("CDF");
    assert.equal(cell(usd, "Both Currencies"), "$100"); assert.equal(cell(cdf, "Both Currencies"), "180,000 FC");
    for (const r of rows) { assert.doesNotMatch(cell(usd, r.name), /FC/, `USD view, ${r.name}`.replace("FC", "")); assert.doesNotMatch(cell(cdf, r.name), /\$/); }
    assert.match(usd, /Balance \(USD\)/); assert.match(cdf, /Balance \(CDF\)/);
    assert.doesNotMatch(usd, /46,014\.00<\/div><div/, "the per-currency stacked lines are gone from the table");
  });
  test("zero → $0 / 0 FC; estimated carries ≈; no rate → 'Not converted' (never 0, never a guess); partly converted keeps its figure with a ⚠ naming what was left out", () => {
    const usd = render("USD"), cdf = render("CDF");
    assert.equal(cell(usd, "Zero"), "$0"); assert.equal(cell(cdf, "Zero"), "0 FC");
    assert.match(cell(usd, "Estimated"), /^\$46,014 ≈$/); assert.equal(cell(usd, "No Rate"), "Not converted"); assert.equal(cell(cdf, "No Rate"), "Not converted");
    assert.match(cell(usd, "Partial"), /^\$20 ⚠$/); assert.match(usd, /title="700,000 FC not converted \(missing exchange rate\)/);
  });
  test("the default selection is the Primary currency and the selector is the shared CurrencySelect (no new control)", () => {
    const src = read("components/expenses/CategoriesTable.tsx"); assert.match(src, /import CurrencySelect from "@\/components\/shared\/CurrencySelect"/); assert.match(src, /useState<CurrencyCode>\(defaultCurrency\)/);
    assert.match(read("app/(app)/finance/expenses/categories/page.tsx"), /defaultCurrency=\{settings\.primaryCurrency\}/);
  });
  test("the other columns are all still there: Category, Code, Status, Balance, Created By, Created", () => {
    const html = render("USD"); for (const h of ["Category", "Code", "Status", "Balance (USD)", "Created By", "Created"]) assert.ok(html.includes(h), h);
  });
});

describe("real data: the displayed balances are derived from the canonical category balances (read-only + a small fixture)", () => {
  let ok = false, skip = "database not reachable"; const tag = `[test] ecoc ${Date.now()}${Math.floor(Math.random() * 1e6)}`; const ids: Record<string, string> = {};
  before(async () => {
    try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
    if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
    for (const k of ["cdf", "usd", "mixed", "zero", "norate", "void"]) ids[k] = (await prisma.expenseCategory.create({ data: { name: `${tag} ${k}` } })).id;
    const mk = (k: string, o: { amount: number; currency: string; rate: number | null; status?: string; effect?: string }) => prisma.companyExpense.create({ data: { categoryId: ids[k], description: `${tag} x`, amount: o.amount, currency: o.currency, status: o.status ?? "approved", date: new Date("2026-09-10T00:00:00.000Z"), balanceEffect: o.effect ?? "increase", branchId: null, affectsBranchBalance: false, exchangeRate: o.rate } as never });
    await mk("cdf", { amount: 280_000, currency: "CDF", rate: 2_800 }); await mk("cdf", { amount: 29_000, currency: "CDF", rate: 2_900 });
    await mk("usd", { amount: 100, currency: "USD", rate: 2_800 });
    await mk("mixed", { amount: 560_000, currency: "CDF", rate: 2_800 }); await mk("mixed", { amount: 40, currency: "USD", rate: 2_800 }); await mk("mixed", { amount: 14_000, currency: "CDF", rate: 2_800, effect: "decrease" }); await mk("mixed", { amount: 999, currency: "USD", rate: 2_800, status: "pending" });
    await mk("norate", { amount: 235_000, currency: "CDF", rate: null });
    await mk("void", { amount: 5_000, currency: "CDF", rate: 2_800, status: "rejected" });
    ok = true;
  });
  after(async () => { if (await noTestDatabase()) return; await prisma.companyExpense.deleteMany({ where: { description: { startsWith: tag } } }); await prisma.expenseCategory.deleteMany({ where: { name: { startsWith: tag } } }); await prisma.$disconnect(); M._load = origLoad; });
  test("CDF-only, USD-only, mixed, no-rate, zero and non-approved categories convert as specified; the native balance behind every figure equals getExpenseCategoryTotals", async (t) => {
    if (!ok) return t.skip(skip);
    const display = await getExpenseCategoryDisplayBalances(), totals = await getExpenseCategoryTotals(), fb = financeRateOn(await getFinanceRateHistory(), "2026-09-10")?.rate;
    const d = (k: string) => display.get(ids[k])!;
    assert.equal(d("cdf").CDF.amount, 309_000); near(d("cdf").USD.amount, 100 + 10); assert.equal(d("cdf").USD.estimated, false);
    assert.equal(d("usd").USD.amount, 100); near(d("usd").CDF.amount, 280_000);
    near(d("mixed").USD.amount, 200 + 40 - 5); near(d("mixed").CDF.amount, 546_000 + 40 * 2_800); assert.ok(!(ids.void in {}) && display.get(ids.void) === undefined, "a rejected expense is not a balance");
    assert.equal(display.get(ids.zero), undefined, "a category with nothing reads 0 (no entry)");
    if (fb) { near(d("norate").USD.amount, 235_000 / fb); assert.equal(d("norate").USD.estimated, true, "no saved rate → the Finance rate on its date, flagged"); } else { assert.deepEqual([d("norate").USD.amount, d("norate").USD.notConverted], [0, 235_000]); }
    // the native balances behind the display ARE the canonical category balances
    for (const k of ["cdf", "usd", "mixed", "norate"]) { const lines = totals.get(ids[k]) ?? []; for (const cur of ["CDF", "USD"] as const) near(d(k).native[cur], lines.find((l) => l.currency === cur)?.amount ?? 0, 1e-9); }
  });
  test("for EVERY category in the database the display's native balances equal the canonical totals, and each shown amount is finite", async (t) => {
    if (!ok) return t.skip(skip);
    const display = await getExpenseCategoryDisplayBalances(), totals = await getExpenseCategoryTotals();
    for (const [id, lines] of totals) for (const l of lines) near(display.get(id)?.native[l.currency] ?? 0, l.amount, 1e-6);
    for (const v of display.values()) for (const c of ["CDF", "USD"] as const) assert.ok(Number.isFinite(v[c].amount));
  });
});
