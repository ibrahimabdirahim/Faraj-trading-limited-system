// The "Period" line of a report was read off the END of its subtitle, so a footnote appended there was printed as the period; "≈" has no glyph in the PDF font.
// Renders real PDFs through the export route and reads their text. Read-only apart from its own fixtures.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { noTestDatabase } from "./testDb";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "server-only") return {};
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {} }), headers: async () => new Map<string, string>() };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  return origLoad.call(this, request, ...rest);
};

const tag = `[test] pdfperiod ${Date.now()}`;
const made = { userId: "", branchId: "", categoryId: "", rateId: "" };
let ready = false;
const SKIP = "database not reachable";
const DAY = String.raw`\d{2} [A-Z][a-z]{2} \d{4}`;
// Every shape a report's period legitimately takes.
const PERIOD = new RegExp(`^(as of ${DAY}|As of ${DAY}|${DAY}|Cash Window ${DAY}|last \\d+ years \\(${DAY}|Week ending ${DAY}|[A-Z][a-z]+ \\d{4}|\\d{4}$|All branches$)`);
const SLUGS = "general daily weekly monthly annual custom inventory finance expense branch profit cash purchase payment goods-received goods-settlement outstanding-balance customer-balance central-stock declarer-stock declarer-balance branch-settlement branch-goods-settlement company-expense profit-monthly profit-branch profit-annual declaration transport declarer-payment declarer-dispatch customer-sales customer-payment".split(" ");

before(async () => {
  if (await noTestDatabase()) return;
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const user = await prisma.user.create({ data: { name: `${tag} admin`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: await bcrypt.hash("x-test-only", 4), roleId: role.id, allBranches: true } });
  made.userId = user.id;
  await prisma.session.create({ data: { token: tag, userId: user.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  token = tag;
  if (!(await prisma.exchangeRate.findFirst())) made.rateId = (await prisma.exchangeRate.create({ data: { rate: 2_000, effectiveAt: new Date("2026-01-01T00:00:00.000Z") } })).id;
  // A CDF goods opening balance has no exchange rate, so the footnote (with "≈") appears on the Branch Settlement Report.
  made.branchId = (await prisma.branch.create({ data: { name: `${tag} branch`, type: "branch" } })).id;
  await prisma.branchGoodsOpeningBalance.create({ data: { branchId: made.branchId, amountCdf: 123_000, amountUsd: 0, convention: "business", effectiveDate: new Date("2026-01-01T00:00:00.000Z") } });
  // An approved CDF expense saved without a rate does the same on the Expenses Report.
  made.categoryId = (await prisma.expenseCategory.create({ data: { name: `${tag} category` } })).id;
  await prisma.companyExpense.create({ data: { date: new Date("2026-01-02T00:00:00.000Z"), categoryId: made.categoryId, description: tag, currency: "CDF", amount: 5_000, status: "approved" } });
  ready = true;
});
after(async () => {
  M._load = origLoad;
  if (made.categoryId) { await prisma.companyExpense.deleteMany({ where: { categoryId: made.categoryId } }); await prisma.expenseCategory.delete({ where: { id: made.categoryId } }); }
  if (made.branchId) { await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: made.branchId } }); await prisma.branch.delete({ where: { id: made.branchId } }); }
  if (made.rateId) await prisma.exchangeRate.delete({ where: { id: made.rateId } });
  if (made.userId) { await prisma.auditLog.deleteMany({ where: { userId: made.userId } }); await prisma.session.deleteMany({ where: { userId: made.userId } }); await prisma.user.delete({ where: { id: made.userId } }); }
  await prisma.$disconnect();
});

// jsPDF writes uncompressed text as "(…) Tj" with ( ) \ escaped.
async function pdfLines(slug: string, query = ""): Promise<string[]> {
  const { GET } = await import("../app/api/reports/[type]/pdf/route");
  const res = await GET(new Request(`http://localhost/api/reports/${slug}/pdf?${query}`), { params: Promise.resolve({ type: slug }) });
  assert.equal(res.status, 200, `${slug} PDF`);
  const raw = Buffer.from(await res.arrayBuffer()).toString("latin1");
  return [...raw.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)].map((m) => m[1].replace(/\\([()\\])/g, "$1"));
}

describe("report Period line", () => {
  test("every report type shows a period, never a footnote or an explanation", async (t) => {
    if (!ready) return t.skip(SKIP);
    const { getReportTable, parseReportFilters } = await import("../lib/reports");
    const wrong: string[] = [];
    for (const slug of SLUGS) for (const query of ["", "from=2026-01-01&to=2026-02-28"]) {
      const { reportingPeriod } = await getReportTable(slug, parseReportFilters(new URLSearchParams(query)));
      if (!PERIOD.test(reportingPeriod) || /estimate|≈|FALLBACK|saved rate/.test(reportingPeriod)) wrong.push(`${slug} ${query || "(no dates)"}: ${reportingPeriod}`);
    }
    assert.deepEqual(wrong, []);
  });

  test("Branch Settlement PDF: the period is the date with its sign legend, and the footnote prints with a readable ~", async (t) => {
    if (!ready) return t.skip(SKIP);
    const lines = await pdfLines("branch-settlement");
    const period = lines.find((l) => l.startsWith("Period:")) ?? "";
    assert.match(period, new RegExp(`^Period: As of ${DAY} \\(Positive = branch owes Faraj, Negative = Faraj owes the branch\\)$`));
    const text = lines.join(" ");
    assert.match(text, /CDF with no stored exchange rate/);
    assert.match(text, /\(~ an estimate/);
    assert.ok(!lines.some((l) => l.includes("\u0000") || l.includes('"H')), "no glyph-less characters");
  });

  test("Expenses PDF: the period is the date range and the rate footnote stays below the table", async (t) => {
    if (!ready) return t.skip(SKIP);
    const lines = await pdfLines("company-expense", "from=2026-01-01&to=2026-02-28");
    assert.equal(lines.find((l) => l.startsWith("Period:")), "Period: 01 Jan 2026 to 28 Feb 2026");
    assert.match(lines.join(" "), /no saved rate/);
  });
});
