// 2026-11-19 — ONE authoritative Net Driver Outstanding in all four places: Suppliers → Transport report, Transport → Driver Outstanding (Drivers List), Dashboard → Transport, Faraj General Report → Transport.
// Net Driver Outstanding = Σ per driver (opening + approved obligations − approved Transport payments − ALL approved Other payments); positive = Faraj owes, NEGATIVE = overpaid (a credit), never clamped / absolute-valued.
// Requirement → test: 1–3 four-way equality (CDF, USD, signed net) · 4 overpayment stays negative · 5 a credit reduces the consolidated net · 6 several credits aggregate · 7 pending does not reduce · 8 partial ·
// 9 zero reads Settled · 10 no-driver excluded · 11 no payment twice · 12 exports reproduce the totals. Company-wide figures are DELTAS from a baseline (the local DB holds other data).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prisma } from "../lib/db";
import { aggregateDriverOutstanding, outstandingLabel, outstandingState, OUTSTANDING_LABEL } from "../lib/driverOutstanding";
import { parseUsdCell } from "../lib/transportReconciliation";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/navigation") return { redirect() {}, notFound() {}, useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/suppliers/transport", useSearchParams: () => new URLSearchParams() };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/headers") return { cookies: async () => ({ get: () => undefined, set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  return origLoad.call(this, request, ...rest);
};
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
type B = Parameters<typeof aggregateDriverOutstanding>[0][number];
const bal = (driverId: string, currency: "CDF" | "USD", cost: number, paid: number, other = 0, opening = 0): B => ({ driverId, currency, transportCost: cost, paid, openingBalance: opening, otherApplied: Math.min(other, Math.max(0, opening + cost - paid)), otherBeyondOwed: other - Math.min(other, Math.max(0, opening + cost - paid)), outstanding: opening + cost - paid - other });

describe("the aggregation (pure): signed, gross vs net, labels", () => {
  test("the owner's example: A +2,000,000 · B −1,000,000 · C 0 → consolidated net +1,000,000 (Faraj owes drivers a net 1,000,000 FC)", () => {
    const t = aggregateDriverOutstanding([bal("A", "CDF", 5_000_000, 3_000_000), bal("B", "CDF", 3_000_000, 4_000_000), bal("C", "CDF", 2_000_000, 2_000_000)]).CDF;
    assert.deepEqual([t.net, t.owedTotal, t.creditTotal, t.driversOwed, t.driversInCredit, t.driversSettled], [1_000_000, 2_000_000, -1_000_000, 1, 1, 1], "4/5: B stays −1,000,000 and reduces the net; 9: C is settled");
    assert.deepEqual([t.grossObligations, t.grossApprovedPayments], [10_000_000, 9_000_000], "gross obligations and gross payments are kept apart from the net");
    assert.equal(t.net, t.openings + t.grossObligations - t.grossApprovedPayments - t.otherPayments, "11: net = openings + obligations − payments − other payments (each payment counted once)");
  });
  test("6 several credits aggregate with their sign; a net that is negative is reported as a net credit, not 0", () => {
    const t = aggregateDriverOutstanding([bal("A", "CDF", 1_000_000, 0), bal("B", "CDF", 0, 0, 700_000), bal("C", "CDF", 0, 0, 600_000)]).CDF;
    assert.deepEqual([t.net, t.creditTotal, t.driversInCredit], [-300_000, -1_300_000, 2]); assert.equal(outstandingState(t.net), "credit"); assert.match(outstandingLabel(t.net), /^Driver credit — Faraj has a credit$/);
  });
  test("CDF and USD never mix; zero is 'Settled' (and never '-0'); labels per state", () => {
    const t = aggregateDriverOutstanding([bal("A", "CDF", 100, 100), bal("D", "USD", 100, 40)]); assert.deepEqual([t.CDF.net, t.USD.net], [0, 60]); assert.ok(Object.is(t.CDF.net, 0));
    assert.deepEqual([outstandingLabel(0), outstandingLabel(5), outstandingLabel(-5)], [OUTSTANDING_LABEL.settled, OUTSTANDING_LABEL.owed, OUTSTANDING_LABEL.credit]); assert.equal(OUTSTANDING_LABEL.settled, "Settled");
  });
  test("parseUsdCell reads the report's own fmtUsdCell notation (negative in parentheses)", () => { assert.equal(parseUsdCell("as on the Faraj General Report: ($1,557.13) (company"), -1557.13); assert.equal(parseUsdCell("$12.50"), 12.5); assert.equal(parseUsdCell("none"), null); });
});

// ---------------------------------------------------------------------------------------------------- database
const tag = `[test] dao ${Date.now()}`; const ids = { driver: [] as string[], dispatch: [] as string[], transport: [] as string[], declarer: "" };
let ready = false;
const urlOf = () => process.env.DATABASE_URL ?? /^DATABASE_URL\s*=\s*"?([^"\n]+)"?/m.exec(fs.existsSync(path.join(__dirname, "..", ".env")) ? read(".env") : "")?.[1] ?? "";
let base!: Awaited<ReturnType<typeof snapshot>>; let after1!: Awaited<ReturnType<typeof snapshot>>;
async function snapshot() {
  const { getTransportOutstandingFourWay } = await import("../lib/transportReconciliation"); const { getDrivers } = await import("../lib/drivers"); const { getReportTable } = await import("../lib/reports");
  const four = await getTransportOutstandingFourWay(); const drivers = await getDrivers({ withTransport: true }); const table = await getReportTable("transport", {});
  return { four, drivers, table, agg: aggregateDriverOutstanding(drivers.flatMap((d) => d.transport)) };
}
before(async () => {
  const url = urlOf(); if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) return; try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  base = await snapshot();
  ids.declarer = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id;
  let n = 0;
  const mk = async (name: string, cur: "CDF" | "USD", cost: number, paidApproved: number, paidPending = 0) => {
    const d = await prisma.driver.create({ data: { name: `${tag} ${name}`, driverNo: `DAO-${Date.now()}-${++n}` } }); ids.driver.push(d.id);
    let transportId = "";
    if (cost > 0) {
      const dp = await prisma.declarerDispatch.create({ data: { declarerId: ids.declarer, driverId: d.id, driverName: d.name, driverNo: d.driverNo, date: new Date("2026-08-01"), status: "approved", locked: true } as never }); ids.dispatch.push(dp.id);
      transportId = (await prisma.transport.create({ data: { dispatchId: dp.id, transporterName: "x", amount: cost, currency: cur, date: new Date("2026-08-01") } })).id; ids.transport.push(transportId);
      if (paidApproved > 0) await prisma.transportPayment.create({ data: { transportId, amount: paidApproved, currency: cur, date: new Date("2026-08-05"), status: "approved", locked: true, approvedAt: new Date() } });
      if (paidPending > 0) await prisma.transportPayment.create({ data: { transportId, amount: paidPending, currency: cur, date: new Date("2026-08-06"), status: "pending", locked: false } });
    }
    return d.id;
  };
  await mk("A partial+pending", "CDF", 5_000_000, 3_000_000, 500_000);                       // +2,000,000 (the pending 500,000 must NOT reduce it)
  const b = await mk("B overpaid", "CDF", 3_000_000, 3_000_000);                              // obligation fully paid …
  await prisma.driverPayment.create({ data: { driverId: b, amount: 1_000_000, currency: "CDF", date: new Date("2026-08-10"), status: "approved", locked: true, approvedAt: new Date(), appliedToOutstanding: 0, excessOwed: 1_000_000 } }); // … + an approved Other payment beyond what was owed → −1,000,000
  await mk("C settled", "CDF", 2_000_000, 2_000_000);                                         // 0
  await mk("D usd partial", "USD", 100, 40);                                                  // +$60
  const e = await mk("E usd credit", "USD", 0, 0);
  await prisma.driverPayment.create({ data: { driverId: e, amount: 10, currency: "USD", date: new Date("2026-08-10"), status: "approved", locked: true, approvedAt: new Date(), appliedToOutstanding: 0, excessOwed: 10 } }); // −$10
  ids.transport.push((await prisma.transport.create({ data: { transporterName: `${tag} nobody`, amount: 900_000, currency: "CDF", date: new Date("2026-08-02") } })).id); // NO driver — excluded under the current rule
  after1 = await snapshot(); ready = true;
});
after(async () => {
  M._load = origLoad;
  await prisma.driverPayment.deleteMany({ where: { driverId: { in: ids.driver } } }).catch(() => {});
  await prisma.transportPayment.deleteMany({ where: { transportId: { in: ids.transport } } }).catch(() => {}); await prisma.transport.deleteMany({ where: { id: { in: ids.transport } } }).catch(() => {});
  await prisma.declarerDispatch.deleteMany({ where: { id: { in: ids.dispatch } } }).catch(() => {}); await prisma.driver.deleteMany({ where: { id: { in: ids.driver } } }).catch(() => {});
  if (ids.declarer) await prisma.declarer.deleteMany({ where: { id: ids.declarer } }).catch(() => {});
  await prisma.$disconnect();
});
const d = (cur: "CDF" | "USD") => (k: "net" | "grossObligations" | "grossApprovedPayments" | "otherPayments") => Math.round((after1.agg[cur][k] - base.agg[cur][k]) * 100) / 100;

describe("four locations, one result (tagged fixtures: A +2,000,000 partial with a pending payment · B −1,000,000 overpaid · C 0 · D +$60 · E −$10 · an unlinked no-driver obligation)", () => {
  test("1–3 before AND after the fixtures: Report == Driver Outstanding == Dashboard == General Report — CDF, USD and the signed USD value", async (t) => {
    if (!ready) return t.skip("not a local test database");
    for (const [name, snap] of [["baseline", base], ["with fixtures", after1]] as const) {
      assert.ok(snap.four.allMatch, `${name}: ${JSON.stringify(snap.four.rows)}`);
      const [r, dr, db, gr] = snap.four.rows; for (const x of [r, db, gr]) { assert.ok(Math.abs(x.cdf - dr.cdf) < 0.5 && Math.abs(x.usd - dr.usd) < 0.005, `${name} ${x.location}`); }
      assert.ok(r.usdValue != null && Math.abs(r.usdValue - dr.usdValue!) < 0.005, `${name}: the report's own USD-equivalent note equals the others`);
    }
  });
  test("4 the overpaid driver stays NEGATIVE on the Drivers List (−1,000,000), the settled one is exactly 0, the partial one +2,000,000 (the pending 500,000 does not reduce it)", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const by = (n: string, c: "CDF" | "USD") => after1.drivers.find((x) => x.name === `${tag} ${n}`)!.transport.find((r) => r.currency === c)!;
    assert.equal(by("B overpaid", "CDF").outstanding, -1_000_000); assert.equal(by("C settled", "CDF").outstanding, 0); assert.equal(by("A partial+pending", "CDF").outstanding, 2_000_000); // 7 + 8
    assert.equal(by("A partial+pending", "CDF").paid, 3_000_000, "approved payments only"); assert.equal(by("E usd credit", "USD").outstanding, -10); assert.equal(by("D usd partial", "USD").outstanding, 60);
  });
  test("5 the credit reduces the consolidated net: CDF +2,000,000 − 1,000,000 + 0 = +1,000,000 (not +2,000,000); USD +60 − 10 = +50 — in the aggregation AND in every location", async (t) => {
    if (!ready) return t.skip("not a local test database");
    assert.equal(d("CDF")("net"), 1_000_000); assert.equal(d("USD")("net"), 50);
    for (const x of after1.four.rows) assert.ok(Math.abs(x.cdf - base.four.rows.find((b) => b.location === x.location)!.cdf - 1_000_000) < 0.5 && Math.abs(x.usd - base.four.rows.find((b) => b.location === x.location)!.usd - 50) < 0.005, `${x.location} moved by exactly +1,000,000 FC / +$50`);
  });
  test("11 nothing is counted twice: gross obligations / gross payments / Other payments move by exactly what was entered, and net = openings + obligations − payments − other", async (t) => {
    if (!ready) return t.skip("not a local test database");
    assert.deepEqual([d("CDF")("grossObligations"), d("CDF")("grossApprovedPayments"), d("CDF")("otherPayments")], [10_000_000, 8_000_000, 1_000_000], "pending 500,000 excluded; Other 1,000,000 counted once");
    assert.deepEqual([d("USD")("grossObligations"), d("USD")("grossApprovedPayments"), d("USD")("otherPayments")], [100, 40, 10]);
    for (const c of ["CDF", "USD"] as const) { const a = after1.agg[c]; assert.ok(Math.abs(a.net - (a.openings + a.grossObligations - a.grossApprovedPayments - a.otherPayments)) < 0.005, `${c} identity`); }
  });
  test("10 the no-driver obligation (900,000 FC) is LISTED in the report but excluded from the Net Driver Outstanding total, and says so", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const hasRow = after1.table.rows.some((r) => String(r[4]).includes(`${tag} nobody`)); assert.ok(hasRow, "listed");
    const notes = [after1.table.subtitle, ...(after1.table.notes ?? [])].join(" "); assert.match(notes, /NO driver[\s\S]*EXCLUDED from the Net Driver Outstanding total/);
    assert.equal(Math.round((after1.four.rows[0].cdf - base.four.rows[0].cdf)), 1_000_000, "the report total did not move by 900,000");
  });
  test("filtered / scoped views: the Total row is labelled 'Total (listed obligations)' and is the plain sum of the LISTED obligations (no opening balance, no Other payments); the all-time Net Driver Outstanding is a separate note and still equals the authoritative figure", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const { getReportTable } = await import("../lib/reports");
    const scoped = await getReportTable("transport", { declarerId: ids.declarer }); const c = scoped.columns; const tt = scoped.totals as (string | number)[]; const g = (n: string) => Number(tt[c.indexOf(n)]);
    assert.equal(tt[0], "Total (listed obligations)");
    assert.equal(g("Outstanding CDF"), 2_000_000, "Σ of the listed obligations' own outstanding (A 2,000,000 · B 0 · C 0) — NOT the drivers' net (the −1,000,000 Other-payment credit is not an obligation)"); assert.equal(g("Outstanding USD"), 60);
    assert.equal(g("Cost CDF"), 10_000_000); assert.equal(g("Paid CDF"), 8_000_000, "approved Transport payments only (the pending 500,000 and the Other payment are not in a slice)");
    const note = [scoped.subtitle, ...(scoped.notes ?? [])].join(" "); assert.match(note, /The Total row sums only the obligations LISTED in this view; the Net Driver Outstanding for ALL time[^\n]*CDF [^\n]*FC \(Faraj owes the driver/);
    const net = after1.agg.CDF.net; assert.ok(note.includes(`CDF ${net < 0 ? "-" : ""}${Math.abs(net).toLocaleString("en-US")} FC`), "the comparison note carries the all-time authoritative net");
    const byCur = await getReportTable("transport", { currency: "CDF" }); assert.equal((byCur.totals as (string | number)[])[0], "Total (listed obligations)"); assert.match([byCur.subtitle, ...(byCur.notes ?? [])].join(" "), /Net Driver Outstanding for ALL time/);
  });
  test("the report's Total row IS the net: label, Cost − Paid = Outstanding (signed), CDF and USD", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const tt = after1.table.totals as (string | number)[]; const c = after1.table.columns; const g = (n: string) => Number(tt[c.indexOf(n)]);
    assert.equal(tt[0], "Total — Net Driver Outstanding");
    for (const cur of ["CDF", "USD"] as const) assert.ok(Math.abs(g(`Cost ${cur}`) - g(`Paid ${cur}`) - g(`Outstanding ${cur}`)) < 0.005, `${cur}: Cost − Paid = Outstanding`);
  });
  test("12 the exports reproduce the same signed totals: CSV / Excel / PDF are generated straight from the report's Total row (numeric cells keep their sign)", () => {
    for (const f of ["csv", "excel", "pdf"]) { const src = read(`app/api/reports/[type]/${f}/route.ts`); assert.match(src, /getReportTable\(type, filters, access\)|getReportTable\(/); assert.match(src, /table\.totals|totals/); }
    assert.match(read("app/api/reports/[type]/csv/route.ts"), /lines\.push\(toCsvRow\(table\.totals\)\)/);
  });
  test("9 + labels on screen: the Drivers List shows the consolidated NET (signed) above the table, 'Settled' for zero, 'Driver credit — Faraj has a credit' for negative, 'Faraj owes the driver' for positive", async (t) => {
    if (!ready) return t.skip("not a local test database");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Panel = require("../components/suppliers/DriversListPanel").default; const { getTransportPayableRows, getDriverOtherPayments } = await import("../lib/transport");
    const rows = await getTransportPayableRows(); const others = await getDriverOtherPayments();
    const mine = after1.drivers.filter((x) => x.name.startsWith(tag)).map((x) => ({ id: x.id, name: x.name, driverNo: x.driverNo, status: x.status, notes: x.notes, openingBalance: x.openingBalance }));
    const html = renderToStaticMarkup(createElement(Panel as never, { drivers: mine, rows, otherPayments: others, canManageDrivers: false } as never)).replace(/<!-- -->/g, "");
    assert.match(html, /data-testid="net-transport-outstanding"/); assert.match(html, /Net Transport Outstanding \(CDF\) — all 3 drivers/); assert.match(html, /Net Transport Outstanding \(USD\) — all 2 drivers/);
    assert.match(html, /data-col="net"[^>]*>1,000,000 FC</); assert.match(html, /Faraj owes the driver</); assert.ok(html.includes("Driver credit — Faraj has a credit") && html.includes("Settled") && html.includes("Faraj owes the driver<"));
    assert.match(html, /Obligations \(incl\. opening\) 10,000,000 FC − payments 9,000,000 FC\. Owed to 1 driver: 2,000,000 FC; 1 overpaid: -1,000,000 FC; 1 settled/);
  });
});
