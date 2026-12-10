// 2026-10-09 "Simplify Declarer Dispatch driver details": the form no longer shows a separate
// Driver Name display or the Advance / Advance currency inputs — the Driver / Transporter selection
// is the single source of the driver's details (the server snapshots the Driver record's name and
// phone onto the dispatch, never trusting the client). Nothing else moved: products, prices,
// transport, currency, stock check, submission, Central Stock costing. No schema change: the advance
// columns stay (historical advances remain readable on the saved dispatch's detail/print), and an
// update that omits the advance leaves the stored one untouched instead of zeroing it.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getDeclarerDispatchDetail } from "../lib/declarers";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n").replace(/\/\/.*$/gm, "");
const code = (p: string) => strip(read(p));
const fnBody = (src: string, name: string) => { const a = src.indexOf(`export async function ${name}`); return src.slice(a, src.indexOf("\n}\n", a)); };
const tag = `[test] dddrv ${Date.now()}`;

describe("form (source)", () => {
  const form = code("components/suppliers/DeclarerDispatchForm.tsx");
  test("Driver / Transporter + read-only Phone No. remain; Driver Name display and Advance inputs are gone; the payload carries no advance", () => {
    assert.match(form, /<label className="field-label">Driver \/ Transporter<\/label>/);
    assert.match(form, /<label className="field-label">Phone No\.<\/label>/);
    assert.match(form, /value=\{drivers\.find\(\(d\) => d\.id === driverId\)\?\.driverNo \?\? ""\} placeholder="—" readOnly disabled/);
    assert.doesNotMatch(form, /Driver Name<\/label>|Advance \(optional\)|Advance currency|setAdvanceAmount|setAdvanceCurrency|advanceAmount: parseNum/);
    assert.match(form, /className="field-row txf-grid txf-grid-2"/, "the two remaining driver fields share one balanced two-column row");
    assert.match(form, /if \(!driverId\) \{ setError\(drivers\.length === 0 \? "No drivers available\. Add a driver first\." : "Please select a driver\."\); return; \}/);
    for (const kept of ["<DriverForm onCreated={setDriverId}", "<DriverDetailModal", "Dispatch Date</label>", "Arrival Date (optional)</label>", ">Declarer</label>", 'htmlFor="dd-currency">Currency</label>', "dispatchSummaryTotals(", "lineTransportFromPerUnit(", "Insufficient Declarer Stock.", "max={todayInZone(tz)}"]) assert.ok(read("components/suppliers/DeclarerDispatchForm.tsx").includes(kept), kept);
  });
  test("server: the driver's name/phone are still snapshotted from the Driver record; create defaults the advance to 0; update leaves a stored advance alone when none is sent", () => {
    const actions = code("app/actions.ts");
    assert.match(actions, /async function resolveDeclarerDispatchDriver\(driverId: string\)/);
    for (const fn of ["createDeclarerDispatch", "updateDeclarerDispatch"]) assert.match(fnBody(actions, fn), /driverName: driverResolved\.name, driverNo: driverResolved\.driverNo/, fn);
    assert.match(fnBody(actions, "createDeclarerDispatch"), /advanceAmount: Number\(input\.advanceAmount\) \|\| 0, advanceCurrency: input\.advanceCurrency \|\| "CDF"/);
    assert.match(fnBody(actions, "updateDeclarerDispatch"), /\.\.\.\(input\.advanceAmount !== undefined \? \{ advanceAmount: Number\(input\.advanceAmount\) \|\| 0, advanceCurrency: input\.advanceCurrency \|\| "CDF" \} : \{\}\)/);
    assert.match(read("database/prisma/schema.prisma"), /advanceAmount\s+Float\s+@default\(0\)/, "no schema change — the columns stay");
    assert.equal(fs.readdirSync(path.join(__dirname, "../database/prisma/migrations")).filter((d) => /advance|driver/i.test(d) && d > "20261008" && !/driver_other_payment|transport_payment_driver/.test(d)).length, 0, "no migration (the later, explicitly-required Pay Transport \"Other\" DriverPayment migration, 2026-10-29, is unrelated to the dispatch advance)");
  });
});

let dbAvailable = false, skipReason = "database not reachable";
let declarerId = "", driverId = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} declarer` } })).id;
  driverId = (await prisma.driver.create({ data: { name: `${tag} driver`, driverNo: "+243 999", status: "Active" } })).id;
});
after(async () => {
  if (dbAvailable) {
    await prisma.declarerDispatch.deleteMany({ where: { notes: tag } });
    await prisma.driver.deleteMany({ where: { id: driverId } });
    await prisma.declarer.deleteMany({ where: { id: declarerId } });
  }
  await prisma.$disconnect();
});

describe("real database", () => {
  test("a historical dispatch with an advance stays readable; the update write shape (no advance sent) keeps it; a new dispatch without an advance stores 0", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const driver = await prisma.driver.findUniqueOrThrow({ where: { id: driverId } });
    const old = await prisma.declarerDispatch.create({ data: { declarerId, driverId, driverName: driver.name, driverNo: driver.driverNo, date: new Date("2026-09-01T00:00:00.000Z"), advanceAmount: 50_000, advanceCurrency: "CDF", notes: tag, status: "pending" } });
    const detail = (await getDeclarerDispatchDetail(old.id))!;
    assert.deepEqual([detail.driverName, detail.driverNo, detail.advanceAmount, detail.advanceCurrency], [driver.name, "+243 999", 50_000, "CDF"], "historical advance and driver snapshot still read");
    // updateDeclarerDispatch's data block with the advance omitted (what the form now sends):
    const input: { advanceAmount?: number; advanceCurrency?: string } = {};
    await prisma.declarerDispatch.update({ where: { id: old.id }, data: { driverId, driverName: driver.name, driverNo: driver.driverNo, reference: "edited", ...(input.advanceAmount !== undefined ? { advanceAmount: Number(input.advanceAmount) || 0, advanceCurrency: input.advanceCurrency || "CDF" } : {}) } });
    const after = await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: old.id } });
    assert.deepEqual([after.reference, after.advanceAmount, after.advanceCurrency], ["edited", 50_000, "CDF"], "editing never zeroes a historical advance");
    const fresh = await prisma.declarerDispatch.create({ data: { declarerId, driverId, driverName: driver.name, driverNo: driver.driverNo, date: new Date("2026-10-01T00:00:00.000Z"), notes: tag, status: "pending" } });
    assert.deepEqual([fresh.advanceAmount, fresh.advanceCurrency, fresh.driverName, fresh.driverNo], [0, "CDF", driver.name, "+243 999"], "a new dispatch: no advance, driver details from the Driver record");
  });
});
