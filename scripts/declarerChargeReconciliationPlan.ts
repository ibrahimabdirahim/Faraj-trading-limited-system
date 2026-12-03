// READ-ONLY reconciliation plan for the definitive Declarer workflow (2026-12-03): PURCHASE = declaration charge, dispatch = inventory only.
//
//   npx tsx scripts/declarerChargeReconciliationPlan.ts          (reads DATABASE_URL; refuses anything that is not a local test database unless ALLOW_NON_LOCAL=1 — never point it at production by habit)
//
// It changes NOTHING. For every declarer it compares, per currency, what each source says is owed:
//   · purchases recorded BEFORE the rule (declarationOnPurchase = false): their full declaration value (quantity × declaration value per line) …
//   · … against what approved dispatches already ESTABLISHED as charges (kept as history, never rewritten) …
//   · … leaving the amount of those purchases that no source has charged (goods not yet dispatched): that is what a reviewed backfill would add.
// Purchases recorded under the new rule (declarationOnPurchase = true) are listed separately and are never also dispatch-charged.
// A backfill (setting declarationOnPurchase = true on a legacy purchase) is NOT performed here: it would also have to retire the dispatch charges already established on that purchase,
// otherwise the same goods are charged twice. Decide per purchase from this report, review it with the owner, then run it deliberately.
import "./ensureServerOnlyStub";
import { prisma } from "../lib/db";
import { getDeclarerCharges } from "../lib/declarers";

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  if (process.env.ALLOW_NON_LOCAL !== "1" && !(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { console.error("Refusing: DATABASE_URL is not a local test database."); process.exit(2); }
  const declarers = await prisma.declarer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } });
  const charges = await getDeclarerCharges(declarers.map((d) => d.id));
  const money = (m: Map<string, number>) => [...m].map(([c, v]) => `${v.toLocaleString("en-US")} ${c}`).join(" + ") || "0";
  const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);
  for (const d of declarers) {
    const purchases = await prisma.supplierPurchase.findMany({ where: { declarerId: d.id, voidedAt: null }, select: { id: true, date: true, currency: true, declarationOnPurchase: true, lines: { select: { quantity: true, declarationFee: true } } }, orderBy: { date: "asc" } });
    const legacy = new Map<string, number>(), onPurchase = new Map<string, number>(), established = new Map<string, number>(), purchaseCharged = new Map<string, number>();
    for (const p of purchases) for (const l of p.lines) add(p.declarationOnPurchase ? onPurchase : legacy, p.currency, l.quantity * l.declarationFee);
    for (const c of charges.get(d.id) ?? []) add(c.purchaseId ? purchaseCharged : established, c.currency, c.amount);
    const uncharged = new Map<string, number>();
    for (const [c, v] of legacy) uncharged.set(c, v - (established.get(c) ?? 0));
    console.log(`\n${d.name}  (${d.id})`);
    console.log(`  purchases under the new rule (charged at purchase) : ${money(onPurchase)}   → charged: ${money(purchaseCharged)}`);
    console.log(`  purchases before the rule — declaration value       : ${money(legacy)}`);
    console.log(`  charges established by approved dispatches (history): ${money(established)}`);
    console.log(`  legacy goods no source has charged                  : ${money(uncharged)}   ← what a reviewed backfill would add; NOT applied`);
  }
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
