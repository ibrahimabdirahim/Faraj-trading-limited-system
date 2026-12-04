// READ-ONLY audit (2026-12-04): for EVERY declarer, Closing Balance = Opening + Purchases − Payments, recomputed from the raw records (purchases, approved payments, opening balance — dispatches are never read)
// and compared with each place the app shows a Declarer balance: list, detail, balance-only, as-of today, and the full-history statement closing (both currencies, detailed and summary). It also reports how many
// dispatches / stored dispatch charges / pre-flag purchases exist (all ignored by design) and that no statement row mentions a dispatch or Goods Received. Writes NOTHING.
//   npx tsx scripts/verifyDeclarerLedger.ts          (local test DB only unless ALLOW_NON_LOCAL=1 — pass it deliberately, report only)
import "./ensureServerOnlyStub";
import { prisma } from "../lib/db";
import { foldDeclarerBalance, relevantSince, getDeclarerBalanceOnly, getDeclarersWithBalances, getDeclarerDetail, getDeclarerBalancesAsOf } from "../lib/declarers";
import { openingAmountsAsOf } from "../lib/openingEligibility";
import { businessDayEndNow } from "../lib/timezone";
import { getDeclarerStatement } from "../lib/statementReport";
import { summarizeStatement } from "../lib/statementSummary";

const n = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 2 });
const same = (a: number, b: number) => Math.abs(a - b) < 1e-6;

(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (process.env.ALLOW_NON_LOCAL !== "1" && !(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { console.error("Refusing: DATABASE_URL is not a local test database."); process.exit(2); }
  const declarers = await prisma.declarer.findMany({
    orderBy: { name: "asc" },
    select: {
      id: true, name: true, openingBalance: true,
      payments: { where: { status: "approved" }, select: { date: true, amountCdf: true, amountUsd: true, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: true } },
      purchases: { where: { voidedAt: null }, select: { date: true, currency: true, exchangeRate: true, declarationOnPurchase: true, lines: { select: { quantity: true, declarationFee: true } } } },
      dispatches: { where: { status: "approved" }, select: { id: true, declarationAllocation: true } },
    },
  });
  const list = new Map((await getDeclarersWithBalances()).map((d) => [d.id, d]));
  const asOf = await businessDayEndNow();
  const asOfNow = new Map((await getDeclarerBalancesAsOf(asOf)).map((d) => [d.id, d]));
  let bad = 0;
  console.log("declarer".padEnd(22), "purch".padStart(5), "pay".padStart(4), "disp(ignored)".padStart(13), "closing FC".padStart(16), "closing USD".padStart(13), " result");
  for (const d of declarers) {
    const fees = d.purchases.flatMap((p) => p.lines.filter((l) => l.declarationFee > 0 && l.quantity > 0).map((l) => ({ date: p.date, amount: l.quantity * l.declarationFee, currency: p.currency, exchangeRate: p.exchangeRate })));
    const expected = foldDeclarerBalance(relevantSince(fees, d.openingBalance), relevantSince(d.payments, d.openingBalance), openingAmountsAsOf(d.openingBalance, asOf));
    const problems: string[] = [];
    const check = (label: string, cdf: number | undefined, usd: number | undefined) => { if (cdf === undefined || usd === undefined || !same(cdf, expected.balanceCdf) || !same(usd, expected.balanceUsd)) problems.push(`${label}: ${cdf === undefined ? "n/a" : `${n(cdf)} / ${n(usd ?? 0)}`}`); };
    const only = await getDeclarerBalanceOnly(d.id); check("balance-only", only?.balanceCdf, only?.balanceUsd);
    const row = list.get(d.id); check("list", row?.balanceCdf, row?.balanceUsd);
    const detail = await getDeclarerDetail(d.id); check("detail", detail?.balanceCdf, detail?.balanceUsd);
    const as = asOfNow.get(d.id); check("as-of today", as?.balanceCdf, as?.balanceUsd);
    const st = await getDeclarerStatement({ declarerId: d.id, from: new Date("2000-01-01T00:00:00Z"), to: new Date(asOf.getTime() + 86_400_000) });
    const cdf = st?.statements.find((s) => s.currency === "CDF"), usd = st?.statements.find((s) => s.currency === "USD");
    check("statement (detailed)", cdf?.closingBalance, usd?.closingBalance);
    check("statement (summary)", cdf && summarizeStatement(cdf).closingBalance, usd && summarizeStatement(usd).closingBalance);
    const rows = [...(cdf?.rows ?? []), ...(usd?.rows ?? [])];
    const leaked = rows.filter((r) => /Dispatch|Goods Received/i.test(r.description) || /^dispatch:/.test(r.txn ?? "")).length;
    if (leaked) problems.push(`${leaked} dispatch / Goods Received row(s) in the statement`);
    const debits = (s: typeof cdf) => (s?.rows ?? []).reduce((a, r) => a + r.debit, 0), credits = (s: typeof cdf) => (s?.rows ?? []).reduce((a, r) => a + r.credit, 0);
    for (const [label, s] of [["FC", cdf], ["USD", usd]] as const) if (s && !same(s.openingBalance - debits(s) + credits(s), s.closingBalance)) problems.push(`${label}: opening − debits + credits ≠ closing`);
    if (problems.length) bad++;
    console.log(d.name.slice(0, 21).padEnd(22), String(d.purchases.length).padStart(5), String(d.payments.length).padStart(4), String(d.dispatches.length).padStart(13), n(expected.balanceCdf).padStart(16), n(expected.balanceUsd).padStart(13), problems.length ? ` ✖ ${problems.join(" | ")}` : " ✔ all readers agree");
  }
  console.log(`\n${declarers.length} declarer(s) checked, ${bad} with a discrepancy. Nothing was written.`);
  await prisma.$disconnect(); process.exit(bad ? 1 : 0);
})();
