// READ-ONLY inventory of leftover local test fixtures: every row, in every model, whose text columns carry the test suites' "[test]" marker (or the browser audits' "ZZ…" tags on user / name columns).
// It only ever SELECTs (findMany / count) — never writes. Run against the LOCAL test database only; it refuses any other DATABASE_URL.
//   npx tsx scripts/listTestFixtures.ts            (counts per model + a few examples)
//   npx tsx scripts/listTestFixtures.ts --all      (every matched id)
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/db";

const url = process.env.DATABASE_URL ?? "";
if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { console.error("Refusing: DATABASE_URL does not look like a local test database."); process.exit(2); }
const ALL = process.argv.includes("--all");
const MARKERS = ["[test]"];
const TAGGED = [/^ZZ[A-Z]{2}\d{4,}/];

async function main() {
  const models = Prisma.dmmf.datamodel.models;
  let total = 0;
  for (const m of models) {
    const strCols = m.fields.filter((f) => f.kind === "scalar" && f.type === "String" && !f.isList).map((f) => f.name);
    if (strCols.length === 0) continue;
    const delegate = (prisma as unknown as Record<string, { findMany: (a: unknown) => Promise<Record<string, unknown>[]> }>)[m.name.charAt(0).toLowerCase() + m.name.slice(1)];
    if (!delegate) continue;
    const idCol = m.fields.find((f) => f.isId)?.name ?? "id";
    let rows: Record<string, unknown>[];
    try { rows = await delegate.findMany({ where: { OR: strCols.flatMap((c) => MARKERS.map((k) => ({ [c]: { contains: k } }))) }, take: 5000 }); } catch { continue; }
    rows = rows.concat([]);
    const hit = rows.filter((r) => strCols.some((c) => MARKERS.some((k) => String(r[c] ?? "").includes(k)) || TAGGED.some((re) => re.test(String(r[c] ?? "")))));
    if (hit.length === 0) continue;
    total += hit.length;
    const label = (r: Record<string, unknown>) => String(r.name ?? r.transporterName ?? r.email ?? r.description ?? r.notes ?? r[idCol]).slice(0, 70);
    console.log(`${m.name.padEnd(30)} ${String(hit.length).padStart(5)}   e.g. ${hit.slice(0, 2).map(label).join(" | ")}`);
    if (ALL) for (const r of hit) console.log(`    ${String(r[idCol])}  ${label(r)}`);
  }
  console.log(`\nTOTAL rows carrying a test marker: ${total}.`);

  // Dependents of the fixture ROOT records (User / Branch / Product / Customer): every model holding a foreign key to them, with the number of rows that point at a fixture root.
  console.log("\nRows referencing a fixture root (direct foreign keys) — what a cleanup would also have to remove or would block on:");
  const roots: Record<string, string[]> = {};
  for (const root of ["User", "Branch", "Product", "Customer", "Supplier", "Declarer"]) {
    const d = (prisma as unknown as Record<string, { findMany: (a: unknown) => Promise<{ id: string; name?: string; email?: string }[]> }>)[root.charAt(0).toLowerCase() + root.slice(1)];
    const rs = await d.findMany({ where: root === "User" ? { OR: [{ name: { contains: "[test]" } }, { email: { contains: "[test]" } }, { name: { startsWith: "ZZ" } }] } : { name: { contains: "[test]" } }, select: { id: true } });
    roots[root] = rs.map((r) => r.id);
  }
  for (const m of models) for (const f of m.fields) {
    if (f.kind !== "object" || !f.relationFromFields?.length || !roots[f.type]?.length) continue;
    const fk = f.relationFromFields[0]; const delegate = (prisma as unknown as Record<string, { count: (a: unknown) => Promise<number> }>)[m.name.charAt(0).toLowerCase() + m.name.slice(1)]; if (!delegate) continue;
    let n = 0; try { n = await delegate.count({ where: { [fk]: { in: roots[f.type] } } }); } catch { continue; }
    if (n > 0) console.log(`  ${m.name}.${fk} → ${f.type}: ${n}`);
  }
  console.log("\nNothing was written.");
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
