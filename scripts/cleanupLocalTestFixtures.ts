// LOCAL test-fixture cleanup — DRY RUN by default; writes only with --apply, and only against a local TEST database (refuses any other DATABASE_URL, never run against production).
// It removes ONLY records that are positively disposable: carry the suites' "[test]" marker AND have no dependent row anywhere (every foreign key to them re-counted inside the transaction), so no
// financial balance, stock quantity, cash figure, statement or audit record can change:
//   • "[test]" Products with no stock receipt / movement / purchase / sale / dispatch / price-change reference;
//   • "[test]" Customers with no sale, payment or opening balance;
//   • the "[test] audit…" User and the notifications addressed to that user only.
// DELIBERATELY KEPT (reported, never deleted): customers that carry sales, branches that carry a daily report, AuditLog rows (history), SavedStatement / GeneratedReport rows, and notifications to real users.
//   npx tsx scripts/cleanupLocalTestFixtures.ts            (dry run — prints exactly what would be removed)
//   npx tsx scripts/cleanupLocalTestFixtures.ts --apply    (performs it in ONE transaction; aborts and rolls back on any foreign-key problem)
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/db";

const url = process.env.DATABASE_URL ?? "";
if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { console.error("Refusing: DATABASE_URL does not look like a local test database."); process.exit(2); }
const APPLY = process.argv.includes("--apply");

// Every model with a foreign key into `target`, as [delegate, fkField] — derived from the Prisma schema so a new relation can never be missed.
function referencing(target: string): { delegate: string; fk: string }[] {
  const out: { delegate: string; fk: string }[] = [];
  for (const m of Prisma.dmmf.datamodel.models) for (const f of m.fields) if (f.kind === "object" && f.type === target && f.relationFromFields?.length) out.push({ delegate: m.name.charAt(0).toLowerCase() + m.name.slice(1), fk: f.relationFromFields[0] });
  return out;
}
type Tx = Prisma.TransactionClient;
async function dependents(tx: Tx, target: string, ids: string[], ignore: string[] = []): Promise<Record<string, number>> {
  const found: Record<string, number> = {};
  for (const { delegate, fk } of referencing(target)) {
    if (ignore.includes(delegate)) continue;
    const n = await (tx as unknown as Record<string, { count: (a: unknown) => Promise<number> }>)[delegate].count({ where: { [fk]: { in: ids } } });
    if (n > 0) found[`${delegate}.${fk}`] = n;
  }
  return found;
}

async function main() {
  console.log(APPLY ? "APPLY mode — one transaction" : "DRY RUN — nothing is written");
  await prisma.$transaction(async (tx) => {
    const products = await tx.product.findMany({ where: { name: { contains: "[test]" } }, select: { id: true, name: true } });
    const productDeps = await dependents(tx, "Product", products.map((p) => p.id)); const prodSafe = Object.keys(productDeps).length === 0;
    console.log(`Products: ${products.length} marked; dependents ${JSON.stringify(productDeps)} → ${prodSafe ? "SAFE to remove" : "KEPT (has dependents)"}`);

    const customers = await tx.customer.findMany({ where: { name: { contains: "[test]" } }, select: { id: true, name: true } });
    const custSafe: string[] = []; const custKept: string[] = [];
    for (const c of customers) { const d = await dependents(tx, "Customer", [c.id]); (Object.keys(d).length === 0 ? custSafe : custKept).push(c.id); }
    console.log(`Customers: ${customers.length} marked; ${custSafe.length} with NO dependents → remove; ${custKept.length} carry sales/payments → KEPT`);

    const users = await tx.user.findMany({ where: { OR: [{ name: { contains: "[test]" } }, { email: { contains: "[test]" } }] }, select: { id: true, name: true } });
    const userDeps = await dependents(tx, "User", users.map((u) => u.id), ["notification"]); const userSafe = Object.keys(userDeps).length === 0;
    const notes = userSafe ? await tx.notification.count({ where: { userId: { in: users.map((u) => u.id) } } }) : 0;
    console.log(`Users: ${users.length} marked (${users.map((u) => u.name).join(", ")}); other dependents ${JSON.stringify(userDeps)} → ${userSafe ? `SAFE; ${notes} notifications addressed only to it go with it` : "KEPT"}`);

    const branches = await tx.branch.findMany({ where: { name: { contains: "[test]" } }, select: { id: true } }); const branchDeps = await dependents(tx, "Branch", branches.map((b) => b.id));
    console.log(`Branches: ${branches.length} marked; dependents ${JSON.stringify(branchDeps)} → KEPT (a daily report / ledger row points at them)`);
    console.log("Also kept: AuditLog rows (history), SavedStatement, GeneratedReport, notifications to real users.");

    if (!APPLY) return;
    if (prodSafe && products.length) console.log("deleted products", (await tx.product.deleteMany({ where: { id: { in: products.map((p) => p.id) } } })).count);
    if (custSafe.length) console.log("deleted customers", (await tx.customer.deleteMany({ where: { id: { in: custSafe } } })).count);
    if (userSafe && users.length) { await tx.notification.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } }); await tx.session.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } }); console.log("deleted users", (await tx.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } })).count); }
  }, { timeout: 60_000 });
  console.log(APPLY ? "Done." : "Dry run complete — rerun with --apply to perform it.");
}
main().catch((e) => { console.error("ABORTED (rolled back):", e instanceof Error ? e.message : e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
