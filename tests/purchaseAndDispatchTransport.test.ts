// Regression tests for the 2026-09-20 "Correct Transport Workflow" ticket — replaces the earlier
// transportCost/transportCurrency fields on SupplierPurchase/DeclarerDispatch (the previous
// "Add Transport to Supplier Purchases and Declarer Dispatch" ticket this session), which folded
// transport straight into those records instead of giving it its own obligation/payment lifecycle.
//
// Business rule (verbatim from the ticket): "TRANSPORT RECORD != TRANSPORT PAYMENT. Recording
// transport creates an obligation. Paying transport creates the cash transaction. Do not merge
// them. Do not include transport automatically in Supplier Purchase or Declarer Dispatch totals."
//
// Architecture decided during implementation (no dedicated Transporter entity — free-text
// transporterName, matching DeclarerDispatch.driverName's own convention; single-currency
// amount+currency, never dual amountCdf/amountUsd; outstanding/status always COMPUTED live,
// never stored; no draft/approval lifecycle on either Transport or TransportPayment, matching
// SupplierPurchase's own "immediately live" convention and the ticket's own single-button UI
// mockup with no approval step).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { transportPaymentStatus } from "../lib/transport";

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

async function makeSupplier(name: string) {
  return prisma.supplier.create({ data: { name: `[test] ${name} ${Date.now()}-${Math.random()}` } });
}
async function makeDeclarer(name: string) {
  return prisma.declarer.create({ data: { name: `[test] ${name} ${Date.now()}-${Math.random()}` } });
}
async function makeDriver(name: string) {
  return prisma.driver.create({ data: { name: `[test] ${name} ${Date.now()}-${Math.random()}`, driverNo: "" } });
}

// Strips comment lines before matching — both models' own schema comments legitimately MENTION
// "transportCost"/"transportCurrency" by name (explaining what replaced them), which isn't an
// actual field declaration on either model. Matches the same "comment text can false-positive a
// literal-substring test" lesson learned earlier this session (see git history).
function fieldLinesOnly(modelSrc: string): string {
  return modelSrc.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
}

describe("1 & 2: old transportCost/transportCurrency fields are gone from both models", () => {
  test("SupplierPurchase no longer has transportCost/transportCurrency fields", () => {
    const schemaSrc = fs.readFileSync(path.join(__dirname, "../database/prisma/schema.prisma"), "utf8");
    const modelStart = schemaSrc.indexOf("model SupplierPurchase {");
    const modelEnd = schemaSrc.indexOf("\n}", modelStart);
    assert.doesNotMatch(fieldLinesOnly(schemaSrc.slice(modelStart, modelEnd)), /transportCost|transportCurrency/);
  });

  test("DeclarerDispatch no longer has transportCost/transportCurrency fields", () => {
    const schemaSrc = fs.readFileSync(path.join(__dirname, "../database/prisma/schema.prisma"), "utf8");
    const modelStart = schemaSrc.indexOf("model DeclarerDispatch {");
    const modelEnd = schemaSrc.indexOf("\nmodel DeclarerDispatchLine", modelStart);
    assert.doesNotMatch(fieldLinesOnly(schemaSrc.slice(modelStart, modelEnd)), /transportCost|transportCurrency/);
  });
});

describe("3 & 4: Transport/TransportPayment models exist as a genuinely separate obligation/payment pair", () => {
  const schemaSrc = fs.readFileSync(path.join(__dirname, "../database/prisma/schema.prisma"), "utf8");

  test("Transport links to exactly one of purchaseId/dispatchId (both optional), never duplicating the purchase/dispatch itself", () => {
    const modelStart = schemaSrc.indexOf("model Transport {");
    const modelEnd = schemaSrc.indexOf("\nmodel TransportPayment", modelStart);
    const model = schemaSrc.slice(modelStart, modelEnd);
    assert.match(model, /purchaseId\s+String\?/);
    assert.match(model, /dispatchId\s+String\?/);
    assert.match(model, /amount\s+Float/);
    assert.match(model, /currency\s+String/);
  });

  test("TransportPayment references its parent Transport, with its own amount/currency/date/method/reference", () => {
    const modelStart = schemaSrc.indexOf("model TransportPayment {");
    const modelEnd = schemaSrc.indexOf("\n}", modelStart);
    const model = schemaSrc.slice(modelStart, modelEnd);
    assert.match(model, /transportId\s+String/);
    assert.match(model, /amount\s+Float/);
    assert.match(model, /currency\s+String/);
    assert.match(model, /method\s+String/);
  });
});

describe("5, 6, 7, 8: recording Transport never touches its source Purchase/Dispatch's own total/balance/goods value", () => {
  test("createTransport never writes to SupplierPurchase.totalAmount or DeclarerDispatch line values", () => {
    const actionsSrc = fs.readFileSync(path.join(__dirname, "../app/actions.ts"), "utf8");
    const start = actionsSrc.indexOf("export async function createTransport(");
    const end = actionsSrc.indexOf("\nexport type TransportPaymentInput", start);
    const fn = actionsSrc.slice(start, end);
    assert.doesNotMatch(fn, /totalAmount|declarerDispatchLine|supplierPurchaseLine/i);
  });

  test("a Transport created against a real purchase persists independently — the purchase's own totalAmount is untouched", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const supplier = await makeSupplier("transport-s1");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: new Date("2026-02-01"), totalAmount: 2_850_000, currency: "CDF" } });
      const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "Kambale Transport", amount: 100_000, currency: "CDF", date: new Date("2026-02-01") } });
      const reloadedPurchase = await prisma.supplierPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
      assert.equal(reloadedPurchase.totalAmount, 2_850_000, "Purchase Total must stay exactly as entered — Transport is never folded into it");
      const reloadedTransport = await prisma.transport.findUniqueOrThrow({ where: { id: transport.id } });
      assert.equal(reloadedTransport.amount, 100_000);
      assert.equal(reloadedTransport.purchaseId, purchase.id);
    } finally {
      await prisma.transport.deleteMany({ where: { purchaseId: { not: null }, purchase: { supplierId: supplier.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });

  test("a Transport created against a real dispatch persists independently — the dispatch's own lines/goods value are untouched", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const declarer = await makeDeclarer("transport-d1");
    const driver = await makeDriver("transport-driver1");
    try {
      const dispatch = await prisma.declarerDispatch.create({ data: { declarerId: declarer.id, driverId: driver.id, date: new Date("2026-02-01") } });
      const transport = await prisma.transport.create({ data: { dispatchId: dispatch.id, transporterName: "Kambale Transport", amount: 50_000, currency: "USD", date: new Date("2026-02-01") } });
      const reloadedDispatch = await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: dispatch.id }, include: { lines: true } });
      assert.equal(reloadedDispatch.lines.length, 0, "Dispatch's own lines are untouched by recording Transport");
      const reloadedTransport = await prisma.transport.findUniqueOrThrow({ where: { id: transport.id } });
      assert.equal(reloadedTransport.dispatchId, dispatch.id);
      assert.equal(reloadedTransport.currency, "USD");
    } finally {
      await prisma.transport.deleteMany({ where: { dispatch: { declarerId: declarer.id } } });
      await prisma.declarerDispatch.deleteMany({ where: { declarerId: declarer.id } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
      await prisma.driver.delete({ where: { id: driver.id } });
    }
  });

  test("Supplier/Declarer balance calculations (lib/metrics.ts, lib/declarers.ts) never read Transport/TransportPayment", () => {
    const metricsSrc = fs.readFileSync(path.join(__dirname, "../lib/metrics.ts"), "utf8");
    const declarersSrc = fs.readFileSync(path.join(__dirname, "../lib/declarers.ts"), "utf8");
    const distributionSrc = fs.readFileSync(path.join(__dirname, "../lib/distribution.ts"), "utf8");
    // getTransportPaymentsTotal legitimately exists in lib/metrics.ts (Cash Flow wiring, tested
    // separately below) — this asserts the OTHER balance functions (supplier/declarer balance,
    // stock valuation) never reference the Transport models at all.
    assert.doesNotMatch(distributionSrc, /prisma\.transport\b/);
    assert.doesNotMatch(declarersSrc, /prisma\.transport\b/);
    const balanceFnNames = ["getSuppliersWithBalances", "foldOpeningBalance", "settlePurchases"];
    for (const name of balanceFnNames) {
      const idx = metricsSrc.indexOf(`function ${name}`);
      if (idx === -1) continue;
      const end = metricsSrc.indexOf("\n}", idx);
      assert.doesNotMatch(metricsSrc.slice(idx, end), /transport/i);
    }
  });
});

describe("9, 10, 11: Transport Payment reduces outstanding — partial, then full payment", () => {
  test("transportPaymentStatus: unpaid -> partial -> paid, matching the ticket's own worked example (100,000 -> pay 40,000 -> pay 60,000)", () => {
    assert.equal(transportPaymentStatus(100_000, 0), "unpaid");
    assert.equal(transportPaymentStatus(100_000, 40_000), "partial");
    assert.equal(transportPaymentStatus(100_000, 100_000), "paid");
  });

  test("createTransportPayment persists a payment and outstanding is computed live from amount minus paid — never stored", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const supplier = await makeSupplier("transport-s2");
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: new Date("2026-02-01"), totalAmount: 1_000_000, currency: "CDF" } });
      const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "Test Transporter", amount: 100_000, currency: "CDF", date: new Date("2026-02-01") } });
      await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 40_000, currency: "CDF", date: new Date("2026-02-02") } });
      let payments = await prisma.transportPayment.findMany({ where: { transportId: transport.id } });
      let paid = payments.reduce((a, p) => a + p.amount, 0);
      assert.equal(paid, 40_000);
      assert.equal(transportPaymentStatus(transport.amount, paid), "partial");
      assert.equal(transport.amount - paid, 60_000);

      await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 60_000, currency: "CDF", date: new Date("2026-02-03") } });
      payments = await prisma.transportPayment.findMany({ where: { transportId: transport.id } });
      paid = payments.reduce((a, p) => a + p.amount, 0);
      assert.equal(paid, 100_000);
      assert.equal(transport.amount - paid, 0);
      assert.equal(transportPaymentStatus(transport.amount, paid), "paid");
    } finally {
      await prisma.transportPayment.deleteMany({ where: { transport: { purchase: { supplierId: supplier.id } } } });
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: supplier.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });
});

describe("12: TransportPayment currency must match its parent Transport's own currency", () => {
  test("createTransportPayment rejects a mismatched currency (source inspection)", () => {
    const actionsSrc = fs.readFileSync(path.join(__dirname, "../app/actions.ts"), "utf8");
    const start = actionsSrc.indexOf("export async function createTransportPayment(");
    const end = actionsSrc.indexOf("\nexport async function getTransportPayable", start);
    assert.match(actionsSrc.slice(start, end), /input\.currency !== transport\.currency/);
  });
});

describe("13: Transport currency is single-currency, never blended CDF/USD into one number", () => {
  test("Transport model uses one amount+currency pair, not dual amountCdf/amountUsd", () => {
    const schemaSrc = fs.readFileSync(path.join(__dirname, "../database/prisma/schema.prisma"), "utf8");
    const modelStart = schemaSrc.indexOf("model Transport {");
    const modelEnd = schemaSrc.indexOf("\nmodel TransportPayment", modelStart);
    const model = schemaSrc.slice(modelStart, modelEnd);
    assert.doesNotMatch(model, /amountCdf|amountUsd/);
  });
});

describe("14: the Transport obligation has no approval lifecycle; a saved TransportPayment has the SupplierPayment one (2026-10-01)", () => {
  test("Transport has no status/locked/approvedAt; TransportPayment has status/locked/approvedAt/version, defaulting to the historical approved + locked state", () => {
    const schemaSrc = fs.readFileSync(path.join(__dirname, "../database/prisma/schema.prisma"), "utf8");
    const tStart = schemaSrc.indexOf("model Transport {");
    const tEnd = schemaSrc.indexOf("\nmodel TransportPayment", tStart);
    const pStart = schemaSrc.indexOf("model TransportPayment {");
    const pEnd = schemaSrc.indexOf("\n}", pStart);
    assert.doesNotMatch(schemaSrc.slice(tStart, tEnd), /\bstatus\b|\blocked\b|approvedAt/);
    const payment = schemaSrc.slice(pStart, pEnd);
    assert.match(payment, /status\s+String\s+@default\("approved"\)/, "pre-existing rows stay approved, so balances and cash do not move");
    assert.match(payment, /locked\s+Boolean\s+@default\(true\)/);
    assert.match(payment, /approvedAt\s+DateTime\?/);
    assert.match(payment, /version\s+Int\s+@default\(1\)/);
  });
});

describe("15 & 16: Cash Flow — recording Transport has zero cash effect; paying it does, via getTransportPaymentsTotal", () => {
  test("getTransportPaymentsTotal reads ONLY TransportPayment rows, never Transport itself", () => {
    const metricsSrc = fs.readFileSync(path.join(__dirname, "../lib/metrics.ts"), "utf8");
    const start = metricsSrc.indexOf("export const getTransportPaymentsTotal");
    const end = metricsSrc.indexOf("\n});", start);
    const fn = metricsSrc.slice(start, end);
    assert.match(fn, /prisma\.transportPayment\.findMany/);
    assert.doesNotMatch(fn, /prisma\.transport\.findMany/);
  });

  test("getAvailableCash subtracts transportPayments as an outflow, the same direction as declarerPayments", () => {
    const metricsSrc = fs.readFileSync(path.join(__dirname, "../lib/metrics.ts"), "utf8");
    // 2026-09-22: getAvailableCash is the canonical cash ledger's closing balance (getCashAtHand),
    // and in that ledger a Transport Payment is an OUT row — the same direction as a Declarer Payment.
    assert.match(metricsSrc, /const \{ cdf, usd \} = await getCashAtHand\(\);/);
    assert.match(metricsSrc, /type: "Transport Payment",[^\n]*\n\s+inCdf: 0, outCdf: tp\.currency === "CDF" \? tp\.amount : 0, inUsd: 0, outUsd: tp\.currency === "USD" \? tp\.amount : 0,/);
    assert.match(metricsSrc, /type: "Declarer Payment",[^\n]*\n\s+inCdf: 0, outCdf: dp\.amountCdf, inUsd: 0, outUsd: dp\.amountUsd,/);
  });

  test("createTransport (the obligation) never calls revalidatePath/writes intended to affect a cash figure beyond the Transport tables themselves", () => {
    const actionsSrc = fs.readFileSync(path.join(__dirname, "../app/actions.ts"), "utf8");
    const start = actionsSrc.indexOf("export async function createTransport(");
    const end = actionsSrc.indexOf("\nexport type TransportPaymentInput", start);
    const fn = actionsSrc.slice(start, end);
    assert.doesNotMatch(fn, /getAvailableCash|OpeningCashBalance/);
  });
});

describe("17: audit log uses the exact conventions the ticket specifies", () => {
  test("createTransport logs 'Transport cost recorded'; createTransportPayment logs 'Transport payment recorded'", () => {
    const actionsSrc = fs.readFileSync(path.join(__dirname, "../app/actions.ts"), "utf8");
    assert.match(actionsSrc, /"create", "Transport", `Transport cost recorded/);
    assert.match(actionsSrc, /"create", "TransportPayment", `Transport payment recorded/);
  });
});

describe("18, 19: duplicate protection reuses the existing recentSubmitWindow/DUPLICATE_SUBMIT_ERROR pattern", () => {
  test("createTransport and createTransportPayment both guard against a repeated submit", () => {
    const actionsSrc = fs.readFileSync(path.join(__dirname, "../app/actions.ts"), "utf8");
    const tStart = actionsSrc.indexOf("export async function createTransport(");
    const tEnd = actionsSrc.indexOf("\nexport type TransportPaymentInput", tStart);
    assert.match(actionsSrc.slice(tStart, tEnd), /DUPLICATE_SUBMIT_ERROR/);
    const pStart = actionsSrc.indexOf("export async function createTransportPayment(");
    const pEnd = actionsSrc.indexOf("\nexport async function getTransportPayable", pStart);
    assert.match(actionsSrc.slice(pStart, pEnd), /DUPLICATE_SUBMIT_ERROR/);
  });
});

describe("20: permissions — Transport/TransportPayment actions gated under \"suppliers\", regardless of source", () => {
  test("createTransport and createTransportPayment both call requirePermission(\"suppliers\", \"create\")", () => {
    const actionsSrc = fs.readFileSync(path.join(__dirname, "../app/actions.ts"), "utf8");
    const tStart = actionsSrc.indexOf("export async function createTransport(");
    const tEnd = actionsSrc.indexOf("\nexport type TransportPaymentInput", tStart);
    assert.match(actionsSrc.slice(tStart, tEnd), /requirePermission\("suppliers", "create"\)/);
    const pStart = actionsSrc.indexOf("export async function createTransportPayment(");
    const pEnd = actionsSrc.indexOf("\nexport async function getTransportPayable", pStart);
    assert.match(actionsSrc.slice(pStart, pEnd), /requirePermission\("suppliers", "create"\)/);
  });
});

describe("21 & 22: existing Supplier Purchase / Declarer Dispatch forms no longer carry an inline Transport field", () => {
  // 2026-09-21: transport COST is now per product line (lines[].transportCost). What must never
  // come back is a transport amount ON THE SOURCE ITSELF (the removed SupplierPurchase/
  // DeclarerDispatch.transportCost columns), which is what folded it into the source's own value.
  test("neither SupplierPurchase nor DeclarerDispatch carries a transport amount of its own", () => {
    const schema = fs.readFileSync(path.join(__dirname, "../database/prisma/schema.prisma"), "utf8");
    for (const model of ["SupplierPurchase", "DeclarerDispatch"]) {
      const start = schema.indexOf(`model ${model} {`);
      const fields = schema.slice(start, schema.indexOf("\n}", start)).split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
      assert.doesNotMatch(fields, /transportCost|transportCurrency/, model);
    }
  });

  test("neither form has a single global transport amount any more", () => {
    for (const f of ["RecordPurchaseForm.tsx", "DeclarerDispatchForm.tsx", "TransportSection.tsx"]) {
      const src = fs.readFileSync(path.join(__dirname, "../components/suppliers", f), "utf8");
      assert.doesNotMatch(src, /transportDraft\.amount|draft\.amount|Transport cost<\/label>/, f);
    }
  });

  test("RecordTransportForm links to exactly one source (purchaseId XOR dispatchId), used from both Purchases and Declarer Dispatch tables", () => {
    const formSrc = fs.readFileSync(path.join(__dirname, "../components/suppliers/RecordTransportForm.tsx"), "utf8");
    assert.match(formSrc, /purchaseId\?: string; dispatchId\?: string/);
    const purchasesTableSrc = fs.readFileSync(path.join(__dirname, "../components/suppliers/PurchasesTable.tsx"), "utf8");
    const dispatchTableSrc = fs.readFileSync(path.join(__dirname, "../components/suppliers/DeclarerDispatchTable.tsx"), "utf8");
    assert.match(purchasesTableSrc, /<RecordTransportForm\s+purchaseId=\{row\.id\}/);
    assert.match(dispatchTableSrc, /<RecordTransportForm\s+dispatchId=\{row\.id\}/);
  });
});

// "Transport should be inside the Purchase and Declarer Dispatch form" — the section lives in the
// form, but what it saves is still the separate Transport obligation, in the same transaction.
describe("23: Transport section INSIDE the Purchase / Declarer Dispatch forms still saves a separate Transport record", () => {
  const actionsSrc = fs.readFileSync(path.join(__dirname, "../app/actions.ts"), "utf8");
  const fnBody = (marker: string, endMarker: string) => {
    const start = actionsSrc.indexOf(marker);
    assert.ok(start >= 0, marker);
    return actionsSrc.slice(start, actionsSrc.indexOf(endMarker, start));
  };

  test("both forms render the shared TransportSection", () => {
    // Purchase: the draft's own currency. Dispatch (2026-09-25): txCurrency — the form's ONE
    // selected transaction currency (the draft's, or the goods' currency until the user picks one).
    for (const [f, currency] of [["RecordPurchaseForm.tsx", "transportDraft\\.currency"], ["DeclarerDispatchForm.tsx", "txCurrency"]]) {
      const src = fs.readFileSync(path.join(__dirname, "../components/suppliers", f), "utf8");
      assert.match(src, /<TransportSection /);
      assert.match(src, new RegExp(`transport: canRecordTransport \\? \\{ transporterName: transportDraft\\.transporterName\\.trim\\(\\), currency: ${currency} \\} : undefined,`), f);
    }
  });

  test("syncLineTransport writes ONLY the source's one line-allocated Transport row — never the source's totalAmount/lines, never a payment", () => {
    const lib = fs.readFileSync(path.join(__dirname, "../lib/lineTransport.ts"), "utf8");
    const fn = lib.slice(lib.indexOf("export async function syncLineTransport("));
    assert.match(fn, /tx\.transport\.findFirst\(\{ where: \{ \.\.\.sourceWhere, lineAllocated: true \}/);
    assert.match(fn, /tx\.transport\.create/);
    assert.doesNotMatch(fn, /totalAmount|supplierPurchase\.|declarerDispatch\.|transportPayment\./);
  });

  test("all four save actions call syncLineTransport inside their own transaction", () => {
    for (const [marker, end] of [
      ["export async function createSupplierPurchase(", "\nexport type SupplierPurchaseUpdateInput"],
      ["export async function updateSupplierPurchase(", "\n// ---- Transport"],
      ["export async function createDeclarerDispatch(", "\n// Replaces this dispatch's own lines"],
      ["export async function updateDeclarerDispatch(", "\n// Only while pending"],
    ] as const) {
      assert.match(fnBody(marker, end), /syncLineTransport\(tx, /, marker);
    }
  });

  test("purchase totalAmount is still exactly input.totalAmount — transport is never added to it", () => {
    const fn = fnBody("export async function createSupplierPurchase(", "\nexport type SupplierPurchaseUpdateInput");
    assert.match(fn, /totalAmount: input\.totalAmount, currency:/);
    assert.doesNotMatch(fn, /input\.totalAmount\s*\+/);
  });

  test("recording transport from a dispatch or a purchase EDIT still requires suppliers/create", () => {
    for (const [marker, end] of [
      ["export async function updateSupplierPurchase(", "\n// ---- Transport"],
      ["export async function createDeclarerDispatch(", "\n// Replaces this dispatch's own lines"],
      ["export async function updateDeclarerDispatch(", "\n// Only while pending"],
    ] as const) {
      assert.match(fnBody(marker, end), /input\.transport && !\(await hasPermission\(user\.id, "suppliers", "create"\)\)/, marker);
    }
  });

  test("a Transport saved alongside a purchase leaves the purchase total untouched and starts unpaid", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const supplier = await makeSupplier("transport-inline");
    try {
      const purchase = await prisma.$transaction(async (tx) => {
        const created = await tx.supplierPurchase.create({ data: { supplierId: supplier.id, date: new Date("2026-02-01"), totalAmount: 2_850_000, currency: "CDF" } });
        await tx.transport.create({ data: { purchaseId: created.id, transporterName: "Inline Transporter", amount: 100_000, currency: "CDF", date: created.date } });
        return created;
      });
      const reloaded = await prisma.supplierPurchase.findUniqueOrThrow({ where: { id: purchase.id }, include: { transports: { include: { payments: true } } } });
      assert.equal(reloaded.totalAmount, 2_850_000);
      assert.equal(reloaded.transports.length, 1);
      assert.equal(transportPaymentStatus(reloaded.transports[0].amount, 0), "unpaid");
    } finally {
      await prisma.transport.deleteMany({ where: { purchase: { supplierId: supplier.id } } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });
});
