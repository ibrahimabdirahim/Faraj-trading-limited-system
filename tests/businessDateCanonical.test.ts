// 2026-10-05 "One canonical business date everywhere". The business timezone is Africa/Lubumbashi
// (CAT, UTC+2). The failure this file exists to keep out for good: from 00:00 to 01:59 CAT the UTC
// calendar day is still YESTERDAY, so anything that reads "today" or a timestamp's day through a
// UTC getter, the server's clock or the browser's clock is one day (or one month) off.
//
// Five kinds of date, each with exactly one sanctioned handling (docs/DATE_TIME_ARCHITECTURE.md):
//   1. business calendar date  — "YYYY-MM-DD" ⇄ UTC-midnight Date   (lib/businessDate.ts)
//   2. timestamp / instant     — stored UTC, read in the business tz  (lib/timezone.ts)
//   3. user-selected date      — preserved exactly, past or future    (parseBusinessDate)
//   4. report date boundary    — business date: [parse(from), parse(to)+1d); timestamp: zoned day
//   5. display-only timestamp  — formatLocalDate / formatLocalDateTime with tz
import { test, describe, mock, afterEach, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { prisma } from "../lib/db";
import { parseBusinessDate, formatBusinessDate, formatBusinessDateInput, isValidBusinessDate } from "../lib/businessDate";
import { todayInZone, fmtDate, fmtDateInput } from "../lib/format";
import {
  DEFAULT_TIMEZONE, businessTodayInZone, formatLocalDateStamp, startOfTodayInZone, startOfDayInZone, endOfDayInZone, formatLocalDate, formatLocalDateTime,
  businessDateOfInstant, civilTimeInZone, storedDateToBusinessDate, addMonthsInZone, parseZonedDateTime,
} from "../lib/timezone";
import { resolveDateRange, startOfToday } from "../lib/metrics";
import { computeNextReminderDate } from "../lib/tasks";
import { documentNumber } from "../lib/reports";

const TZ = "Africa/Lubumbashi";
const root = path.join(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
const code = (f: string) => read(f).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");
const walk = (dir: string, out: string[] = []): string[] => {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) walk(rel, out); else if (/\.(ts|tsx)$/.test(e.name)) out.push(rel);
  }
  return out;
};
const at = (iso: string) => mock.timers.enable({ apis: ["Date"], now: new Date(iso).getTime() });
afterEach(() => mock.timers.reset());

describe("1. the current business date is the Africa/Lubumbashi calendar day — at any hour", () => {
  test("the configured default is Africa/Lubumbashi", () => { assert.equal(DEFAULT_TIMEZONE, TZ); });

  test("Test 1 — normal daytime: 05 Oct 2026 12:00 CAT → 05 Oct 2026", () => {
    at("2026-10-05T10:00:00Z");
    assert.equal(todayInZone(TZ), "2026-10-05");
    assert.equal(businessTodayInZone(TZ).toISOString(), "2026-10-05T00:00:00.000Z");
    assert.equal(formatLocalDateStamp(TZ), "2026-10-05");
  });

  test("Tests 2, 3, 4 — the previous failure mode: UTC 04 Oct 22:30 is CAT 05 Oct 00:30, and the business date is 05 Oct everywhere", () => {
    at("2026-10-04T22:30:00Z");
    const now = new Date();
    assert.equal(now.getUTCDate(), 4, "the UTC calendar day is still the 4th…");
    assert.equal(todayInZone(TZ), "2026-10-05", "…today, for a form default");
    assert.equal(businessTodayInZone(TZ).toISOString(), "2026-10-05T00:00:00.000Z", "…today, as a business-date value");
    assert.equal(fmtDate(businessTodayInZone(TZ)), "05 Oct 2026", "…today, displayed");
    assert.equal(formatLocalDateStamp(TZ), "2026-10-05", "…today, in an export file name");
    assert.equal(startOfToday(TZ).toISOString(), "2026-10-05T00:00:00.000Z", "…today, for the Dashboard");
    assert.equal(startOfTodayInZone(TZ).toISOString(), "2026-10-04T22:00:00.000Z", "…and today's first instant is 22:00 UTC on the 4th");
    assert.equal(formatLocalDate(now, TZ), "05 Oct 2026"); assert.match(formatLocalDateTime(now, TZ, { withZone: true }), /12:30 AM CAT/, "an event stamped now reads 12:30 AM CAT (today's events show the time alone)");
    assert.equal(businessDateOfInstant(now, TZ), "2026-10-05"); assert.equal(civilTimeInZone(now, TZ), "00:30");
    assert.equal(documentNumber("cash", TZ), "FRJ-CASH-20261005-0030", "a report generated now is numbered with the business day and time");
    // Why the UTC-getter formatters are banned on a live instant — this is the original bug:
    assert.equal(fmtDateInput(now), "2026-10-04"); assert.equal(formatBusinessDateInput(now), "2026-10-04");
  });

  test("the Dashboard's Today / Yesterday / This Month ranges are built on that same day, 00:30 CAT included", () => {
    at("2026-10-04T22:30:00Z");
    const today = resolveDateRange("today", TZ);
    assert.equal(today.from.toISOString(), "2026-10-05T00:00:00.000Z"); assert.equal(today.to.toISOString(), "2026-10-06T00:00:00.000Z");
    assert.equal(resolveDateRange("yesterday", TZ).from.toISOString(), "2026-10-04T00:00:00.000Z");
    assert.equal(resolveDateRange("month", TZ).from.toISOString(), "2026-10-01T00:00:00.000Z");
  });

  test("month and year boundaries: 23:30 UTC on 30 Sep / 31 Dec is already the 1st in CAT", () => {
    at("2026-09-30T22:30:00Z"); assert.equal(todayInZone(TZ), "2026-10-01"); assert.equal(resolveDateRange("month", TZ).from.toISOString(), "2026-10-01T00:00:00.000Z");
    mock.timers.reset();
    at("2026-12-31T22:30:00Z"); assert.equal(todayInZone(TZ), "2027-01-01");
  });

  test("the answer never depends on the machine's own timezone (server in UTC, New York, Tokyo, Kinshasa)", () => {
    const script = `const {todayInZone}=require("./lib/format");const {businessTodayInZone,businessDateOfInstant,civilTimeInZone,startOfDayInZone}=require("./lib/timezone");const {parseBusinessDate,formatBusinessDate}=require("./lib/businessDate");const i=new Date("2026-10-04T22:30:00Z");console.log([businessDateOfInstant(i,"${TZ}"),civilTimeInZone(i,"${TZ}"),startOfDayInZone("2026-10-05","${TZ}").toISOString(),parseBusinessDate("2026-10-05").toISOString(),formatBusinessDate(parseBusinessDate("2026-10-05"))].join("|"))`;
    const outs = ["UTC", "America/New_York", "Asia/Tokyo", "Africa/Kinshasa"].map((zone) => execFileSync("npx", ["tsx", "-e", script], { cwd: root, env: { ...process.env, TZ: zone }, encoding: "utf8" }).trim());
    for (const o of outs) assert.equal(o, "2026-10-05|00:30|2026-10-04T22:00:00.000Z|2026-10-05T00:00:00.000Z|05 Oct 2026");
  });
});

describe("2. a user-selected date is a calendar date — preserved exactly, never shifted (Tests 6, 7, 10)", () => {
  test("a date-only value round-trips unchanged: stored at UTC midnight, displayed as the same day", () => {
    for (const d of ["2026-10-01", "2026-10-05", "2026-10-26", "2026-01-01", "2026-12-31", "2028-02-29"]) {
      const stored = parseBusinessDate(d);
      assert.equal(stored.toISOString(), `${d}T00:00:00.000Z`); assert.equal(formatBusinessDateInput(stored), d); assert.equal(fmtDateInput(stored), d);
    }
    assert.equal(fmtDate(parseBusinessDate("2026-10-01")), "01 Oct 2026", "historical");
    assert.equal(fmtDate(parseBusinessDate("2026-10-26")), "26 Oct 2026", "a future date the user chose stays the date the user chose");
    assert.equal(formatBusinessDate("2026-10-26"), "26 Oct 2026");
  });
  test("there is no DD/MM ⇄ MM/DD ambiguity: only YYYY-MM-DD is accepted, and an impossible date is refused, never normalised", () => {
    for (const bad of ["26/10/2026", "10/26/2026", "26-10-2026", "2026-13-01", "2026-02-30", "", "today"]) assert.equal(isValidBusinessDate(bad), false, bad);
    assert.throws(() => parseBusinessDate("2026-02-30")); assert.throws(() => parseBusinessDate("26/10/2026"));
  });
  test("every money-moving create action stores the date the user picked (parseBusinessDate(input.date)) — never createdAt, never the server clock", () => {
    const actions = code("app/actions.ts");
    for (const fn of ["createSupplierPayment", "createDeclarerPayment", "createCustomerPayment", "createBranchPayment", "createBranchCashGiven", "createBranchToBranchPayment", "createTransportPayment", "createSupplierPurchase", "createCustomerSale", "createCompanyExpense", "createBranchGoodsDispatch", "createBranchGoodsSettlement", "createSupplierGoodsSettlement"]) {
      const i = actions.indexOf(`export async function ${fn}(`); assert.ok(i >= 0, fn);
      const next = actions.indexOf("\nexport async function ", i + 10);
      const body = actions.slice(i, next === -1 ? undefined : next);
      // Some actions parse the date in their own validator (validate…Input(input) → v.date) — follow it.
      const helpers = [...body.matchAll(/\b(validate\w+)\(input/g)].map((m) => { const k = actions.search(new RegExp(`(async )?function ${m[1]}\\(`)); return k >= 0 ? actions.slice(k, k + 4000) : ""; });
      const src = body + helpers.join("\n");
      assert.match(src, /parseBusinessDate\(input\.date\)/, `${fn}: the user's date`);
      assert.doesNotMatch(body, /\bdate\s*:\s*new Date\(\)/, `${fn}: never the current instant`);
    }
  });
  test("the Payments screens read the payment's own `date` column, formatted as a business date — not createdAt", () => {
    for (const f of ["app/(app)/suppliers/payments/page.tsx", "app/(app)/customers/payments/page.tsx", "app/(app)/branches/accounts/payments/page.tsx"]) {
      const p = code(f);
      assert.match(p, /orderBy: \[\{ date: "desc" \}/, `${f}: ordered by the transaction date`);
      assert.doesNotMatch(p, /date: fmtDateInput\(\w+\.createdAt\)|date: \w+\.createdAt/, `${f}: never createdAt`);
    }
    assert.match(code("app/(app)/suppliers/payments/page.tsx"), /date: fmtDateInput\(p\.date\)/);
  });
});

describe("3. an instant is read in the business timezone — never with a UTC or process-local getter", () => {
  test("businessDateOfInstant / civilTimeInZone across the 00:00–01:59 CAT window", () => {
    assert.equal(businessDateOfInstant(new Date("2026-10-04T21:59:59Z"), TZ), "2026-10-04"); assert.equal(civilTimeInZone(new Date("2026-10-04T21:59:59Z"), TZ), "23:59");
    assert.equal(businessDateOfInstant(new Date("2026-10-04T22:00:00Z"), TZ), "2026-10-05"); assert.equal(civilTimeInZone(new Date("2026-10-04T22:00:00Z"), TZ), "00:00");
    assert.equal(businessDateOfInstant(new Date("2026-10-04T23:59:59Z"), TZ), "2026-10-05"); assert.equal(civilTimeInZone(new Date("2026-10-04T23:59:59Z"), TZ), "01:59");
    assert.equal(businessDateOfInstant("2026-10-05T10:00:00.000Z", TZ), "2026-10-05");
  });
  test("storedDateToBusinessDate: a UTC-midnight value is a business date and stays as is; anything else is an instant read in the timezone", () => {
    assert.equal(storedDateToBusinessDate(new Date("2026-10-05T00:00:00.000Z"), TZ), "2026-10-05", "a dispatch / receipt movement");
    assert.equal(storedDateToBusinessDate(new Date("2026-10-05T22:30:00.000Z"), TZ), "2026-10-06", "a stock adjustment made at 00:30 CAT on the 6th — existing rows read correctly without being rewritten");
    assert.equal(storedDateToBusinessDate(new Date("2026-10-05T10:00:00.000Z"), TZ), "2026-10-05");
  });
  test("a snoozed reminder is labelled with its CAT wall-clock time; a monthly repeat keeps its CAT day and time", () => {
    const reminder = parseZonedDateTime("2026-10-06", "01:00", TZ);
    assert.equal(reminder.toISOString(), "2026-10-05T23:00:00.000Z");
    assert.equal(civilTimeInZone(new Date(reminder.getTime() + 3_600_000), TZ), "02:00"); assert.equal(formatLocalDate(reminder, TZ), "06 Oct 2026");
    assert.equal(addMonthsInZone(parseZonedDateTime("2026-03-01", "01:00", TZ), 1, TZ).toISOString(), parseZonedDateTime("2026-04-01", "01:00", TZ).toISOString(), "1 Mar 01:00 CAT → 1 Apr 01:00 CAT (a UTC setMonth gave 29 Mar)");
    assert.equal(addMonthsInZone(parseZonedDateTime("2026-01-31", "09:00", TZ), 1, TZ).toISOString(), parseZonedDateTime("2026-02-28", "09:00", TZ).toISOString(), "clamps to the month's last day");
    assert.equal(computeNextReminderDate(parseZonedDateTime("2026-12-01", "00:30", TZ), "monthly", null, TZ)!.toISOString(), parseZonedDateTime("2027-01-01", "00:30", TZ).toISOString());
    assert.equal(computeNextReminderDate(parseZonedDateTime("2026-10-05", "00:30", TZ), "daily", null, TZ)!.toISOString(), parseZonedDateTime("2026-10-06", "00:30", TZ).toISOString());
    assert.match(code("app/actions.ts"), /reminderTime: civilTimeInZone\(next, await getConfiguredTimezone\(\)\)/);
  });
});

describe("4. date ranges (Tests 8, 9)", () => {
  test("a CAT business day over a TIMESTAMP column is 22:00 UTC the day before → 21:59:59.999 UTC: 00:00–01:59 CAT is inside, never dropped", () => {
    const from = startOfDayInZone("2026-10-05", TZ), to = endOfDayInZone("2026-10-05", TZ);
    assert.equal(from.toISOString(), "2026-10-04T22:00:00.000Z"); assert.equal(to.toISOString(), "2026-10-05T21:59:59.999Z");
    const inside = (iso: string) => new Date(iso) >= from && new Date(iso) <= to;
    assert.equal(inside("2026-10-04T22:30:00Z"), true, "00:30 CAT on the 5th");
    assert.equal(inside("2026-10-04T23:59:59Z"), true, "01:59 CAT on the 5th");
    assert.equal(inside("2026-10-05T21:59:59Z"), true, "23:59 CAT on the 5th");
    assert.equal(inside("2026-10-04T21:59:59Z"), false, "23:59 CAT on the 4th");
    assert.equal(inside("2026-10-05T22:30:00Z"), false, "00:30 CAT on the 6th");
  });
  test("a business day over a BUSINESS-DATE column is [UTC midnight, next UTC midnight) — a row dated the 5th is in, the 4th and 6th are out", () => {
    const from = parseBusinessDate("2026-10-05"), to = new Date(parseBusinessDate("2026-10-05").getTime() + 86_400_000);
    const inside = (d: string) => parseBusinessDate(d) >= from && parseBusinessDate(d) < to;
    assert.deepEqual(["2026-10-04", "2026-10-05", "2026-10-06"].map(inside), [false, true, false]);
  });
  test("the Audit Log filters createdAt by the zoned day and shows it in the business timezone", () => {
    const actions = code("app/actions.ts");
    assert.match(actions, /function buildAuditLogWhere\(filters: AuditLogFilters, tz: string\)/);
    assert.match(actions, /createdAt: \{ \.\.\.\(filters\.from && isValidBusinessDate\(filters\.from\) \? \{ gte: startOfDayInZone\(filters\.from, tz\) \} : \{\}\), \.\.\.\(filters\.to && isValidBusinessDate\(filters\.to\) \? \{ lte: endOfDayInZone\(filters\.to, tz\) \} : \{\}\) \}/);
    assert.equal((actions.match(/buildAuditLogWhere\(filters, await getConfiguredTimezone\(\)\)/g) ?? []).length, 2, "the page and the export share the filter");
    assert.match(read("components/audit/AuditLogTable.tsx"), /formatLocalDateTime\(|formatLocalDate\(/);
    assert.doesNotMatch(code("components/audit/AuditLogTable.tsx"), /fmtDate\(\w*\.?createdAt|toLocale(Date|Time)String/);
  });
});

describe("5. the guard: these patterns cannot come back (Test 5 and the architecture rule)", () => {
  const files = [...walk("app"), ...walk("components"), ...walk("lib")];
  test("no create form derives its default date from the device or the server clock; forms that default to today use todayInZone(tz)", () => {
    const withDateInput = walk("components").filter((f) => /type="date"/.test(read(f)));
    assert.ok(withDateInput.length >= 40, `expected the app's date-input components, found ${withDateInput.length}`);
    for (const f of withDateInput) {
      const src = code(f);
      assert.doesNotMatch(src, /useState\((\(\)\s*=>\s*)?[^)\n]*new Date\(\)/, `${f}: a date state initialised from new Date()`);
      assert.doesNotMatch(src, /(fmtDateInput|formatBusinessDateInput|fmtDate)\(\s*new Date\(\s*\)/, `${f}: fmtDateInput(new Date()) — the original bug`);
      assert.doesNotMatch(src, /toISOString\(\)\s*\.\s*(slice|split|substring)\(/, `${f}: an ISO slice is the UTC day`);
    }
    for (const f of ["components/suppliers/PaySupplierForm.tsx", "components/suppliers/PayDeclarerForm.tsx", "components/suppliers/RecordPurchaseForm.tsx", "components/suppliers/RecordGoodsSettlementForm.tsx",
      "components/suppliers/DeclarerDispatchForm.tsx", "components/suppliers/RecordTransportForm.tsx", "components/suppliers/RecordTransportPaymentForm.tsx", "components/suppliers/TransportOpeningBalanceForm.tsx",
      "components/customers/RecordSaleForm.tsx", "components/customers/ReceiveCustomerPaymentForm.tsx", "components/expenses/NewExpenseForm.tsx", "components/expenses/ExpenseOpeningBalanceForm.tsx",
      "components/finance/AddConvertedUsdForm.tsx", "components/finance/OpeningBalanceForm.tsx", "components/branchProfit/BranchOpeningBalanceForm.tsx", "components/branches/ValuationForm.tsx",
      "components/branches/accounts/RecordBranchPaymentForm.tsx", "components/branches/accounts/RecordBranchGoodsSettlementForm.tsx", "components/branches/accounts/RecordBranchDispatchForm.tsx",
      "components/branches/accounts/RecordBranchToBranchPaymentForm.tsx", "components/branches/accounts/BranchGoodsOpeningBalanceForm.tsx", "components/branch-manager/BranchExpenseForm.tsx"]) {
      assert.match(code(f), /todayInZone\(tz\)/, `${f}: defaults to the canonical business date`);
    }
  });
  test("no file formats a live instant or a timestamp column with the UTC-getter business-date formatters, and no timestamp is filtered with business-date bounds", () => {
    for (const f of files) {
      if (["lib/businessDate.ts", "lib/format.ts"].includes(f)) continue;
      const src = code(f);
      assert.doesNotMatch(src, /\b(fmtDate|fmtDateInput|formatBusinessDate|formatBusinessDateInput)\(\s*new\s+Date\(\s*\)/, `${f}: business-date formatter on new Date()`);
      assert.doesNotMatch(src, /\b(fmtDate|fmtDateInput|formatBusinessDate|formatBusinessDateInput)\(\s*[\w.?!]*\b(?!lastPurchaseAt\b|lastPaymentAt\b)(\w+At|reminderDate)\s*[,)]/, `${f}: business-date formatter on a timestamp`);
      assert.doesNotMatch(src, /\b\w+At\s*:\s*\{[^}\n]*\b(parseBusinessDate|endOfBusinessDate)\(/, `${f}: a timestamp filtered with UTC-midnight bounds`);
    }
  });
  test("the repository's date audit — which CI runs and fails on — knows these leak classes and currently finds none", () => {
    const audit = read("scripts/dateTimeAudit.ts");
    for (const name of ["business-date formatter on a live instant", "business-date formatter on a timestamp field", "timestamp column filtered with business-date bounds", "process-local calendar getter", "calendar setter", "business-date column written with an instant"]) assert.ok(audit.includes(name), name);
    assert.match(read(".github/workflows/ci.yml"), /npm run audit:datetime/);
    const out = execFileSync("npx", ["tsx", "scripts/dateTimeAudit.ts"], { cwd: root, encoding: "utf8" });
    assert.match(out, /UNSAFE PATTERNS: none found/);
  });
  test("a deliberately bad line IS caught by the audit's patterns, and an inline-reviewed one is set aside", () => {
    const src = read("scripts/dateTimeAudit.ts");
    const patterns = [...src.matchAll(/^\s*re: (\/.+\/[a-z]*),$/gm)].map((m) => { const body = m[1]; const last = body.lastIndexOf("/"); return new RegExp(body.slice(1, last), body.slice(last + 1)); });
    const caught = (line: string) => patterns.some((re) => re.test(line));
    for (const bad of ["const today = fmtDateInput(new Date());", "<td>{fmtDate(row.createdAt)}</td>", "where: { createdAt: { gte: parseBusinessDate(from) } }", "const m = new Date().getMonth() + 1;", "next.setMonth(next.getMonth() + 1);", "data: { amount, date: new Date() }", "const d = x.toISOString().slice(0, 10);"]) assert.equal(caught(bad), true, bad);
    for (const good of ["const today = todayInZone(tz);", "<td>{formatLocalDate(row.createdAt, tz)}</td>", "where: { createdAt: { gte: startOfDayInZone(from, tz) } }", "date: parseBusinessDate(input.date),", "<td>{fmtDate(r.date)}</td>", "updatedAt: new Date(),"]) assert.equal(caught(good), false, good);
    assert.match(src, /INLINE_REVIEWED = \/\\\/\\\/\\s\*datetime-audit:\\s\*reviewed\\b\//);
  });
});

// ---- real database: the Audit Log filter and the stock-adjustment day, end to end ----------------
let dbAvailable = false, skipReason = "database not reachable";
const tag = `[test] bdc ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let ids: string[] = [];
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  const mk = (createdAt: string, n: string) => prisma.auditLog.create({ data: { action: "test", entity: "BusinessDateTest", detail: `${tag} ${n}`, createdAt: new Date(createdAt) } });
  ids = (await Promise.all([mk("2026-03-04T21:59:00Z", "23:59 CAT 4th"), mk("2026-03-04T22:30:00Z", "00:30 CAT 5th"), mk("2026-03-05T12:00:00Z", "14:00 CAT 5th"), mk("2026-03-05T21:59:00Z", "23:59 CAT 5th"), mk("2026-03-05T22:30:00Z", "00:30 CAT 6th")])).map((r) => r.id);
});
after(async () => { if (ids.length) await prisma.auditLog.deleteMany({ where: { id: { in: ids } } }); await prisma.$disconnect(); });

describe("6. Audit Log by business day (real database)", () => {
  test("From 5 Mar – To 5 Mar returns exactly the events of 5 Mar CAT — including 00:30 CAT, excluding 00:30 CAT on the 6th", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const rows = await prisma.auditLog.findMany({ where: { detail: { startsWith: tag }, createdAt: { gte: startOfDayInZone("2026-03-05", TZ), lte: endOfDayInZone("2026-03-05", TZ) } }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(rows.map((r) => r.detail.replace(`${tag} `, "")), ["00:30 CAT 5th", "14:00 CAT 5th", "23:59 CAT 5th"]);
    assert.deepEqual(rows.map((r) => formatLocalDate(r.createdAt, TZ)), ["05 Mar 2026", "05 Mar 2026", "05 Mar 2026"], "every returned row displays as the day that was asked for");
    // The old UTC-midnight bounds, for the record: they lose 00:30 CAT on the 5th and take 00:30 CAT on the 6th.
    const old = await prisma.auditLog.findMany({ where: { detail: { startsWith: tag }, createdAt: { gte: parseBusinessDate("2026-03-05"), lt: new Date(parseBusinessDate("2026-03-05").getTime() + 86_400_000) } }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(old.map((r) => r.detail.replace(`${tag} `, "")), ["14:00 CAT 5th", "23:59 CAT 5th", "00:30 CAT 6th"]);
  });
});
