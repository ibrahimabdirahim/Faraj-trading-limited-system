// READ-ONLY production dry run for the payment-charge reclassification ("Bank & Transaction Charges" -> "Operating Expenses", 2026-11-17).
// SELF-CONTAINED: needs only lib/db (already in production). Every query goes through a guard that allows findMany / groupBy / count / aggregate and throws on anything else.
// Nothing is written, no migration is run. Credentials, hosts and connection strings are never printed.
import { prisma as rawPrisma } from "../lib/db";
import { fmtDateInput } from "../lib/format";

const OLD = "Bank & Transaction Charges", NEW = "Operating Expenses";
const SOURCES = ["supplierPayment", "declarerPayment", "transportPayment", "driverPayment", "branchPayment", "branchCashGiven", "branchToBranchPayment"];
const READ_OPS = new Set(["findMany", "findFirst", "findUnique", "groupBy", "count", "aggregate"]);
let blocked = 0;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const prisma = new Proxy(rawPrisma as any, { get(t, model) { const d = t[model]; if (typeof model !== "string" || model.startsWith("$") || d === null || typeof d !== "object") return typeof d === "function" ? d.bind(t) : d;
  return new Proxy(d, { get(dt, op) { const f = dt[op]; if (typeof f !== "function") return f; return (...a: unknown[]) => { if (!READ_OPS.has(String(op))) { blocked++; throw new Error("BLOCKED non-read operation " + model + "." + String(op)); } return f.apply(dt, a); }; } }); } }) as typeof rawPrisma;
const n = (x: number) => Math.round(x * 100) / 100;
const day = (d: Date) => fmtDateInput(d); // stored business dates are UTC-anchored

async function main() {
  console.log("PAYMENT-CHARGE RECLASSIFICATION — READ-ONLY DRY RUN\n");
  const cats = await prisma.expenseCategory.findMany({ select: { id: true, name: true, status: true, _count: { select: { expenses: true } } }, orderBy: { name: "asc" } });
  console.log("Existing categories (name · status · expenses):"); for (const c of cats) console.log(`  ${c.name} · ${c.status} · ${c._count.expenses}`);
  const oldCat = cats.find((c) => c.name === OLD), newCat = cats.find((c) => c.name === NEW);
  console.log(`\nSource category "${OLD}": ${oldCat ? "found" : "NOT FOUND — nothing to do"}`);
  console.log(`Proposed destination "${NEW}": ${newCat ? `EXISTS (status ${newCat.status}, ${newCat._count.expenses} expense row(s)) — it would be reused${newCat.status !== "Active" ? "; NOTE it is not Active" : ""}` : "does not exist — it would be created on apply"}`);
  if (!oldCat) return;

  const rows = await prisma.companyExpense.findMany({ where: { categoryId: oldCat.id }, select: { id: true, seq: true, date: true, amount: true, currency: true, status: true, sourceType: true, sourceId: true, description: true, affectsBranchBalance: true, branchId: true } });
  const system = rows.filter((r) => r.sourceType && SOURCES.includes(r.sourceType)), manual = rows.filter((r) => !r.sourceType), unknownSrc = rows.filter((r) => r.sourceType && !SOURCES.includes(r.sourceType));
  console.log(`\nRows in "${OLD}": ${rows.length}\n  would be reclassified (system-generated payment charges): ${system.length}\n  EXCLUDED — manually entered (no source link): ${manual.length}\n  EXCLUDED — unrecognised sourceType: ${unknownSrc.length}`);

  const grp = (list: typeof rows, key: (r: (typeof rows)[number]) => string) => { const m = new Map<string, { n: number; amt: number }>(); for (const r of list) { const k = key(r); const e = m.get(k) ?? { n: 0, amt: 0 }; e.n++; e.amt += r.amount; m.set(k, e); } return [...m].sort(); };
  console.log("\nTo be reclassified — by currency / status (count, amount):"); for (const [k, v] of grp(system, (r) => `${r.currency} / ${r.status}`)) console.log(`  ${k}: ${v.n} row(s), ${n(v.amt)}`);
  console.log("To be reclassified — by source type:"); for (const [k, v] of grp(system, (r) => r.sourceType ?? "—")) console.log(`  ${k}: ${v.n} row(s)`);
  console.log("To be reclassified — by currency, APPROVED only (what Expenses/Cash currently count):"); for (const [k, v] of grp(system.filter((r) => r.status === "approved"), (r) => r.currency)) console.log(`  ${k}: ${v.n} row(s), ${n(v.amt)}`);
  const dates = system.map((r) => r.date.getTime()).sort((a, b) => a - b); if (dates.length) console.log(`Date range of affected rows: ${day(new Date(dates[0]))} … ${day(new Date(dates[dates.length - 1]))}`);

  console.log("\nExcluded rows (first 25):"); for (const r of [...manual, ...unknownSrc].slice(0, 25)) console.log(`  #${r.seq} ${day(r.date)} ${r.currency} ${n(r.amount)} ${r.status} src=${r.sourceType ?? "none"} "${r.description.slice(0, 60)}"`);

  // Duplicates / ambiguity. (sourceType, sourceId) is UNIQUE in the schema, so a true duplicate link cannot exist — verified anyway.
  const links = new Map<string, number>(); for (const r of system) { const k = `${r.sourceType}|${r.sourceId}`; links.set(k, (links.get(k) ?? 0) + 1); }
  console.log(`\nDuplicate source links (same payment charged twice): ${[...links.values()].filter((v) => v > 1).length}`);
  const twins = new Map<string, number>(); for (const r of system) { const k = `${day(r.date)}|${r.currency}|${r.amount}|${r.description}`; twins.set(k, (twins.get(k) ?? 0) + 1); }
  const tw = [...twins].filter(([, v]) => v > 1); console.log(`Ambiguous look-alikes (same date, currency, amount and description, DIFFERENT payments): ${tw.length} group(s)`); for (const [k, v] of tw.slice(0, 15)) console.log(`  ${v} × ${k.slice(0, 110)}`);
  console.log(`Charge rows that are not approved (they keep their status; they count nowhere today): ${system.filter((r) => r.status !== "approved").length}`);
  console.log(`Charge rows attached to a branch (affectsBranchBalance stays as saved): ${system.filter((r) => r.branchId).length}; with affectsBranchBalance=true: ${system.filter((r) => r.affectsBranchBalance).length}`);

  const ob = await prisma.expenseOpeningBalance.groupBy({ by: ["categoryId"], where: { categoryId: { in: [oldCat.id, ...(newCat ? [newCat.id] : [])] } }, _count: { _all: true } });
  console.log(`\nExpense opening-balance records on these categories: ${ob.map((o) => `${o.categoryId === oldCat.id ? OLD : NEW}=${o._count._all}`).join(", ") || "none"} (they stay on their category; only the moved charge rows change category, so per-category Opening/Period/Ending shift by exactly the moved amounts and the company-wide expense total does not change)`);

  console.log("\nInvariant to compare after any future apply — approved company expenses, ALL categories, by currency:");
  for (const c of ["CDF", "USD"]) { const a = await prisma.companyExpense.aggregate({ where: { status: "approved", currency: c }, _sum: { amount: true }, _count: { _all: true } }); console.log(`  ${c}: ${a._count._all} row(s), ${n(a._sum.amount ?? 0)}`); }
  console.log(`\nWrite operations blocked by the guard: ${blocked} (must be 0). Nothing was changed.`);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; }).finally(() => rawPrisma.$disconnect());
