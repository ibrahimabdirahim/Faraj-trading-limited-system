// Regression tests for the 2026-09-20 "Standardize 'Head Office Warehouse' Display Name" ticket.
// See lib/format.ts's warehouseDisplayName for the one centralized transform every user-facing
// surface goes through.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { warehouseDisplayName, CENTRAL_STOCK_DISPLAY_NAME } from "../lib/format";
import { getProductTransactionHistoryPage } from "../lib/distribution";
import { globalSearch } from "../lib/search";
import { searchModuleKnowledge } from "../lib/aiKnowledge";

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

async function makeUser(name: string, roleKey: string) {
  const role = await prisma.role.upsert({ where: { key: roleKey }, update: {}, create: { key: roleKey, name: roleKey } });
  const uniq = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  return prisma.user.create({ data: { name: `[test] ${name} ${uniq}`, email: `test-${uniq}@example.invalid`, username: `test${uniq}`, passwordHash: "x", roleId: role.id, allBranches: true } });
}
async function makeBranch(name: string, type: "branch" | "warehouse" = "branch") {
  return prisma.branch.create({ data: { name: `[test] ${name} ${Date.now()}-${Math.random()}`, type } });
}
async function cleanup(ids: { branchId?: string; userId?: string }) {
  if (ids.branchId) await prisma.branch.delete({ where: { id: ids.branchId } });
  if (ids.userId) await prisma.user.delete({ where: { id: ids.userId } });
}

describe("warehouseDisplayName — the one centralized transform (pure unit tests)", () => {
  test("type === 'warehouse' always displays as Central Stock, regardless of the real stored name", () => {
    assert.equal(warehouseDisplayName("Head Office Warehouse", "warehouse"), "Central Stock");
    assert.equal(warehouseDisplayName("Anything At All", "warehouse"), "Central Stock", "keyed off type, never the name string");
  });

  test("any other branch type retains its original name exactly", () => {
    assert.equal(warehouseDisplayName("Luilu 1", "branch"), "Luilu 1");
    assert.equal(warehouseDisplayName("Head Office Warehouse", "branch"), "Head Office Warehouse", "a hypothetical regular branch literally named that string is still just a branch — type wins, never a substring match");
  });

  test("when type is omitted (no stable identifier available), falls back to matching the known internal literal name", () => {
    assert.equal(warehouseDisplayName("Head Office Warehouse"), CENTRAL_STOCK_DISPLAY_NAME);
    assert.equal(warehouseDisplayName("Luilu 1"), "Luilu 1");
  });

  test("null/undefined/empty name passes through unchanged", () => {
    assert.equal(warehouseDisplayName(null), "");
    assert.equal(warehouseDisplayName(undefined), "");
    assert.equal(warehouseDisplayName(""), "");
  });
});

describe("Product Transaction History — historical StockMovement snapshots still resolve to Central Stock", () => {
  test("a dispatch-type movement's fromName snapshot ('Head Office Warehouse', taken at creation time) displays as 'Central Stock → <branch>' without rewriting the stored row", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-history");
    const product = await prisma.product.create({ data: { name: `[test] history-product ${Date.now()}`, currency: "CDF", baseCost: 0 } });
    try {
      const movement = await prisma.stockMovement.create({
        data: {
          branchId: branch.id, productId: product.id, type: "dispatch", quantity: -10,
          // The EXACT real historical snapshot shape branchDispatchStockMovementData produces —
          // this string is never rewritten (historical records must remain intact).
          fromName: "Head Office Warehouse", toName: branch.name, date: new Date("2026-02-15"),
        },
      });
      const { items } = await getProductTransactionHistoryPage(product.id, 0, 50);
      const row = items.find((r) => r.id === movement.id);
      assert.ok(row, "the movement must still appear in history");
      assert.equal(row!.reference, `Central Stock → ${branch.name}`, "the display-layer must resolve the historical snapshot to Central Stock without touching the stored fromName");
      const reloaded = await prisma.stockMovement.findUniqueOrThrow({ where: { id: movement.id } });
      assert.equal(reloaded.fromName, "Head Office Warehouse", "the stored historical value itself must never be rewritten");
    } finally {
      await prisma.stockMovement.deleteMany({ where: { productId: product.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await cleanup({ branchId: branch.id });
    }
  });
});

describe("Global Search — Central Stock is discoverable without renaming the underlying branch", () => {
  test("searching 'Central Stock' finds the warehouse-type branch even though its stored name doesn't contain those words", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const warehouse = await makeBranch("Head Office Warehouse", "warehouse");
    const user = await makeUser("search-admin", "super_admin");
    try {
      const results = await globalSearch("Central Stock", user.id, "super_admin");
      const hit = results.find((r) => r.module === "Branches" && r.id === warehouse.id);
      assert.ok(hit, "the warehouse must be discoverable by its business-facing display name");
      assert.equal(hit!.title, "Central Stock", "the result's own title must never show the raw internal name");
    } finally {
      await cleanup({ userId: user.id, branchId: warehouse.id });
    }
  });

  test("a real branch is unaffected — still found by its own actual name, never relabeled", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("Luilu 1");
    const user = await makeUser("search-admin2", "super_admin");
    try {
      const results = await globalSearch(branch.name, user.id, "super_admin");
      const hit = results.find((r) => r.module === "Branches" && r.id === branch.id);
      assert.ok(hit);
      assert.equal(hit!.title, branch.name);
    } finally {
      await cleanup({ userId: user.id, branchId: branch.id });
    }
  });
});

describe("Faraj AI — Central Stock terminology in the knowledge base", () => {
  test("asking about 'Central Stock' resolves to the warehouse-stock module, whose display name is now 'Central Stock'", () => {
    const matches = searchModuleKnowledge("what is the value of central stock?");
    const hit = matches.find((m) => m.key === "warehouse-stock");
    assert.ok(hit, "must still resolve via the 'central stock' alias");
    assert.equal(hit!.name, "Central Stock", "the module's own display name fed into the AI's prompt must say Central Stock, not Warehouse Stock");
  });

  test("the older 'warehouse' phrasing still resolves to the same entry (no duplicate/second module)", () => {
    const matches = searchModuleKnowledge("how much stock do we have in the warehouse?");
    const hit = matches.find((m) => m.key === "warehouse-stock");
    assert.ok(hit);
  });
});

describe("Source inspection — the fix is wired into every required surface, none reachable by brittle string matching alone", () => {
  const read = (rel: string) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

  test("getBranchGoodsDispatchesPage and its export counterpart both apply warehouseDisplayName", () => {
    const src = read("app/actions.ts");
    const pageStart = src.indexOf("export async function getBranchGoodsDispatchesPage");
    const exportStart = src.indexOf("export async function getBranchGoodsDispatchesExportData");
    assert.match(src.slice(pageStart, pageStart + 1200), /warehouseDisplayName\(d\.warehouse\.name, d\.warehouse\.type\)/);
    assert.match(src.slice(exportStart, exportStart + 3000), /warehouseDisplayName\(d\.warehouse\.name, d\.warehouse\.type\)/);
  });

  test("no component does its own ad hoc string comparison against the internal literal name", () => {
    const offenders: string[] = [];
    function walk(dir: string) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === ".next") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        if (!/\.(ts|tsx)$/.test(entry.name) || full.includes(`${path.sep}tests${path.sep}`) || full.endsWith("lib/format.ts")) continue;
        const src = fs.readFileSync(full, "utf8");
        if (/===\s*"Head Office Warehouse"/.test(src)) offenders.push(full);
      }
    }
    walk(path.join(__dirname, ".."));
    assert.deepEqual(offenders, [], "every check must go through warehouseDisplayName — never a scattered ad hoc comparison");
  });
});
