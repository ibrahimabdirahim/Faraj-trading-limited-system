// Regression tests for the 2026-09-21 system-wide search & data-availability audit.
//
// Three defects, all "a valid saved record silently can't be found":
//   1. List tables searched only the rows already loaded into the browser (the newest 300), so an
//      older record was unfindable by search. Fix: lib/listFilters.ts is now the ONE filter per
//      list, used by the paginated list action AND the totals/export action; useLoadMore sends the
//      active filters to the server whenever unloaded rows still exist.
//   2. Paginated lists were ordered by `date` alone (a day-granularity business date), so skip/take
//      pages could skip or repeat rows sharing a date. Fix: `id` as a final, unique sort key.
//   3. Global search read only as many rows per module as it displays (8), newest first, BEFORE
//      ranking — an older exact-name match could be cut off. Fix: read more than is shown.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { supplierPurchasesWhere, goodsReceivedWhere, customerSalesWhere, customerPaymentsWhere } from "../lib/listFilters";
import { getBranchStockOptions } from "../lib/distribution";
import { globalSearch } from "../lib/search";
import type { BranchAccess } from "../lib/branchAccess";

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

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const LIST_ORDER = [{ date: "desc" as const }, { id: "desc" as const }];
const PAGE = 300;

describe("list search reaches the WHOLE dataset, not just the first loaded page", () => {
  test("a purchase older than the first 300 rows is absent from page 1 but found by the shared server filter", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const tag = uniq();
    const supplier = await prisma.supplier.create({ data: { name: `[test] Audit Bulk Supplier ${tag}` } });
    try {
      const recent = new Date("2099-01-01T00:00:00.000Z"); // newer than anything else in the table
      await prisma.supplierPurchase.createMany({
        data: Array.from({ length: PAGE + 5 }, (_, i) => ({ supplierId: supplier.id, date: recent, totalAmount: 1, currency: "CDF", invoiceNumber: `BULK-${tag}-${i}` })),
      });
      const old = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: new Date("2001-01-01T00:00:00.000Z"), totalAmount: 1, currency: "CDF", invoiceNumber: `OLD-InVoIcE-${tag}` } });

      const firstPage = await prisma.supplierPurchase.findMany({ where: supplierPurchasesWhere({}), orderBy: LIST_ORDER, take: PAGE, select: { id: true } });
      assert.ok(!firstPage.some((p) => p.id === old.id), "precondition: the old purchase is NOT among the rows the browser loads first");

      // Partial + different case, exactly what a user would type.
      const found = await prisma.supplierPurchase.findMany({ where: supplierPurchasesWhere({ q: `old-invoice-${tag.slice(0, 8)}` }), orderBy: LIST_ORDER, take: PAGE + 1, select: { id: true } });
      assert.ok(found.some((p) => p.id === old.id), "server-side search finds it by partial, case-insensitive invoice number");

      const byDate = await prisma.supplierPurchase.findMany({ where: supplierPurchasesWhere({ q: tag, from: "2001-01-01", to: "2001-01-01" }), select: { id: true } });
      assert.deepEqual(byDate.map((p) => p.id), [old.id], "search + date range combine (AND), and the range is inclusive of the business date");
    } finally {
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });

  test("paging through rows that all share one date returns every row exactly once", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const tag = uniq();
    const supplier = await prisma.supplier.create({ data: { name: `[test] Audit Same Day ${tag}` } });
    try {
      const sameDay = new Date("2026-09-21T00:00:00.000Z");
      await prisma.supplierPurchase.createMany({ data: Array.from({ length: 125 }, () => ({ supplierId: supplier.id, date: sameDay, totalAmount: 1, currency: "CDF" })) });
      const where = { ...supplierPurchasesWhere({ q: tag }) };
      const seen: string[] = [];
      for (let offset = 0; ; offset += 50) {
        const page = await prisma.supplierPurchase.findMany({ where, orderBy: LIST_ORDER, skip: offset, take: 50, select: { id: true } });
        seen.push(...page.map((p) => p.id));
        if (page.length < 50) break;
      }
      assert.equal(seen.length, 125, "no row skipped or repeated");
      assert.equal(new Set(seen).size, 125, "no duplicates across pages");
    } finally {
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });

  test("similar names: a partial term returns every match, each under its own ID", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const tag = uniq();
    const names = [`[test] Kembo ${tag}`, `[test] Kembo ${tag} Trading`, `[test] Kembo ${tag} Trading SARL`];
    const customers = await Promise.all(names.map((name) => prisma.customer.create({ data: { name } })));
    try {
      for (const c of customers) await prisma.customerSale.create({ data: { customerId: c.id, date: new Date("2026-09-01T00:00:00.000Z") } });
      for (const q of [`kembo ${tag}`, `KEMBO ${tag}`, `KeMbO ${tag}`]) {
        const sales = await prisma.customerSale.findMany({ where: customerSalesWhere({ q }), select: { customerId: true } });
        assert.deepEqual(new Set(sales.map((s) => s.customerId)), new Set(customers.map((c) => c.id)), `"${q}" finds all three`);
      }
      const exact = await prisma.customerSale.findMany({ where: customerSalesWhere({ q: `${tag} Trading SARL` }), select: { customerId: true } });
      assert.deepEqual(exact.map((s) => s.customerId), [customers[2].id]);
    } finally {
      await prisma.customerSale.deleteMany({ where: { customerId: { in: customers.map((c) => c.id) } } });
      await prisma.customer.deleteMany({ where: { id: { in: customers.map((c) => c.id) } } });
    }
  });

  test("Customer Payments: the server filter matches the linked sale's product names, like the on-screen search does", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const tag = uniq();
    const customer = await prisma.customer.create({ data: { name: `[test] Audit Payer ${tag}` } });
    try {
      const sale = await prisma.customerSale.create({ data: { customerId: customer.id, date: new Date("2026-09-01T00:00:00.000Z"), lines: { create: [{ productName: `Ciment-${tag}`, quantity: 1, unitPrice: 1, lineTotal: 1 }] } } });
      const payment = await prisma.customerPayment.create({ data: { customerId: customer.id, saleId: sale.id, date: new Date("2026-09-02T00:00:00.000Z") } });
      const hits = await prisma.customerPayment.findMany({ where: customerPaymentsWhere({ q: `ciment-${tag}` }), select: { id: true } });
      assert.deepEqual(hits.map((p) => p.id), [payment.id]);
    } finally {
      await prisma.customerPayment.deleteMany({ where: { customerId: customer.id } });
      await prisma.customerSale.deleteMany({ where: { customerId: customer.id } });
      await prisma.customer.delete({ where: { id: customer.id } });
    }
  });
});

describe("making search complete never widens authorization", () => {
  test("a branch-restricted user's search only ever returns their own branch's rows, even when another branch matches the term", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const tag = uniq();
    const supplier = await prisma.supplier.create({ data: { name: `[test] Audit Scoped ${tag}` } });
    const [mine, other] = await Promise.all(["mine", "other"].map((n) => prisma.branch.create({ data: { name: `[test] audit-${n} ${tag}`, type: "branch" } })));
    try {
      const date = new Date("2026-09-01T00:00:00.000Z");
      const [rMine] = await Promise.all([mine, other].map((b) => prisma.goodsReceipt.create({ data: { supplierId: supplier.id, branchId: b.id, date } })));
      const restricted: BranchAccess = { allBranches: false, branchIds: [mine.id] };
      const scoped = await prisma.goodsReceipt.findMany({ where: goodsReceivedWhere({ q: tag }, restricted), select: { id: true } });
      assert.deepEqual(scoped.map((r) => r.id), [rMine.id]);
      const none = await prisma.goodsReceipt.findMany({ where: goodsReceivedWhere({ q: tag }, { allBranches: false, branchIds: [] }), select: { id: true } });
      assert.equal(none.length, 0, "no branch assignment = no rows (fails closed)");
      const all = await prisma.goodsReceipt.findMany({ where: goodsReceivedWhere({ q: tag }, { allBranches: true }), select: { id: true } });
      assert.equal(all.length, 2);
    } finally {
      await prisma.goodsReceipt.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.branch.deleteMany({ where: { id: { in: [mine.id, other.id] } } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });

  test("every branch-owned filter spreads branchWhere(access) unconditionally; list actions keep their own permission checks", () => {
    const src = read("lib/listFilters.ts");
    for (const fn of ["dailyReportsWhere", "branchGoodsDispatchesWhere", "supplierPaymentsWhere", "goodsReceivedWhere", "branchGoodsSettlementsWhere"]) {
      const body = src.slice(src.indexOf(`export function ${fn}(`));
      assert.match(body.slice(0, body.indexOf("\n}\n")), /return \{\n(\s+deletedAt: null,\n)?\s+\.\.\.branchWhere\(access\),/, `${fn} must scope by branch first`);
    }
    const actions = read("app/actions.ts");
    for (const [fn, module] of [["getSupplierPurchasesPage", "suppliers"], ["getCustomerSalesPage", "customers"], ["getBranchPaymentsPage", "branches"], ["getDailyReportsPage", "daily-reports"]]) {
      const body = actions.slice(actions.indexOf(`export async function ${fn}(`));
      assert.match(body.slice(0, 400), new RegExp(`requirePermission\\("${module}", "view"\\)`), `${fn} still authorizes server-side`);
    }
  });

  // 2026-09-27 "Remove branch selection" — Supplier Goods Settlement is no longer branch-owned (the
  // settlement is between the supplier and the company; approved goods leave Central Stock, never a
  // branch). It is deliberately EXEMPTED from the bare branchWhere(access) rule above: a settlement
  // with branchId === null must be visible to every authorized supplier-module viewer regardless of
  // their own branch assignment (there is no branch to restrict it to), while a HISTORICAL settlement
  // that still carries a branch (recorded before this change) keeps being scoped to that branch's own
  // assigned viewers — never a bare `{}` that would leak someone else's branch-tagged history.
  test("goodsSettlementsWhere is the ONE documented exception: branchless rows pass for everyone, a branch-tagged (historical) row is still scoped to that branch's own assigned viewers — never unconditionally open", () => {
    const src = read("lib/listFilters.ts");
    const body = src.slice(src.indexOf("export function goodsSettlementsWhere("));
    const fnBody = body.slice(0, body.indexOf("\n}\n"));
    assert.match(fnBody, /\.\.\.branchOrBranchlessWhere\(access\),/, "goodsSettlementsWhere must use the branchless-aware scope, not bare branchWhere or no scope at all");
    const helper = read("lib/branchAccess.ts");
    const helperBody = helper.slice(helper.indexOf("export function branchOrBranchlessWhere("));
    assert.match(helperBody.slice(0, helperBody.indexOf("\n}\n")), /OR: \[\{ branchId: \{ in: access\.branchIds \} \}, \{ branchId: null \}\]/, "a branch-restricted caller still only sees THEIR branch's historical rows, plus every branchless one — never another branch's");
  });
});

describe("wiring: every paginated list sends its filters to the server and sorts deterministically", () => {
  const TABLES: [string, string, string][] = [
    ["components/suppliers/PurchasesTable.tsx", "getSupplierPurchasesPage", "supplierPurchasesWhere(filters)"],
    ["components/suppliers/PaymentsTable.tsx", "getSupplierPaymentsPage", "supplierPaymentsWhere(filters, access)"],
    ["components/suppliers/DeclarerPaymentsTable.tsx", "getDeclarerPaymentsPage", "declarerPaymentsWhere(filters)"],
    ["components/suppliers/GoodsSettlementsTable.tsx", "getGoodsSettlementsPage", "goodsSettlementsWhere(filters, access)"],
    ["components/customers/SalesTable.tsx", "getCustomerSalesPage", "customerSalesWhere(filters)"],
    ["components/customers/CustomerPaymentsTable.tsx", "getCustomerPaymentsPage", "customerPaymentsWhere(filters)"],
    ["components/daily-reports/DailyReportsTable.tsx", "getDailyReportsPage", "dailyReportsWhere(filters, access)"],
    ["components/branches/accounts/BranchDispatchesTable.tsx", "getBranchGoodsDispatchesPage", "branchGoodsDispatchesWhere(filters, access)"],
    ["components/branches/accounts/BranchGoodsSettlementsTable.tsx", "getBranchGoodsSettlementsPage", "branchGoodsSettlementsWhere(filters, access)"],
  ];
  const actions = read("app/actions.ts");

  test("each table passes its active filters into useLoadMore", () => {
    for (const [file] of [...TABLES, ["components/branches/accounts/BranchPaymentsTable.tsx"]]) {
      // PaymentsTable.tsx (2026-09-22) is permanently scoped to ONE SupplierPayment.kind for its
      // whole lifetime — Pay Supplier vs Receive Cash, see its own `kind` prop — so `kind` is
      // ALWAYS part of its filters object, never behind the same "only send filters when one is
      // active" ternary every other table uses below. Without this, a plain "Load more" past page
      // 1 (see useLoadMore's own no-active-filter path) would drop the kind scope entirely and
      // start mixing the other transaction type back in.
      if (file === "components/suppliers/PaymentsTable.tsx") {
        assert.match(read(file), /fetchPage: \w+,\n\s+filters: \{ kind, q: .+ \},/, `${file} must always send its fixed kind to the server`);
        continue;
      }
      assert.match(read(file), /fetchPage: \w+,\n[^\n]*\n\s+filters: .+ \? \{ .+ \} : null,/, `${file} must send filters to the server`);
    }
  });

  test("each list action and its export use the SAME filter builder, and both sort by date then id", () => {
    for (const [, page, call] of TABLES) {
      const body = actions.slice(actions.indexOf(`export async function ${page}(`));
      const fn = body.slice(0, body.indexOf("\n}\n"));
      assert.ok(fn.includes(`where: ${call}`), `${page} must filter with ${call}`);
      assert.match(fn, /\{ id: "desc" \}\]/, `${page} needs a unique final sort key`);
      assert.ok(actions.split(call).length - 1 >= 2, `${call} must be shared with the export/totals action`);
    }
    assert.match(actions, /\.filter\(\(r\) => branchPaymentMatches\(r, filters\)\)/);
    assert.equal(actions.split("branchPaymentMatches(r, filters)").length - 1, 2, "Branch Payments list and export share one predicate");
  });

  test("the first page each list page renders uses the same order its Load more continues with", () => {
    for (const p of ["customers/sales", "customers/payments", "suppliers/purchases", "suppliers/payments", "suppliers/goods-settlement", "branches/accounts/dispatch", "branches/accounts/goods-settlement", "reports-daily"]) {
      const src = read(`app/(app)/${p}/page.tsx`);
      assert.doesNotMatch(src, /orderBy: \{ date: "desc" \}/, `${p} must not sort by date alone`);
    }
  });

  test("useLoadMore only asks the server when rows remain unloaded, and edits apply to whichever list is on screen", () => {
    const src = read("lib/useLoadMore.ts");
    assert.match(src, /const needsServerSearch = !!filterKey && hasMore;/);
    assert.match(src, /fetchPage\(0, filters \?\? undefined\)/);
    assert.match(src, /fetchPage\(serverMatched\.items\.length, filters \?\? undefined\)/);
    assert.match(src, /setMatched\(\(prev\) => \(prev \? \{ \.\.\.prev, items: apply\(prev\.items\) \} : prev\)\);/);
  });
});

describe("product picker completeness and exact-ID pricing (Branch Goods Settlement)", () => {
  test("zero-stock, inactive, never-purchased and duplicate-named products are all present; price follows the ID, not the name", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const tag = uniq();
    const branch = await prisma.branch.create({ data: { name: `[test] audit-picker ${tag}`, type: "branch" } });
    const supplier = await prisma.supplier.create({ data: { name: `[test] audit-picker-supplier ${tag}` } });
    const mk = (name: string, status = "Active", baseCost = 0) => prisma.product.create({ data: { name, unit: "Unit", baseCost, currency: "CDF", status } });
    const twinA = await mk(`[test] Blue Shirt ${tag}`);
    const twinB = await mk(`[test] Blue Shirt ${tag}`);
    const inactive = await mk(`[test] Inactive ${tag}`, "Inactive");
    const never = await mk(`[test] Never Bought ${tag}`, "Active", 640);
    const ids = [twinA.id, twinB.id, inactive.id, never.id];
    try {
      const buy = (productId: string, unitCost: number) => prisma.supplierPurchase.create({ data: { supplierId: supplier.id, currency: "CDF", totalAmount: unitCost, date: new Date("2026-09-21T00:00:00.000Z"), lines: { create: [{ productId, productName: "x", quantity: 1, unitCost, lineTotal: unitCost }] } } });
      for (const c of [100, 150, 125]) await buy(twinA.id, c);
      await buy(twinB.id, 900);
      const rows = await getBranchStockOptions(branch.id);
      for (const id of ids) assert.ok(rows.some((r) => r.productId === id), "every saved product is in the picker");
      assert.equal(rows.filter((r) => r.productId === twinA.id).length, 1, "no duplicate rows for one product");
      assert.equal(rows.find((r) => r.productId === twinA.id)?.lastPurchasePrice, 125, "latest of 100, 150, 125");
      assert.equal(rows.find((r) => r.productId === twinB.id)?.lastPurchasePrice, 900, "same name, different ID, its own price");
      const n = rows.find((r) => r.productId === never.id);
      assert.equal(n?.lastPurchasePrice ?? n?.unitCost, 640, "never purchased -> catalog cost fallback");
      assert.ok(rows.every((r) => ids.includes(r.productId) ? r.available === 0 : true), "present at zero stock; the quantity check stays a separate rule");
    } finally {
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.product.deleteMany({ where: { id: { in: ids } } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });

  test("no product list handed to a picker is filtered by status or stock at the query level", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(__dirname, "..", dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(rel);
        else if (/page\.tsx$/.test(e.name)) {
          for (const m of read(rel).matchAll(/prisma\.product\.findMany\(\{([^\n]*)/g)) if (/where:/.test(m[1])) hits.push(`${rel}: ${m[1].slice(0, 80)}`);
        }
      }
    };
    walk("app/(app)");
    assert.deepEqual(hits, []);
  });
});

describe("global search", () => {
  test("an OLDER exact-name match is not pushed out by newer partial matches, and the search is case-insensitive", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const tag = `zq${uniq()}`;
    const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
    const user = await prisma.user.create({ data: { name: `[test] audit ${tag}`, email: `audit-${tag}@example.invalid`, username: `audit${tag}`, passwordHash: "x", roleId: role.id, allBranches: true } });
    const exact = await prisma.product.create({ data: { name: tag, unit: "Unit", baseCost: 0, currency: "CDF", createdAt: new Date("2001-01-01T00:00:00.000Z") } });
    const newer = await Promise.all(Array.from({ length: 12 }, (_, i) => prisma.product.create({ data: { name: `${tag} variant ${i}`, unit: "Unit", baseCost: 0, currency: "CDF" } })));
    try {
      const results = (await globalSearch(tag.toUpperCase(), user.id, "super_admin")).filter((r) => r.module === "Products");
      assert.ok(results.length <= 8, "still shows at most 8 per module");
      assert.equal(results[0]?.id, exact.id, "the exact match is first, even though 12 newer products also match");
    } finally {
      await prisma.product.deleteMany({ where: { id: { in: [exact.id, ...newer.map((p) => p.id)] } } });
      await prisma.user.delete({ where: { id: user.id } });
    }
  });
});
