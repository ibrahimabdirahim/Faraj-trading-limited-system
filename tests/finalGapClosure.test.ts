// "Final gap closure" — Transport report, the narrowed Supplier Purchase duplicate guard, the
// Declarer Stock product-name fix, and the Branch Manager permission decision (left unchanged).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getReportTable, REPORTS, SUPPLIER_REPORT_SLUGS, reportRequiredModule } from "../lib/reports";
import { getDeclarerStockRows } from "../lib/declarers";
import { ROLE_DEFAULTS } from "../lib/permissionTypes";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const actions = read("app/actions.ts");
const reportsSrc = read("lib/reports.ts");
const F = new Date("2000-01-01T00:00:00Z"), T = new Date("2100-01-01T00:00:00Z");

let dbAvailable = false;
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  const url = process.env.DATABASE_URL ?? "";
  dbAvailable = /localhost|127\.0\.0\.1/.test(url) && /test/i.test(url);
});
after(async () => { await prisma.$disconnect(); });

describe("Transport report", () => {
  test("registered like every other supplier-domain report, gated on the same 'suppliers' module as the Transport actions", () => {
    assert.ok(REPORTS.some((r) => r.slug === "transport" && r.title === "Transport Report"));
    assert.ok(SUPPLIER_REPORT_SLUGS.includes("transport"));
    assert.equal(reportRequiredModule("transport"), "suppliers");
    assert.match(reportsSrc, /case "transport": table = await transportTable\(filters\); break;/);
  });

  test("reads the ONE canonical transport source — no second paid/outstanding formula in the report", () => {
    const fn = reportsSrc.slice(reportsSrc.indexOf("async function transportTable("), reportsSrc.indexOf("async function declarerPaymentTable("));
    assert.match(fn, /getTransportPayableRows\(\{ from, to \}\)/);
    assert.doesNotMatch(fn, /prisma\.|amount - |\.payments\.reduce\(\(a, p\) => a \+ p\.amount/);
  });

  test("obligation and payments stay separate: cost / paid / outstanding / status, one row per Transport, payments listed on it", async (t) => {
    if (!dbAvailable) return t.skip("no local test database");
    const supplier = await prisma.supplier.create({ data: { name: `[test] gap transport ${Date.now()}-${Math.random()}` } });
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: new Date("2026-03-01"), totalAmount: 2_850_000, currency: "CDF", invoiceNumber: "INV-GAP" } });
      const cdf = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "[test] Kambale", amount: 100_000, currency: "CDF", date: new Date("2026-03-02") } });
      await prisma.transportPayment.create({ data: { transportId: cdf.id, amount: 40_000, currency: "CDF", date: new Date("2026-03-05"), method: "Mobile Money", referenceNumber: "MM-1" } });
      await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "[test] USD truck", amount: 50, currency: "USD", date: new Date("2026-03-03") } });

      const table = await getReportTable("transport", { from: F, to: T, supplierId: supplier.id });
      const col = (name: string) => table.columns.indexOf(name);
      assert.equal(table.rows.length, 2, "one row per Transport obligation — a payment is never its own row");

      const row = table.rows.find((r) => r[col("Transporter")] === "[test] Kambale")!;
      assert.equal(row[col("Source")], "Purchase");
      assert.match(String(row[col("Source Ref")]), /INV-GAP/);
      assert.equal(row[col("Cost CDF")], 100_000); assert.equal(row[col("Paid CDF")], 40_000); assert.equal(row[col("Outstanding CDF")], 60_000);
      assert.equal(row[col("Cost USD")], 0); assert.equal(row[col("Paid USD")], 0); assert.equal(row[col("Outstanding USD")], 0);
      assert.equal(row[col("Status")], "Partially Paid");
      assert.equal(row[col("Payments")], 1);
      assert.match(String(row[col("Payment History")]), /05 Mar 2026 · .*40,000.* · Mobile Money · MM-1/);

      const usd = table.rows.find((r) => r[col("Transporter")] === "[test] USD truck")!;
      assert.equal(usd[col("Cost USD")], 50); assert.equal(usd[col("Cost CDF")], 0, "USD and CDF are never blended");
      assert.equal(usd[col("Status")], "Unpaid"); assert.equal(usd[col("Payment History")], "—");

      assert.equal(table.totals![col("Cost CDF")], 100_000); assert.equal(table.totals![col("Paid CDF")], 40_000); assert.equal(table.totals![col("Outstanding CDF")], 60_000);
      assert.equal(table.totals![col("Cost USD")], 50); assert.equal(table.totals![col("Outstanding USD")], 50);

      // filters
      assert.equal((await getReportTable("transport", { from: F, to: T, supplierId: supplier.id, currency: "USD" })).rows.length, 1);
      assert.equal((await getReportTable("transport", { from: new Date("2026-03-03T00:00:00Z"), to: new Date("2026-03-04T00:00:00Z"), supplierId: supplier.id })).rows.length, 1, "date range narrows by the transport's own date");
      assert.equal((await getReportTable("transport", { from: F, to: T, supplierId: "no-such-supplier" })).rows.length, 0);

      // the source purchase is untouched, and appears once in its own report
      assert.equal((await prisma.supplierPurchase.findUniqueOrThrow({ where: { id: purchase.id } })).totalAmount, 2_850_000);
      assert.equal((await getReportTable("purchase", { from: F, to: T, supplierId: supplier.id })).rows.length, 1);
    } finally {
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: supplier.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });
});

describe("Supplier Purchase duplicate guard — blocks re-submissions, not look-alike purchases", () => {
  const fn = actions.slice(actions.indexOf("export async function createSupplierPurchase("), actions.indexOf("export type SupplierPurchaseUpdateInput"));
  const fp = actions.slice(actions.indexOf("function purchaseFingerprint("), actions.indexOf("export async function createSupplierPurchase("));

  test("still narrows candidates by supplier/date/total/currency inside the submit window, under the same advisory lock", () => {
    assert.match(fn, /withAdvisoryLock\(LOCK\.CREATE_DEDUP, input\.supplierId/);
    assert.match(fn, /where: \{ supplierId: input\.supplierId, date: parseBusinessDate\(input\.date\), totalAmount: input\.totalAmount, currency: input\.currency \|\| "CDF", createdAt: \{ gte: recentSubmitWindow\(\) \} \}/);
    assert.match(fn, /DUPLICATE_SUBMIT_ERROR/);
  });

  test("…but only rejects when invoice number AND product lines are identical too", () => {
    assert.match(fn, /if \(candidates\.some\(\(c\) => purchaseFingerprint\(c\) === incoming\)\) throw new RejectedError\(DUPLICATE_SUBMIT_ERROR\);/);
    assert.match(fp, /l\.productId \?\? ""\}~\$\{l\.productName\.trim\(\)\.toLowerCase\(\)\}~\$\{l\.quantity\}~\$\{l\.unitCost\}/);
    assert.match(fp, /\.sort\(\)\.join\("\|"\)/, "line order must not matter");
    assert.match(fp, /p\.invoiceNumber\.trim\(\)/);
  });

  test("the fingerprint separates the audit's own example, and matches a true re-submission", () => {
    // Same logic as purchaseFingerprint (not exportable from a "use server" file) — kept in step
    // with it by the source assertions above.
    const fingerprint = (p: { invoiceNumber: string; lines: { productId?: string | null; productName: string; quantity: number; unitCost: number }[] }) =>
      `${p.invoiceNumber.trim()}###${p.lines.map((l) => `${l.productId ?? ""}~${l.productName.trim().toLowerCase()}~${l.quantity}~${l.unitCost}`).sort().join("|")}`;
    const a = { invoiceNumber: "", lines: [{ productId: "p1", productName: "AFRICA", quantity: 100, unitCost: 10_000 }] };
    const b = { invoiceNumber: "", lines: [{ productId: "p2", productName: "SAME", quantity: 100, unitCost: 10_000 }] }; // same supplier/date/total/currency
    assert.notEqual(fingerprint(a), fingerprint(b), "different products -> two legitimate purchases");
    assert.equal(fingerprint(a), fingerprint({ invoiceNumber: " ", lines: [{ productId: "p1", productName: "africa ", quantity: 100, unitCost: 10_000 }] }), "a re-submission is identical");
    const two = [{ productId: "p1", productName: "A", quantity: 1, unitCost: 5 }, { productId: "p2", productName: "B", quantity: 2, unitCost: 7 }];
    assert.equal(fingerprint({ invoiceNumber: "X", lines: two }), fingerprint({ invoiceNumber: "X", lines: [...two].reverse() }), "line order is irrelevant");
    assert.notEqual(fingerprint({ invoiceNumber: "INV-1", lines: [] }), fingerprint({ invoiceNumber: "INV-2", lines: [] }), "amount-only purchases differ by invoice number");
  });

  test("no other creator's duplicate guard was loosened", () => {
    for (const name of ["createSupplierPayment", "createBranchPayment", "createBranchGoodsDispatch", "createDeclarerPayment", "createTransport", "createTransportPayment", "createGoodsReceipt", "createDeclarerDispatch"]) {
      const start = actions.indexOf(`export async function ${name}(`);
      assert.ok(start > 0, name);
      assert.match(actions.slice(start, start + 4500), /DUPLICATE_SUBMIT_ERROR/, name);
    }
  });
});

describe("Declarer Stock — a product held only through dispatches still shows its name", () => {
  test("two different over-dispatched products are two distinctly named rows, not two identical '—' rows", async (t) => {
    if (!dbAvailable) return t.skip("no local test database");
    const tag = `[test] gap declarer ${Date.now()}-${Math.random()}`;
    const declarer = await prisma.declarer.create({ data: { name: tag } });
    const driver = await prisma.driver.create({ data: { name: tag, driverNo: "" } });
    const p1 = await prisma.product.create({ data: { name: `${tag} ONE`, unit: "Unit", status: "Active" } });
    const p2 = await prisma.product.create({ data: { name: `${tag} TWO`, unit: "Unit", status: "Active" } });
    try {
      await prisma.declarerDispatch.create({ data: { declarerId: declarer.id, driverId: driver.id, date: new Date("2026-03-01"), status: "approved", locked: true, lines: { create: [{ productId: p1.id, quantity: 10, unitCost: 0, currency: "CDF" }, { productId: p2.id, quantity: 20, unitCost: 0, currency: "CDF" }] } } });
      const rows = await getDeclarerStockRows(declarer.id);
      assert.deepEqual(rows.map((r) => r.productName).sort(), [`${tag} ONE`, `${tag} TWO`]);
      assert.deepEqual(rows.map((r) => r.quantity).sort((a, b) => a - b), [-20, -10], "quantities are untouched by the label fix");
    } finally {
      await prisma.declarerDispatchLine.deleteMany({ where: { dispatch: { declarerId: declarer.id } } });
      await prisma.declarerDispatch.deleteMany({ where: { declarerId: declarer.id } });
      await prisma.product.deleteMany({ where: { id: { in: [p1.id, p2.id] } } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
      await prisma.driver.delete({ where: { id: driver.id } });
    }
  });
});

describe("Branch Manager permission — deliberately unchanged", () => {
  test("Branch Managers can create Daily Reports but hold only branches:view — dispatching stays a head-office action", () => {
    assert.ok(ROLE_DEFAULTS.branch_manager["daily-reports"]?.includes("create"));
    assert.deepEqual([...(ROLE_DEFAULTS.branch_manager.branches ?? [])], ["view"]);
  });

  test("Daily Report Step 2 has no authorization of its own — it mirrors the canonical action's gate (requireBranchDispatchRecorder: branches:create OR daily-reports:create, then own branch)", () => {
    // 2026-09-23 "Branch Manager Daily Report — Stock In step": daily-reports:create joined the gate so
    // the Branch Manager's Step 2 is the real Goods Dispatched form; ROLE_DEFAULTS.branch_manager.branches
    // is still ["view"] (asserted above).
    const ctx = actions.slice(actions.indexOf("export async function getDailyReportDispatchFormContext("), actions.indexOf("export async function confirmBranchGoodsDispatchReceipt("));
    assert.match(ctx, /requirePermission\("daily-reports", "create"\)/);
    const create = actions.slice(actions.indexOf("export async function createBranchGoodsDispatch("), actions.indexOf("function branchGoodsDispatchSnapshot"));
    assert.match(create, /requireBranchDispatchRecorder\("create"\)/);
    // Code only — the wizard's own comments legitimately NAME the action it delegates to.
    const wizardCode = read("components/daily-reports/ReportWizard.tsx").split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*)/.test(l)).join("\n");
    assert.doesNotMatch(wizardCode, /createBranchGoodsDispatch/);
  });
});

// "Final production verification" §2 — requirement A (view + confirm receipt) is a pre-existing,
// authorized workflow whose only UI entry point was lost when Step 2 became the dispatch form.
describe("Branch Manager receipt confirmation — restored without any new permission or transaction", () => {
  const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*)/.test(l)).join("\n");
  const confirmUi = code("components/daily-reports/DispatchReceiptConfirm.tsx");
  const wizard = code("components/daily-reports/ReportWizard.tsx");

  test("Step 2 shows the confirm list ONLY to users who cannot dispatch; everyone else still gets the one canonical form", () => {
    assert.match(wizard, /!dispatchContext\.canDispatch \? \(\s*<DispatchReceiptConfirm key=\{dispatchKey\} branchId=\{branchId\} date=\{date\}/);
    assert.match(wizard, /<RecordBranchDispatchForm\s/);
  });

  test("the confirm UI can only read dispatches and acknowledge receipt — it imports no creating/paying action", () => {
    assert.match(confirmUi, /import \{ getPendingDispatchesForBranchDate, confirmBranchGoodsDispatchReceipt, type StockReceiptDispatchRow \} from "@\/app\/actions";/);
    assert.doesNotMatch(confirmUi, /create[A-Z]\w+\(|update[A-Z]\w+\(|BranchPayment|StockReceipt\b.*create/);
  });

  test("the action is gated on daily-reports:create + own branch, and the write only flips receivedAt/receivedById", () => {
    const action = actions.slice(actions.indexOf("export async function confirmBranchGoodsDispatchReceipt("), actions.indexOf("export async function approveReport("));
    assert.match(action, /requirePermission\("daily-reports", "create"\)/);
    assert.match(action, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, branchId\)/);
    const lib = read("lib/distribution.ts");
    const fn = lib.slice(lib.indexOf("export async function confirmDispatchesReceived("));
    assert.match(fn, /data: \{ receivedAt: new Date\(\), receivedById: userId \}/);
    assert.doesNotMatch(code("lib/distribution.ts").slice(code("lib/distribution.ts").indexOf("export async function confirmDispatchesReceived(")), /\.create\(|\.createMany\(|stockMovement\.|branchPayment\./);
  });

  test("a real confirmation changes nothing but the acknowledgement flag", async (t) => {
    if (!dbAvailable) return t.skip("no local test database");
    const { confirmDispatchesReceived } = await import("../lib/distribution");
    const tag = `[test] gap receipt ${Date.now()}-${Math.random()}`;
    const branch = await prisma.branch.create({ data: { name: tag } });
    const user = await prisma.user.findFirstOrThrow({ where: { active: true } });
    const d = await prisma.branchGoodsDispatch.create({ data: { branchId: branch.id, date: new Date("2026-03-01"), currency: "CDF", totalValue: 1000, status: "approved", lines: { create: [{ productName: "x", quantity: 1, unitPrice: 1000, lineTotal: 1000 }] } } });
    try {
      const before = { movements: await prisma.stockMovement.count(), receipts: await prisma.stockReceipt.count(), payments: await prisma.branchPayment.count(), dispatches: await prisma.branchGoodsDispatch.count({ where: { branchId: branch.id } }) };
      await confirmDispatchesReceived([d.id], user.id);
      await confirmDispatchesReceived([d.id], user.id); // a second click is a no-op
      const after = await prisma.branchGoodsDispatch.findUniqueOrThrow({ where: { id: d.id } });
      assert.ok(after.receivedAt); assert.equal(after.receivedById, user.id);
      assert.equal(after.totalValue, 1000); assert.equal(after.status, "approved");
      assert.equal(await prisma.branchGoodsDispatch.count({ where: { branchId: branch.id } }), before.dispatches);
      assert.equal(await prisma.branchPayment.count({ where: { branchId: branch.id } }), 0);
      assert.equal(await prisma.stockMovement.count({ where: { dispatchId: d.id } }), 0, "confirmation never writes a stock movement");
      assert.equal(await prisma.stockReceipt.count({ where: { branchId: branch.id } }), 0, "…nor a stock receipt");
    } finally {
      await prisma.branchGoodsDispatchLine.deleteMany({ where: { dispatchId: d.id } });
      await prisma.branchGoodsDispatch.delete({ where: { id: d.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });
});

// The Transport section is hidden unless the form is handed `canRecordTransport`. The Inventory
// page's "Declarer Dispatch" button was once missed, so the section never appeared there.
describe("Transport section is wired into EVERY place its forms are opened", () => {
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const sources = ["app", "components"].flatMap((d) => walk(path.join(__dirname, "..", d))).filter((f) => f.endsWith(".tsx"));
  for (const form of ["DeclarerDispatchForm", "RecordPurchaseForm"]) {
    test(`every <${form}> usage passes canRecordTransport`, () => {
      const missing: string[] = [];
      for (const f of sources) {
        const src = fs.readFileSync(f, "utf8");
        for (const m of src.matchAll(new RegExp(`<${form}\\b[\\s\\S]*?/>`, "g"))) if (!/canRecordTransport=/.test(m[0])) missing.push(path.relative(path.join(__dirname, ".."), f));
      }
      assert.deepEqual(missing, []);
    });
  }
});
