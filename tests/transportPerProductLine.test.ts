// Regression tests for "transport must be per product/line" (2026-09-21).
//
// Each Purchase / Declarer Dispatch line carries its own transportCost. The money owed is still ONE
// Transport row per source (lineAllocated) equal to the sum of the lines — kept in sync by
// syncLineTransport inside the source's own save transaction — so TransportPayment, the Transport
// payable report and Available Cash read exactly what they always read.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { syncLineTransport, lineTransportTotal, validateLineTransport, carryOverLineTransport, transportInCurrency, LineTransportError } from "../lib/lineTransport";
import { getTransportPayableRows } from "../lib/transport";
import { convertOneWay } from "../lib/currencySettlementMath";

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
// Strips `//` comments before a "this markup is gone" check — a comment is allowed to explain
// WHY something was removed (and so may legitimately still say its old name in prose); only the
// live code must not.
const code = (p: string) => read(p).replace(/^\s*\/\/.*$/gm, "");
const DATE = new Date("2026-09-21T00:00:00.000Z");
const META = { transporterName: "Kambale Transport", currency: "CDF" };
type LineSpec = { name: string; qty: number; price: number; transport: number };
const ABC: LineSpec[] = [
  { name: "AFRICA", qty: 400, price: 14652, transport: 1000 },
  { name: "FROMA", qty: 300, price: 51840, transport: 1400 },
  { name: "JIMBO", qty: 500, price: 1905, transport: 700 },
];

async function makeUser() {
  const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
  const u = uniq();
  return prisma.user.create({ data: { name: `[test] transport ${u}`, email: `transport-${u}@example.invalid`, username: `transport${u}`, passwordHash: "x", roleId: role.id, allBranches: true } });
}

// Saves a purchase's lines + syncs its transport exactly the way updateSupplierPurchase does:
// replace the lines, then syncLineTransport, in one transaction.
async function savePurchaseLines(purchaseId: string, lines: LineSpec[], userId: string, meta = META) {
  return prisma.$transaction(async (tx) => {
    await tx.supplierPurchaseLine.deleteMany({ where: { purchaseId } });
    await tx.supplierPurchaseLine.createMany({ data: lines.map((l) => ({ purchaseId, productName: l.name, quantity: l.qty, unitCost: l.price, lineTotal: l.qty * l.price, transportCost: l.transport })) });
    return syncLineTransport(tx, { purchaseId }, lineTransportTotal(lines.map((l) => ({ transportCost: l.transport }))), meta, DATE, userId);
  });
}

async function withPurchase(fn: (ctx: { purchaseId: string; userId: string; supplierId: string }) => Promise<void>) {
  const supplier = await prisma.supplier.create({ data: { name: `[test] transport-supplier ${uniq()}` } });
  const user = await makeUser();
  const purchase = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: DATE, totalAmount: 123456, currency: "CDF" } });
  try {
    await fn({ purchaseId: purchase.id, userId: user.id, supplierId: supplier.id });
  } finally {
    await prisma.transport.deleteMany({ where: { purchaseId: purchase.id } });
    await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
    await prisma.supplier.delete({ where: { id: supplier.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
}

describe("purchase: one obligation = the sum of the product lines", () => {
  test("1/2/5/6/11: A=1000, B=1400, C=700 -> exactly ONE Transport of 3100; each line keeps its own value after reload; the purchase total is untouched", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withPurchase(async ({ purchaseId, userId }) => {
      const res = await savePurchaseLines(purchaseId, ABC, userId);
      assert.deepEqual(res, { action: "created", transporterName: "Kambale Transport", amount: 3100, currency: "CDF" });
      const transports = await prisma.transport.findMany({ where: { purchaseId } });
      assert.equal(transports.length, 1, "never one obligation per line");
      assert.equal(transports[0].amount, 3100);
      assert.equal(transports[0].lineAllocated, true);

      const reloaded = await prisma.supplierPurchase.findUniqueOrThrow({ where: { id: purchaseId }, include: { lines: true } });
      assert.deepEqual(Object.fromEntries(reloaded.lines.map((l) => [l.productName, l.transportCost])), { AFRICA: 1000, FROMA: 1400, JIMBO: 700 });
      assert.equal(reloaded.totalAmount, 123456, "transport is never added into the amount owed to the supplier");
      assert.deepEqual(reloaded.lines.map((l) => l.lineTotal).sort(), ABC.map((l) => l.qty * l.price).sort(), "lineTotal stays qty × price");

      // Saving again with nothing changed must not create a second obligation.
      assert.equal(await savePurchaseLines(purchaseId, ABC, userId), null);
      assert.equal(await prisma.transport.count({ where: { purchaseId } }), 1);
    });
  });

  test("3: editing one line (A 1000 -> 1200) moves the total 3100 -> 3300 on the SAME row; B and C are unchanged", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withPurchase(async ({ purchaseId, userId }) => {
      await savePurchaseLines(purchaseId, ABC, userId);
      const before = await prisma.transport.findFirstOrThrow({ where: { purchaseId } });
      await savePurchaseLines(purchaseId, ABC.map((l) => (l.name === "AFRICA" ? { ...l, transport: 1200 } : l)), userId);
      const after = await prisma.transport.findMany({ where: { purchaseId } });
      assert.equal(after.length, 1);
      assert.equal(after[0].id, before.id, "updated in place, so its payments stay attached");
      assert.equal(after[0].amount, 3300);
      const lines = await prisma.supplierPurchaseLine.findMany({ where: { purchaseId } });
      assert.deepEqual(Object.fromEntries(lines.map((l) => [l.productName, l.transportCost])), { AFRICA: 1200, FROMA: 1400, JIMBO: 700 });
    });
  });

  test("4: deleting line B removes its allocation -> 1700, nothing orphaned", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withPurchase(async ({ purchaseId, userId }) => {
      await savePurchaseLines(purchaseId, ABC, userId);
      await savePurchaseLines(purchaseId, ABC.filter((l) => l.name !== "FROMA"), userId);
      assert.equal((await prisma.transport.findFirstOrThrow({ where: { purchaseId } })).amount, 1700);
      const sum = await prisma.supplierPurchaseLine.aggregate({ where: { purchaseId }, _sum: { transportCost: true } });
      assert.equal(sum._sum.transportCost, 1700, "lines and obligation always agree");
    });
  });

  test("clearing every line's transport removes the obligation (when nothing was paid)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withPurchase(async ({ purchaseId, userId }) => {
      await savePurchaseLines(purchaseId, ABC, userId);
      const res = await savePurchaseLines(purchaseId, ABC.map((l) => ({ ...l, transport: 0 })), userId);
      assert.equal(res?.action, "removed");
      assert.equal(await prisma.transport.count({ where: { purchaseId } }), 0);
    });
  });

  test("a standalone Transport (truck icon / recorded before per-line transport) is never touched or absorbed", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withPurchase(async ({ purchaseId, userId }) => {
      const standalone = await prisma.transport.create({ data: { purchaseId, transporterName: "Old global", amount: 5000, currency: "CDF", date: DATE } });
      await savePurchaseLines(purchaseId, ABC, userId);
      const rows = await prisma.transport.findMany({ where: { purchaseId }, orderBy: { amount: "asc" } });
      assert.deepEqual(rows.map((r) => [r.amount, r.lineAllocated]), [[3100, true], [5000, false]]);
      await savePurchaseLines(purchaseId, ABC.map((l) => ({ ...l, transport: 0 })), userId);
      assert.deepEqual((await prisma.transport.findMany({ where: { purchaseId } })).map((r) => r.id), [standalone.id]);
    });
  });
});

describe("10/12/13: payments and the Transport report use the summed obligation — once", () => {
  test("3100 owed: pay 2000 -> 1100 outstanding (partial); pay 1100 -> 0 (paid); one report row", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withPurchase(async ({ purchaseId, userId }) => {
      await savePurchaseLines(purchaseId, ABC, userId);
      const transport = await prisma.transport.findFirstOrThrow({ where: { purchaseId } });
      const rowFor = async () => (await getTransportPayableRows()).filter((r) => r.sourceId === purchaseId);

      let rows = await rowFor();
      assert.equal(rows.length, 1, "one report row per purchase, not one per product");
      assert.deepEqual([rows[0].amount, rows[0].paid, rows[0].outstanding], [3100, 0, 3100]);

      await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 2000, currency: "CDF", date: DATE } });
      rows = await rowFor();
      assert.deepEqual([rows[0].paid, rows[0].outstanding], [2000, 1100]);

      await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 1100, currency: "CDF", date: DATE } });
      rows = await rowFor();
      assert.deepEqual([rows[0].paid, rows[0].outstanding], [3100, 0]);
      const fullyPaidStatus = rows[0].status;

      // Raising a line keeps the payments and re-opens the balance.
      await savePurchaseLines(purchaseId, ABC.map((l) => (l.name === "JIMBO" ? { ...l, transport: 900 } : l)), userId);
      rows = await rowFor();
      assert.deepEqual([rows[0].amount, rows[0].paid, rows[0].outstanding], [3300, 3100, 200]);
      assert.notEqual(rows[0].status, fullyPaidStatus);
    });
  });

  test("the lines can never total less than what was already paid, nor switch currency after a payment", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withPurchase(async ({ purchaseId, userId }) => {
      await savePurchaseLines(purchaseId, ABC, userId);
      const transport = await prisma.transport.findFirstOrThrow({ where: { purchaseId } });
      await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 2000, currency: "CDF", date: DATE } });

      await assert.rejects(savePurchaseLines(purchaseId, ABC.filter((l) => l.name === "AFRICA"), userId), LineTransportError);
      await assert.rejects(savePurchaseLines(purchaseId, ABC.map((l) => ({ ...l, transport: 0 })), userId), LineTransportError);
      await assert.rejects(savePurchaseLines(purchaseId, ABC, userId, { ...META, currency: "USD" }), LineTransportError);

      // The rejected saves rolled back completely — lines AND obligation still agree.
      const sum = await prisma.supplierPurchaseLine.aggregate({ where: { purchaseId }, _sum: { transportCost: true } });
      assert.equal(sum._sum.transportCost, 3100);
      assert.equal((await prisma.transport.findUniqueOrThrow({ where: { id: transport.id } })).amount, 3100);
    });
  });
});

describe("7: Declarer Dispatch uses the same single-obligation rule", () => {
  test("dispatch lines 1000 + 1400 + 700 -> one Transport of 3100 linked to the dispatch; values reload per line", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const tag = uniq();
    const declarer = await prisma.declarer.create({ data: { name: `[test] transport-declarer ${tag}` } });
    const user = await makeUser();
    const products = await Promise.all(ABC.map((l) => prisma.product.create({ data: { name: `[test] ${l.name} ${tag}`, unit: "Unit", baseCost: 0, currency: "CDF" } })));
    const dispatch = await prisma.declarerDispatch.create({ data: { status: "approved", locked: true, declarerId: declarer.id, date: DATE } });
    try {
      await prisma.$transaction(async (tx) => {
        await tx.declarerDispatchLine.createMany({ data: ABC.map((l, i) => ({ dispatchId: dispatch.id, productId: products[i].id, quantity: l.qty, unitCost: l.price, currency: "CDF", transportCost: l.transport })) });
        await syncLineTransport(tx, { dispatchId: dispatch.id }, lineTransportTotal(ABC.map((l) => ({ transportCost: l.transport }))), META, DATE, user.id);
      });
      const transports = await prisma.transport.findMany({ where: { dispatchId: dispatch.id } });
      assert.deepEqual(transports.map((x) => [x.amount, x.lineAllocated, x.purchaseId]), [[3100, true, null]]);
      const lines = await prisma.declarerDispatchLine.findMany({ where: { dispatchId: dispatch.id }, orderBy: { transportCost: "asc" } });
      assert.deepEqual(lines.map((l) => l.transportCost), [700, 1000, 1400]);
      assert.deepEqual(lines.map((l) => l.unitCost).sort(), ABC.map((l) => l.price).sort(), "unit cost is never altered by transport");
      const row = (await getTransportPayableRows()).filter((r) => r.sourceId === dispatch.id);
      assert.equal(row.length, 1);
      assert.equal(row[0].sourceType, "dispatch");
    } finally {
      await prisma.transport.deleteMany({ where: { dispatchId: dispatch.id } });
      await prisma.declarerDispatch.delete({ where: { id: dispatch.id } });
      await prisma.product.deleteMany({ where: { id: { in: products.map((p) => p.id) } } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
  });
});

describe("8/9: Value = the line's existing value + that line's own transport, converted only through the canonical rate logic", () => {
  test("same currency: transport is added as-is; line values sum to the table total", () => {
    // The app's Price is a UNIT price, so a line's existing value is qty × price.
    const values = ABC.map((l) => l.qty * l.price + (transportInCurrency(l.transport, "CDF", "CDF", null) ?? NaN));
    assert.deepEqual(values, [400 * 14652 + 1000, 300 * 51840 + 1400, 500 * 1905 + 700]);
    const goods = ABC.reduce((a, l) => a + l.qty * l.price, 0);
    assert.equal(values.reduce((a, v) => a + v, 0), goods + 3100);
    // With quantity 1 this is exactly the reference sheet: 14,652 + 1,000 = 15,652, etc.
    assert.deepEqual(ABC.map((l) => l.price + l.transport), [15652, 53240, 2605]);
    assert.equal(ABC.reduce((a, l) => a + l.price + l.transport, 0), 71497);
  });

  test("different currency: converted with convertOneWay and the form's own rate; no rate -> null, never a guess", () => {
    assert.equal(transportInCurrency(2850, "CDF", "USD", 2850), convertOneWay(2850, "CDF", 2850));
    assert.equal(transportInCurrency(1, "USD", "CDF", 2850), convertOneWay(1, "USD", 2850));
    assert.equal(transportInCurrency(1000, "CDF", "USD", null), null);
    assert.equal(transportInCurrency(0, "CDF", "USD", null), 0, "no transport needs no rate");
    const lib = read("lib/lineTransport.ts");
    assert.doesNotMatch(lib.replace(/round2 = \(n: number\) => Math\.round\(n \* 100\) \/ 100;/, ""), /[*/] ?\d{3,}/, "no hardcoded exchange rate");
  });

  test("validation + totals helpers", () => {
    assert.equal(lineTransportTotal([{ transportCost: 1000 }, { transportCost: 1400 }, { transportCost: 700 }, {}]), 3100);
    assert.equal(validateLineTransport([{ transportCost: -1 }]), "Transport can't be negative.");
    assert.equal(validateLineTransport([{ transportCost: 5 }], { transporterName: "", currency: "EUR" }), "Transport currency must be CDF or USD.");
    assert.equal(validateLineTransport([{ transportCost: 0 }, {}], META), null);
  });

  test("a user who can't record transport keeps every saved allocation (matched by product), never zeroes it", () => {
    const existing = [{ productId: "a", transportCost: 1000 }, { productId: "b", transportCost: 1400 }, { productId: null, productName: "Free Text", transportCost: 50 }];
    const next = [{ productId: "b", quantity: 9 }, { productId: null, productName: " free text ", quantity: 1 }, { productId: "new", quantity: 1 }];
    assert.deepEqual(carryOverLineTransport(existing, next).map((l) => l.transportCost), [1400, 50, 0]);
  });
});

describe("wiring", () => {
  const purchaseForm = read("components/suppliers/RecordPurchaseForm.tsx");
  const dispatchForm = read("components/suppliers/DeclarerDispatchForm.tsx");
  const table = read("components/suppliers/TransactionProductLines.tsx");
  const section = read("components/suppliers/TransportSection.tsx");
  const actions = read("app/actions.ts");

  test("no global transport COST input exists; TransportSection itself no longer renders Transporter/Transport currency inputs at all (2026-09-22 — removed from both forms, now managed only via the dedicated Transport workflow)", () => {
    assert.doesNotMatch(section, /amount: string|draft\.amount|Transport cost/);
    const sectionCode = code("components/suppliers/TransportSection.tsx");
    assert.doesNotMatch(sectionCode, /Transporter \(optional\)/, "the Transporter input was removed from the Purchase/Declarer Dispatch forms");
    assert.doesNotMatch(sectionCode, /Transport currency/, "the Transport currency SELECT was removed");
    assert.doesNotMatch(sectionCode, /<input|<select/, "no editable input remains in this component at all");
    assert.match(section, /export default function TransportSection\(\{ existing = \[\] \}: \{ existing\?: ExistingTransport\[\] \}\)/, "the component no longer takes draft/onChange — it has nothing left to edit");
  });

  test("the identity (transporterName + currency) still exists as PLAIN STATE in both forms — only the picker UI was removed, not the underlying data the line-allocated Transport record is saved with", () => {
    assert.match(purchaseForm, /const \[transportDraft, setTransportDraft\] = useState<TransportDraft>\(transportDraftFrom\(purchase\?\.transports, purchase\?\.currency \?\? "CDF"\)\);/);
    assert.match(dispatchForm, /const \[transportDraft, setTransportDraft\] = useState<TransportDraft>\(transportDraftFrom\(dispatch\?\.transports, "CDF"\)\);/);
    assert.match(purchaseForm, /<TransportSection existing=\{purchase\?\.transports\} \/>/, "TransportSection is no longer handed draft/onChange — there is nothing left in it to control");
    assert.match(dispatchForm, /<TransportSection existing=\{dispatch\?\.transports\} \/>/);
  });

  test("Purchase: Transport is an editable column of the products table (PER UNIT since 2026-09-25), bound to each line's own state", () => {
    assert.match(purchaseForm, /transportMode=\{canRecordTransport \? "editable" : "hidden"\}/);
    assert.match(table, /value=\{l\.transportPerUnit \?\? ""\} onChange=\{\(e\) => updateLine\(i, \{ transportPerUnit: e\.target\.value \}\)\}/);
    assert.match(table, /\{showTransport && <td className="num">\{money\(transportTotal, tCurrency\)\}<\/td>\}/, "footer total is derived, never typed");
    assert.match(purchaseForm, /transportPerUnit: canRecordTransport \? parseNum\(l\.transportPerUnit \?\? ""\) : undefined/, "the payload sends per-unit only");
    assert.match(purchaseForm, /transportPerUnit: l\.transportCost \? String\(lineTransportPerUnit\(l\.transportCost, l\.quantity\)\) : ""/, "saved LINE amounts reload as per-unit figures");
  });

  test("Dispatch: same — a per-line input (PER UNIT since 2026-09-25, the server multiplies by quantity), a derived footer total, reloaded on edit, products picker untouched", () => {
    assert.match(dispatchForm, /value=\{l\.transportPerUnit\} onChange=\{\(e\) => updateLine\(i, \{ transportPerUnit: e\.target\.value \}\)\}/);
    assert.match(dispatchForm, /\{canRecordTransport && <td className="num">\{money\(transportTotal, tCur\)\}<\/td>\}/);
    assert.match(dispatchForm, /transportPerUnit: perUnitOf\(l\.transportCost, l\.quantity\)/, "saved LINE amounts reload as per-unit figures");
    assert.match(dispatchForm, /transportPerUnit: canRecordTransport \? parseNum\(l\.transportPerUnit\) : undefined/, "the payload sends per-unit only — never a client-computed total");
    assert.match(dispatchForm, /\(rows \?\? \[\]\)\.filter\(\(r\) => r\.available > 0 \|\| r\.productId === l\.productId\)/);
    assert.match(dispatchForm, /const exceedingLine = \(l: Line\): StockOption \| null => \{/);
  });

  test("form order: header rows -> products table (with Transport) -> amount/notes; Dispatch: driver -> dates -> declarer -> products -> reference", () => {
    const order = (src: string, markers: string[]) => markers.reduce((prev, m) => { const i = src.indexOf(m, prev); assert.ok(i >= 0, `"${m}" out of order`); return i; }, 0);
    order(purchaseForm, ["Purchase date</label>", "Invoice number</label>", "<TransactionProductLines", "Amount (Supplier)</label>", "Invoice image (optional)", ">Notes</label>"]);
    // 2026-10-06 lined-table redesign: the two captions are now real headings / labels ("Driver Details",
    // "Amount (Supplier)", upper-cased by CSS) instead of hand-capitalised divs — same fields, same order.
    order(dispatchForm, ["<h4>Driver Details</h4>", ">Driver / Transporter</label>", ">Phone No.</label>", ">Dispatch Date</label>", ">Declarer</label>", "Products &amp; quantity", "Reference (optional)", ">Notes</label>"]);
  });

  test("line transport never enters the supplier amount, line totals or stock cost", () => {
    const totalsFn = table.slice(table.indexOf("export function transactionLineTotals("), table.indexOf("\n}\n", table.indexOf("export function transactionLineTotals(")));
    assert.doesNotMatch(totalsFn, /transport/i);
    assert.match(actions, /transportCost: input\.transport \? l\.transportCost \|\| 0 : 0, lineTotal: calculateLineTotal\(l\.quantity, l\.unitCost\)/);
    for (const f of ["lib/stockCosting.ts", "lib/metrics.ts"]) assert.doesNotMatch(read(f), /transportCost/, f);
  });

  test("recording line transport still needs the suppliers:create permission, on all four save paths", () => {
    assert.equal(actions.split(`if (input.transport && !(await hasPermission(user.id, "suppliers", "create")))`).length - 1, 3);
    const create = actions.slice(actions.indexOf("export async function createSupplierPurchase("));
    assert.match(create.slice(0, 300), /requirePermission\("suppliers", "create"\)/);
  });

  test("14: product search is untouched — the purchase table still uses the full product list through ProductQuickEntry", () => {
    assert.match(table, /<ProductQuickEntry\s+products=\{products\}/);
    // 2026-10-17: the page now builds its list through getPurchaseProductOptions (lib/distribution.ts) —
    // still the FULL catalogue (`prisma.product.findMany({ orderBy: { name: "asc" } … })` inside it), plus each
    // product's last eligible purchase price for the Purchase form's autofill.
    assert.match(read("app/(app)/suppliers/purchases/page.tsx"), /getPurchaseProductOptions\(\),/);
    const dist = read("lib/distribution.ts");
    assert.match(dist.slice(dist.indexOf("export async function getPurchaseProductOptions")), /^\s*prisma\.product\.findMany\(\{ orderBy: \{ name: "asc" \}, select: \{ id: true, name: true, unit: true, barcode: true \} \}\),/m);
  });
});
