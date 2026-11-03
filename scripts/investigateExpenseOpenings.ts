// READ-ONLY investigation (expense opening balances). Only SELECTs. Usage (Render Shell): npx tsx scripts/investigateExpenseOpenings.ts
import { prisma } from "../lib/db";
import { fmtDateInput } from "../lib/format";
import { expenseBalanceEffect } from "../lib/expenses";
const f = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const d = (x: Date) => fmtDateInput(x);
type E = { id: string; seq: number; date: Date; amount: number; currency: string; categoryId: string; branchId: string | null; affectsBranchBalance: boolean; balanceEffect: string; description: string; createdAt: Date };
(async () => {
  console.log("DB:", (process.env.DATABASE_URL ?? "").replace(/\/\/[^@]*@/, "//***@"));
  const [os, es] = await Promise.all([
    prisma.expenseOpeningBalance.findMany({ include: { category: { select: { name: true } }, branch: { select: { name: true } }, createdBy: { select: { name: true } }, updatedBy: { select: { name: true } } } }),
    prisma.companyExpense.findMany({ where: { status: "approved" }, select: { id: true, seq: true, date: true, amount: true, currency: true, categoryId: true, branchId: true, affectsBranchBalance: true, balanceEffect: true, description: true, createdAt: true } }) as unknown as Promise<E[]>,
  ]);
  const eff = (e: E) => (e.affectsBranchBalance ? -e.amount : expenseBalanceEffect(e));
  const kind = (e: E) => (e.affectsBranchBalance ? "Settlement" : e.balanceEffect === "decrease" ? "General-Decrease" : "General");
  const key = (c: string, b: string | null, cur: string) => `${c}|${b ?? ""}|${cur}`;
  const openKeys = new Set(os.map((o) => key(o.categoryId, o.branchId, o.currency)));
  const T: Record<string, { opening: number; A: number; B: number; early: number; earlyCount: number }> = { CDF: { opening: 0, A: 0, B: 0, early: 0, earlyCount: 0 }, USD: { opening: 0, A: 0, B: 0, early: 0, earlyCount: 0 } };
  const flagged = new Set<string>();
  for (const o of os.sort((a, b) => a.category.name.localeCompare(b.category.name) || (a.branch?.name ?? "").localeCompare(b.branch?.name ?? ""))) {
    const mine = es.filter((e) => key(e.categoryId, e.branchId, e.currency) === key(o.categoryId, o.branchId, o.currency));
    const early = mine.filter((e) => e.date < o.effectiveDate), after = mine.filter((e) => e.date >= o.effectiveDate);
    const sum = (r: E[]) => r.reduce((a, e) => a + eff(e), 0);
    const A = o.amount + sum(mine), B = o.amount + sum(after);
    const t = T[o.currency] ?? (T[o.currency] = { opening: 0, A: 0, B: 0, early: 0, earlyCount: 0 });
    t.opening += o.amount; t.A += A; t.B += B; t.early += sum(early); t.earlyCount += early.length;
    for (const e of early) flagged.add(e.id);
    console.log(`\n== ${o.category.name} [${o.categoryId}] | ${o.branch?.name ?? "Head Office"} [${o.branchId ?? "-"}] | ${o.currency}`);
    console.log(`   opening ${f(o.amount)} effective ${d(o.effectiveDate)} | created ${o.createdAt.toISOString()} by ${o.createdBy?.name ?? "?"} | updated ${o.updatedAt.toISOString()} by ${o.updatedBy?.name ?? "-"} | notes: ${o.notes || "-"}`);
    console.log(`   matching approved expenses: ${mine.length} | before effective date: ${early.length} (signed ${f(sum(early))}) | on/after: ${after.length} (signed ${f(sum(after))})`);
    console.log(`   Scenario A (current rule) ending ${f(A)} | Scenario B (cutoff) ending ${f(B)} | difference (possible double count) ${f(A - B)}`);
    for (const e of early) console.log(`     before: EXP#${e.seq} ${d(e.date)} (recorded ${d(e.createdAt)}) ${kind(e)} ${f(e.amount)} ${e.currency} signed ${f(eff(e))} — ${e.description.slice(0, 60)}`);
    const recordedAfterOpening = early.filter((e) => e.createdAt > o.createdAt);
    if (early.length) console.log(`   of those, recorded AFTER the opening balance was created: ${recordedAfterOpening.length} (an expense entered after the opening existed cannot have been inside it unless back-dated knowingly)`);
    const au = await prisma.auditLog.findMany({ where: { entity: { contains: "Opening" }, detail: { contains: o.category.name } }, orderBy: { createdAt: "asc" }, select: { createdAt: true, action: true, entity: true, detail: true, user: { select: { name: true } } } });
    for (const a of au) console.log(`     AUDIT ${a.createdAt.toISOString()} ${a.user?.name ?? "?"} ${a.action} ${a.entity}: ${a.detail.slice(0, 160)}`);
  }
  const noOpeningKey = es.filter((e) => !openKeys.has(key(e.categoryId, e.branchId, e.currency)));
  console.log(`\n== Approved expenses whose category+branch+currency has NO opening balance: ${noOpeningKey.length} (never 'before an opening')`);
  console.log(`== Expenses dated before THEIR OWN opening (exact key): ${flagged.size}`);
  for (const [c, t] of Object.entries(T)) console.log(`   ${c}: openings ${f(t.opening)} | earlier-dated expenses ${t.earlyCount} signed ${f(t.early)} | ending A ${f(t.A)} | ending B ${f(t.B)} | exposure (A − B) ${f(t.A - t.B)}`);
  process.exit(0);
})();
