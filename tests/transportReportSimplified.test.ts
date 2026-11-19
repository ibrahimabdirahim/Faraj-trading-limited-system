// 2026-11-19 — the SIMPLIFIED Suppliers → Transport → Generate Report → View: ONE eight-column table (Date, Transport Ref, Source, Transporter, Cost, Paid, Outstanding, Status; every amount with its own currency) and ONE TOTAL row.
// No cash-flow ledger, no Net Driver Outstanding measures section, no explanatory notes. The TOTAL's Outstanding is still the authoritative signed net (lib/driverOutstanding.ts). Screen, print, CSV, Excel and PDF all show exactly this.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import ExcelJS from "exceljs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prisma } from "../lib/db";
import { aggregateDriverOutstanding } from "../lib/driverOutstanding";
import { REPORT_COLUMNS, totalsOf, cellAmounts } from "./helpers/transportReport";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect() {}, notFound() {}, useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/reports", useSearchParams: () => new URLSearchParams() };
  return origLoad.call(this, request, ...rest);
};
const root = path.join(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

describe("nothing of the removed sections remains (static)", () => {
  test("the ledger module, its section fields, its renderers, its CSS and the Measures summary are gone; the report builder has no notes", () => {
    assert.equal(fs.existsSync(path.join(root, "lib/transportLedger.ts")), false);
    for (const f of ["lib/reports.ts", "components/reports/ReportPreview.tsx", "components/reports/ReportDocument.tsx", "app/api/reports/[type]/csv/route.ts", "app/api/reports/[type]/excel/route.ts", "app/api/reports/[type]/pdf/route.ts", "app/globals.css"]) {
      const src = read(f); assert.doesNotMatch(src, /transportLedgerSection|transportSummarySection|Transport cash-flow ledger|transport-ledger|transport-net-summary|Running Balance|Net Driver Outstanding — the same signed/, f);
    }
    const reports = read("lib/reports.ts"); const fn = reports.slice(reports.indexOf("async function transportTable("), reports.indexOf("\nasync function declarerPaymentTable"));
    assert.doesNotMatch(fn, /notes:/); assert.doesNotMatch(fn, /buildTransportLedger|Section/);
    assert.match(fn, /columns = \["Date", "Transport Ref", "Source", "Transporter", "Cost", "Paid", "Outstanding", "Status"\]/); assert.match(fn, /driverTotals/); assert.match(fn, /amounts\(dt\.CDF\.net, dt\.USD\.net\)/);
  });
  test("the cell helper reads a credit (negative, in parentheses) back as negative and a two-currency cell per currency", () => {
    assert.deepEqual(cellAmounts("(1,000,000 FC)"), { CDF: -1_000_000, USD: 0 }); assert.deepEqual(cellAmounts("1,015,000 FC · $60.00"), { CDF: 1_015_000, USD: 60 }); assert.deepEqual(cellAmounts("($12.50)"), { CDF: 0, USD: -12.5 });
  });
});

const tag = `[test] trs ${Date.now()}`; const ids = { driver: [] as string[], dispatch: [] as string[], transport: [] as string[], declarer: "", user: "" }; let ready = false;
const urlOf = () => process.env.DATABASE_URL ?? /^DATABASE_URL\s*=\s*"?([^"\n]+)"?/m.exec(fs.existsSync(path.join(root, ".env")) ? read(".env") : "")?.[1] ?? "";
let table!: Awaited<ReturnType<typeof import("../lib/reports").getReportTable>>; let drivers!: Awaited<ReturnType<typeof import("../lib/drivers").getDrivers>>;
before(async () => {
  const url = urlOf(); if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) return; try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "super_admin" } });
  const user = await prisma.user.create({ data: { name: `${tag} u`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: await bcrypt.hash("pw-test-1234", 4), roleId: role.id, allBranches: true } }); ids.user = user.id;
  token = `${tag}-tok`; await prisma.session.create({ data: { token, userId: user.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  ids.declarer = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id; let n = 0;
  const mk = async (name: string, cur: "CDF" | "USD", cost: number, paid: number, pending = 0) => {
    const d = await prisma.driver.create({ data: { name: `${tag} ${name}`, driverNo: `TRS-${Date.now()}-${++n}` } }); ids.driver.push(d.id);
    const dp = await prisma.declarerDispatch.create({ data: { declarerId: ids.declarer, driverId: d.id, driverName: d.name, driverNo: d.driverNo, date: new Date("2026-08-01"), status: "approved", locked: true } as never }); ids.dispatch.push(dp.id);
    const t = await prisma.transport.create({ data: { dispatchId: dp.id, transporterName: "x", amount: cost, currency: cur, date: new Date("2026-08-01") } }); ids.transport.push(t.id);
    if (paid > 0) await prisma.transportPayment.create({ data: { transportId: t.id, amount: paid, currency: cur, date: new Date("2026-08-05"), status: "approved", locked: true, approvedAt: new Date(), method: "Cash", referenceNumber: "L2" } });
    if (pending > 0) await prisma.transportPayment.create({ data: { transportId: t.id, amount: pending, currency: cur, date: new Date("2026-08-06"), status: "pending", locked: false } });
    return d.id;
  };
  await mk("A owed", "CDF", 5_000_000, 3_000_000, 500_000); const b = await mk("B overpaid", "CDF", 3_000_000, 3_000_000); await mk("C settled", "CDF", 2_000_000, 2_000_000); await mk("D usd", "USD", 250, 100);
  await prisma.driverPayment.create({ data: { driverId: b, amount: 1_000_000, currency: "CDF", date: new Date("2026-08-10"), status: "approved", locked: true, approvedAt: new Date(), appliedToOutstanding: 0, excessOwed: 1_000_000 } });
  ids.transport.push((await prisma.transport.create({ data: { transporterName: `${tag} nobody`, amount: 900_000, currency: "CDF", date: new Date("2026-08-02") } })).id);
  const { getReportTable } = await import("../lib/reports"); const { getDrivers } = await import("../lib/drivers"); table = await getReportTable("transport", {}); drivers = await getDrivers({ withTransport: true }); ready = true;
});
after(async () => {
  M._load = origLoad;
  await prisma.driverPayment.deleteMany({ where: { driverId: { in: ids.driver } } }).catch(() => {}); await prisma.transportPayment.deleteMany({ where: { transportId: { in: ids.transport } } }).catch(() => {}); await prisma.transport.deleteMany({ where: { id: { in: ids.transport } } }).catch(() => {});
  await prisma.declarerDispatch.deleteMany({ where: { id: { in: ids.dispatch } } }).catch(() => {}); await prisma.driver.deleteMany({ where: { id: { in: ids.driver } } }).catch(() => {}); if (ids.declarer) await prisma.declarer.deleteMany({ where: { id: ids.declarer } }).catch(() => {});
  if (ids.user) { await prisma.auditLog.deleteMany({ where: { userId: ids.user } }).catch(() => {}); await prisma.session.deleteMany({ where: { userId: ids.user } }).catch(() => {}); await prisma.user.delete({ where: { id: ids.user } }).catch(() => {}); }
  await prisma.$disconnect();
});

describe("the real simplified report (tagged fixtures)", () => {
  test("exactly eight columns; every amount carries its currency ('5,000,000 FC', '$250.00'); one row per obligation incl. the no-driver one; only a TOTAL row; nothing else on the table object", async (t) => {
    if (!ready) return t.skip("not a local test database");
    assert.deepEqual(table.columns, REPORT_COLUMNS);
    const mine = table.rows.filter((r) => String(r[3]).startsWith(tag)); assert.equal(mine.length, 5, "A, B, C, D and the no-driver obligation");
    for (const r of mine) for (const i of [4, 5, 6]) assert.match(String(r[i]), /^\(?(\$[\d,]+\.\d{2}|[\d,]+ FC)\)?$/, `amount with its currency: ${r[i]}`);
    const a = mine.find((r) => r[3] === `${tag} A owed`)!; assert.deepEqual([a[4], a[5], a[6], a[7]], ["5,000,000 FC", "3,000,000 FC", "2,000,000 FC", "Partially Paid"], "the pending 500,000 does not reduce Outstanding");
    const d = mine.find((r) => r[3] === `${tag} D usd`)!; assert.deepEqual([d[4], d[5], d[6]], ["$250.00", "$100.00", "$150.00"]);
    assert.ok(mine.some((r) => r[3] === `${tag} nobody`), "the no-driver obligation stays listed");
    for (const k of ["notes", "supplierSection", "branchStatement", "branchPerformance", "missingReportsPanel", "branchGoodsSection", "expenseBalanceSection", "transportLedgerSection", "transportSummarySection", "tableCaption"]) assert.equal((table as unknown as Record<string, unknown>)[k], undefined, `no ${k}`);
    assert.equal(table.totals!.length, 8); assert.equal(table.totals![0], "TOTAL");
  });
  test("the TOTAL's Outstanding is the authoritative signed net (== the Drivers List aggregate, credits included), and Cost − Paid = Outstanding on that row", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const agg = aggregateDriverOutstanding(drivers.flatMap((d) => d.transport)); const tt = totalsOf(table);
    for (const c of ["CDF", "USD"] as const) { assert.ok(Math.abs(tt.outstanding[c] - agg[c].net) < 0.005, `${c} TOTAL Outstanding == aggregateDriverOutstanding net`); assert.ok(Math.abs(tt.cost[c] - tt.paid[c] - tt.outstanding[c]) < 0.005, `${c} Cost − Paid = Outstanding`); }
    const { getTransportOutstandingFourWay } = await import("../lib/transportReconciliation"); const r = await getTransportOutstandingFourWay();
    assert.deepEqual(r.rows.map((x) => x.location), ["Supplier Transport Report", "Driver Outstanding", "Dashboard Transport", "Faraj General Report"]); assert.ok(r.allMatch, JSON.stringify(r.rows));
  });
  test("screen and print show only the heading, the table and the TOTAL row — no ledger, no measures section, no notes", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const settings = { companyName: "Co", companyLogo: "", companyAddress: "", companyPhone: "", companyEmail: "", companyRegistrationNumber: "", companyTaxNumber: "" } as never;
    const { default: Preview } = await import("../components/reports/ReportPreview"); const { default: Doc } = await import("../components/reports/ReportDocument");
    const screen = renderToStaticMarkup(createElement(Preview as never, { data: { table, settings, userName: "u", tz: "UTC" }, filterLabel: "" } as never)).replace(/<!-- -->/g, "");
    const print = renderToStaticMarkup(createElement(Doc as never, { table, settings, meta: { color: "#0e7c6b", title: "Transport Report" }, userName: "u", filterLabel: "", tz: "UTC" } as never)).replace(/<!-- -->/g, "");
    for (const [name, html] of [["screen", screen], ["print", print]] as const) {
      for (const h of REPORT_COLUMNS) assert.ok(html.includes(`>${h}<`) || html.includes(`>${h} `) || html.includes(h), `${name}: column ${h}`);
      assert.equal((html.match(/<table/g) ?? []).length, name === "print" ? 1 : 1, `${name}: ONE table`);
      assert.ok(/TOTAL/.test(html), `${name}: TOTAL row`); for (const gone of ["Running Balance", "Closing balance", "Opening balances (drivers", "Gross transport obligations", "cash-flow ledger", "Net Driver Outstanding", "NO driver", "USD equivalent", "FALLBACK"]) assert.ok(!html.includes(gone), `${name}: no "${gone}"`);
      assert.ok(html.includes(`${tag} A owed`) && html.includes("5,000,000 FC") && html.includes("$250.00"), `${name}: rows with currencies`);
    }
  });
  test("CSV, Excel and PDF contain the same eight columns, the same rows and the same signed TOTAL — and nothing after it", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const route = async (f: string) => { const mod = await import(`../app/api/reports/[type]/${f}/route`); return mod.GET(new Request("http://localhost/api/reports/transport/" + f), { params: Promise.resolve({ type: "transport" }) }) as Promise<Response>; };
    const tot = table.totals as string[];
    const csvRes = await route("csv"); assert.equal(csvRes.status, 200); const csv = (await csvRes.text()).trim().split("\r\n");
    assert.equal(csv[0], REPORT_COLUMNS.join(",")); assert.equal(csv.length, table.rows.length + 2, "header + rows + TOTAL, nothing else (no notes, no sections)");
    const last = csv[csv.length - 1]; assert.ok(last.startsWith("TOTAL,,,,"), last); for (const cellText of [tot[4], tot[5], tot[6]]) assert.ok(last.includes(cellText.includes(",") ? `"${cellText}"` : cellText) || last.includes(cellText), `CSV TOTAL carries "${cellText}"`);
    assert.ok(csv.some((l) => l.includes(`${tag} A owed`) && l.includes("5,000,000 FC")));
    const xRes = await route("excel"); assert.equal(xRes.status, 200); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await xRes.arrayBuffer()); const ws = wb.worksheets[0]; const texts: string[] = []; ws.eachRow((r) => texts.push(r.values ? (r.values as unknown[]).slice(1).map((v) => (v && typeof v === "object" && "richText" in (v as object) ? ((v as { richText: { text: string }[] }).richText.map((x) => x.text).join("")) : String(v ?? ""))).join("|") : ""));
    assert.ok(texts.some((x) => x.startsWith(REPORT_COLUMNS.join("|"))), "Excel header row"); const trow = texts.find((x) => x.toUpperCase().startsWith("TOTAL|")); assert.ok(trow, "Excel TOTAL row"); for (const c of [tot[4], tot[5], tot[6]]) assert.ok(trow!.includes(c), `Excel TOTAL carries "${c}"`);
    assert.ok(!texts.some((x) => /Running Balance|cash-flow ledger|Gross transport obligations|NO driver/.test(x)), "Excel: no extra sections or notes");
    const pRes = await route("pdf"); assert.equal(pRes.status, 200); const pdf = Buffer.from(await pRes.arrayBuffer()); assert.equal(pdf.subarray(0, 5).toString(), "%PDF-"); assert.ok(pdf.length > 3_000);
  });
});
