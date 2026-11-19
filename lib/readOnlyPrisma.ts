// Installs the READ-ONLY Prisma client for diagnostic scripts (scripts/transportPayableReconciliation.ts keeps its own inline copy; scripts/transportInvestigation.ts uses this).
// MUST be called BEFORE lib/db (or any module that imports it) is loaded: lib/db reuses globalThis.prisma when present, so every app loader then runs through the guard.
// Imports no app module on purpose. Never prints or returns the connection string.
import { readOnlyViolation } from "./readOnlyGuard";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyClient = any;

export function installReadOnlyPrisma(databaseUrl: string): { client: AnyClient; blocked: string[] } {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PrismaClient } = require("@prisma/client") as typeof import("@prisma/client");
  const blocked: string[] = [];
  // No datasource override when the variable is unset: Prisma then reads .env itself (a local run).
  const options = databaseUrl ? { datasources: { db: { url: databaseUrl } } } : undefined;
  const client = new PrismaClient(options as never).$extends({
    query: {
      $allOperations({ model, operation, args, query }) {
        const why = readOnlyViolation(operation, args);
        if (why) { blocked.push(`${model ?? "raw"}.${operation}`); throw new Error(`READ-ONLY GUARD: blocked ${model ?? "raw"}.${operation} (${why})`); }
        return query(args);
      },
    },
  });
  (globalThis as unknown as { prisma: unknown }).prisma = client;
  return { client, blocked };
}

// The nine start-up probes, in order. Each is attempted through the client the app loaders will use. The id matches no row, and a blocked probe never reaches the database anyway.
export type ProbeResult = { n: number; name: string; operation: string; expected: string; blockedByGuard: boolean; actual: string };
const PROBE_ID = "__read_only_guard_probe__";
function probeList(prisma: AnyClient): { name: string; operation: string; run: () => Promise<unknown> }[] {
  return [
    { name: "model create", operation: "auditLog.create", run: () => prisma.auditLog.create({ data: { action: "probe" } }) },
    { name: "model update", operation: "transport.updateMany", run: () => prisma.transport.updateMany({ where: { id: PROBE_ID }, data: { notes: "x" } }) },
    { name: "model delete", operation: "transportPayment.deleteMany", run: () => prisma.transportPayment.deleteMany({ where: { id: PROBE_ID } }) },
    { name: "model upsert", operation: "driverPayment.upsert", run: () => prisma.driverPayment.upsert({ where: { id: PROBE_ID }, create: {}, update: {} }) },
    { name: "write inside an interactive transaction", operation: "transport.deleteMany (in $transaction)", run: () => prisma.$transaction(async (tx: AnyClient) => { await tx.transport.deleteMany({ where: { id: PROBE_ID } }); }) },
    { name: "raw execute (tagged template)", operation: "$executeRaw", run: () => prisma.$executeRaw`DELETE FROM "Transport" WHERE id = ${PROBE_ID}` },
    { name: "raw execute (unsafe string)", operation: "$executeRawUnsafe", run: () => prisma.$executeRawUnsafe(`DELETE FROM "Transport" WHERE id = '${PROBE_ID}'`) },
    { name: "raw DELETE through a query", operation: "$queryRawUnsafe", run: () => prisma.$queryRawUnsafe(`DELETE FROM "Transport" WHERE id = '${PROBE_ID}' RETURNING id`) },
    { name: "raw CTE write through a query", operation: "$queryRawUnsafe", run: () => prisma.$queryRawUnsafe(`WITH d AS (DELETE FROM "Transport" WHERE id = '${PROBE_ID}' RETURNING id) SELECT * FROM d`) },
  ];
}
// Runs ALL nine probes. A probe counts as BLOCKED only when the guard itself refused it: it threw "READ-ONLY GUARD" AND exactly one new entry was recorded in `blocked` (the runtime log).
// Afterwards `blocked` is emptied, so the runtime counter starts at 0 and counts ONLY attempts made after the safety check — the probes are reported here, never mixed into that counter.
export async function runStartupProbes(prisma: AnyClient, blocked: string[]): Promise<ProbeResult[]> {
  const out: ProbeResult[] = []; let n = 0;
  for (const p of probeList(prisma)) {
    n++; const before = blocked.length; let actual = "NOT BLOCKED — the operation ran"; let byGuard = false;
    try { await p.run(); } catch (e) {
      const msg = String((e as Error).message);
      if (/READ-ONLY GUARD/.test(msg)) { byGuard = blocked.length === before + 1; actual = byGuard ? `refused by the guard (${msg.replace(/^.*READ-ONLY GUARD: /, "").slice(0, 90)})` : "guard message seen but not recorded exactly once"; }
      else actual = `failed for another reason, NOT by the guard: ${msg.slice(0, 80)}`;
    }
    out.push({ n, name: p.name, operation: p.operation, expected: "refused by the read-only guard before reaching the database", blockedByGuard: byGuard, actual });
  }
  blocked.length = 0;
  return out;
}
// Back-compat helper (tests): the names of probes that were NOT blocked (empty = all nine blocked).
export async function verifyGuardBlocksWrites(prisma: AnyClient): Promise<string[]> {
  const res: string[] = []; // judged by the thrown guard message only (no shared log)
  for (const p of probeList(prisma)) { try { await p.run(); res.push(p.name); } catch (e) { if (!/READ-ONLY GUARD/.test(String((e as Error).message))) res.push(`${p.name} (not refused by the guard)`); } }
  return res;
}
