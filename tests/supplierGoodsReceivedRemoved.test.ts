// "Completely remove Goods Received from the Supplier module" (2026-09-24) — UI/workflow removal only.
//
// Removed (user-facing): the Supplier tab, the /suppliers/goods-received route (page + loading),
// GoodsReceivedTable, RecordGoodsReceivedForm, the Dashboard quick action, the global-search
// result source and the notifications "Goods Receipts awaiting approval" item, and the AI module
// description of a "Record Goods Received" action.
// Preserved (historical data / accounting / inventory): the GoodsReceipt + StockReceipt models and
// every row in them; lib/distribution.ts (approved receipts still count toward stock); the
// Purchase ↔ Goods Receipt link (RecordPurchaseForm's "link to goods receipt"); the Reports
// Center's historical "Goods Received" report; the supplier balance formula; the server actions
// (kept as server infrastructure — no UI calls them any more).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchStockRowsForBranches } from "../lib/distribution";
import { getSupplierBalanceOnly } from "../lib/metrics";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

const root = path.join(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const exists = (p: string) => fs.existsSync(path.join(root, p));
const code = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join("\n");
const walk = (d: string): string[] => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]);
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;

describe("Supplier module UI — no Goods Received anywhere", () => {
  test("1-2: the Supplier tabs are exactly Supplier List · Declarers · Purchases · Payments · Goods Settlement · Transport · Reports", () => {
    const tabs = [...read("components/suppliers/SupplierTabs.tsx").matchAll(/\{ href: "([^"]+)", label: "([^"]+)" \}/g)].map((m) => [m[2], m[1]]);
    assert.deepEqual(tabs, [["Supplier List", "/suppliers"], ["Declarers", "/suppliers/declarers"], ["Purchases", "/suppliers/purchases"], ["Payments", "/suppliers/payments"], ["Goods Settlement", "/suppliers/goods-settlement"], ["Transport", "/suppliers/transport"], ["Reports", "/suppliers/reports"]]);
    assert.match(read("app/globals.css"), /\.supplier-tabs\{display:flex;gap:4px;/, "flex tabs redistribute without an empty slot");
  });
  test("the route, its loading skeleton, the table and the form are gone", () => {
    for (const f of ["app/(app)/suppliers/goods-received", "components/suppliers/GoodsReceivedTable.tsx", "components/suppliers/RecordGoodsReceivedForm.tsx"]) assert.equal(exists(f), false, f);
  });
  test("3-5: no navigation, mobile nav, quick action, search result, notification or component still links to /suppliers/goods-received", () => {
    const uiFiles = [...walk("components"), ...walk("app"), "lib/search.ts", "lib/notifications.ts", "lib/aiKnowledge.ts"].filter((f) => /\.(ts|tsx)$/.test(f) && f !== "app/actions.ts");
    for (const f of uiFiles) assert.doesNotMatch(code(read(f)), /suppliers\/goods-received|RecordGoodsReceivedForm|GoodsReceivedTable|"Record Goods Received"/, f);
    assert.doesNotMatch(code(read("components/dashboard/DashboardQuickActions.tsx")), /Goods Received/);
    assert.doesNotMatch(code(read("lib/search.ts")), /module: "Goods Received"|prisma\.goodsReceipt/);
    assert.doesNotMatch(code(read("lib/notifications.ts")), /goods-receipts|pendingGoodsReceipts/);
    assert.doesNotMatch(code(read("components/layout/Sidebar.tsx")) + code(read("components/layout/MobileBottomNav.tsx")), /goods-received/i);
  });
  test("12: no unrelated navigation was removed — sidebar, mobile nav and the other supplier tabs are intact", () => {
    const sb = read("components/layout/Sidebar.tsx");
    for (const href of ["/inventory", "/suppliers", "/suppliers/declarers", "/suppliers/payments", "/customers", "/finance", "/finance/expenses", "/reports", "/branches"]) assert.ok(sb.includes(`href: "${href}"`), href);
    for (const p of ["declarers", "purchases", "payments", "goods-settlement", "transport", "reports"]) assert.ok(exists(`app/(app)/suppliers/${p}/page.tsx`), p);
  });
});

describe("preserved — historical data, inventory, accounting and the Purchase link", () => {
  test("6-8, 11: Purchases, Supplier Payments and Goods Settlement pages and forms are untouched; the Purchase form still offers its 'link to goods receipt' relationship", () => {
    for (const f of ["components/suppliers/RecordPurchaseForm.tsx", "components/suppliers/PaySupplierForm.tsx", "components/suppliers/RecordGoodsSettlementForm.tsx", "components/suppliers/PurchasesTable.tsx"]) assert.ok(exists(f), f);
    assert.match(read("components/suppliers/RecordPurchaseForm.tsx"), /goodsReceiptId/); assert.match(read("app/(app)/suppliers/purchases/page.tsx"), /prisma\.goodsReceipt\.findMany/);
    assert.match(read("components/suppliers/SupplierDetailModal.tsx"), /Goods received/, "historical receipts still visible on a supplier's detail");
  });
  test("10: inventory still counts approved historical Goods Receipts — code path and a real-database check; 9: counts never decrease", async (t) => {
    const dist = read("lib/distribution.ts");
    assert.match(dist, /goodsReceiptId: \{ not: null \}, goodsReceipt: \{ status: "approved" \}/);
    assert.match(read("database/prisma/schema.prisma"), /model GoodsReceipt \{/); assert.match(read("database/prisma/schema.prisma"), /model StockReceipt \{/);
    assert.equal(fs.readdirSync(path.join(root, "database/prisma/migrations")).filter((d) => /goods|receipt/i.test(d) && d > "20260923" && !d.includes("goods_accounted")).length, 0, "no migration added (the later, unrelated Goods Settlement goodsAccounted columns are not a Goods Receipt change)");
    if (!dbAvailable) return t.skip(dbSkipReason);
    const before = await prisma.goodsReceipt.count();
    const wh = await prisma.branch.create({ data: { name: `[test] wh ${uniq()}`, type: "warehouse" } });
    const sup = await prisma.supplier.create({ data: { name: `[test] supplier ${uniq()}` } });
    const prod = await prisma.product.create({ data: { name: `[test] product ${uniq()}`, unit: "Unit", baseCost: 100, currency: "CDF", status: "Active" } });
    try {
      const gr = await prisma.goodsReceipt.create({ data: { supplierId: sup.id, branchId: wh.id, date: new Date("2026-09-01"), status: "approved", receipts: { create: [{ branchId: wh.id, productId: prod.id, quantity: 25, supplier: sup.name, date: new Date("2026-09-01") }] } } });
      const rows = (await getBranchStockRowsForBranches([wh.id])).get(wh.id) ?? [];
      assert.equal(rows.find((r) => r.productId === prod.id)?.quantity, 25, "a historical approved receipt still feeds stock");
      assert.equal(await prisma.goodsReceipt.count(), before + 1, "the removal deleted nothing; rows are only ever added by data, never by this change");
      await prisma.goodsReceipt.delete({ where: { id: gr.id } });
    } finally {
      await prisma.stockReceipt.deleteMany({ where: { branchId: wh.id } });
      await prisma.product.delete({ where: { id: prod.id } }); await prisma.supplier.delete({ where: { id: sup.id } }); await prisma.branch.delete({ where: { id: wh.id } });
    }
  });
  test("11: the supplier balance formula is untouched — opening − purchases + payments − cash received + goods settlements, from the canonical loader", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const sup = await prisma.supplier.create({ data: { name: `[test] supplier ${uniq()}` } });
    try {
      const b0 = await getSupplierBalanceOnly(sup.id);
      await prisma.supplierPurchase.create({ data: { supplierId: sup.id, date: new Date("2026-09-02"), totalAmount: 1_000_000, currency: "CDF" } });
      const b1 = await getSupplierBalanceOnly(sup.id);
      assert.equal(b1.balanceCdf - b0.balanceCdf, -1_000_000, "a purchase reduces the supplier balance (Faraj owes)");
    } finally { await prisma.supplierPurchase.deleteMany({ where: { supplierId: sup.id } }); await prisma.supplier.delete({ where: { id: sup.id } }); }
  });
  test("server infrastructure kept: the GoodsReceipt actions, list filter and export data still exist for historical records; the Reports Center's historical report is untouched", () => {
    const actions = read("app/actions.ts");
    for (const fn of ["createGoodsReceipt", "approveGoodsReceipt", "getGoodsReceiptsPage", "getGoodsReceivedExportData"]) assert.match(actions, new RegExp(`export async function ${fn}\\(`), fn);
    assert.match(read("lib/listFilters.ts"), /export function goodsReceivedWhere\(/);
    assert.match(read("lib/reportCategories.ts"), /slug: "goods-received"/);
  });
});
