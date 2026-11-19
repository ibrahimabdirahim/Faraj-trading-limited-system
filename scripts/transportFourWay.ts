// READ-ONLY four-way Transport Outstanding reconciliation: Suppliers → Transport report · Transport → Driver Outstanding · Dashboard → Transport · Faraj General Report → Transport (lib/transportReconciliation.ts).
// Uses the same guarded Prisma client as the other diagnostics (nine start-up write probes must ALL be refused, or the run aborts with exit 2 before reading anything). Never prints a secret.
// Usage:  npx tsx scripts/transportFourWay.ts      Exit: 0 = all four agree, 1 = a difference (listed), 2 = could not run.
import Module from "node:module";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "server-only") return {};
  if (request === "react") { const r = origLoad.call(this, request, ...rest); return { ...r, cache: (f: unknown) => f }; }
  if (request === "next/headers") return { cookies: async () => ({ get: () => undefined, set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect() {}, notFound() {} };
  return origLoad.call(this, request, ...rest);
};
/* eslint-disable @typescript-eslint/no-require-imports */
const guardLib = require("../lib/readOnlyPrisma") as typeof import("../lib/readOnlyPrisma");
const installed = guardLib.installReadOnlyPrisma(process.env.DATABASE_URL ?? "");
const { prisma } = require("../lib/db") as typeof import("../lib/db");
/* eslint-enable @typescript-eslint/no-require-imports */
const f = (n: number, d = 0) => (Math.round(n * 10 ** d) / 10 ** d + 0).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
async function main() {
  const url = process.env.DATABASE_URL ?? ""; const m = /@([^/:]+)(?::\d+)?\/([^?]+)/.exec(url);
  console.log(`TRANSPORT OUTSTANDING — FOUR-WAY RECONCILIATION (read-only) — database "${m?.[2] ?? "?"}" ${/localhost|127\.0\.0\.1/.test(url) ? "(LOCAL)" : "(REMOTE — treat as production)"}   deployed commit: ${process.env.RENDER_GIT_COMMIT ? process.env.RENDER_GIT_COMMIT.slice(0, 12) : "unknown"}`);
  if ((prisma as unknown) !== installed.client) { console.error("ABORT: the shared Prisma client is not the guarded client."); process.exitCode = 2; return; }
  const probes = await guardLib.runStartupProbes(prisma, installed.blocked);
  if (probes.length !== 9 || probes.some((p) => !p.blockedByGuard)) { console.error("ABORT: a write probe was not blocked by the guard — nothing was read."); process.exitCode = 2; return; }
  console.log("Write guard: VERIFIED (9/9 probes refused). Drivers' perspective: positive = Faraj owes the driver(s); negative = drivers overpaid (Faraj credit).\n");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { getTransportOutstandingFourWay } = require("../lib/transportReconciliation") as typeof import("../lib/transportReconciliation");
  const r = await getTransportOutstandingFourWay();
  console.log(`  ${"Location".padEnd(28)} ${"CDF".padStart(18)} ${"USD".padStart(14)} ${"Signed net USD value".padStart(22)}  Status`);
  for (const x of r.rows) console.log(`  ${x.location.padEnd(28)} ${(f(x.cdf) + " FC").padStart(18)} ${("$" + f(x.usd, 2)).padStart(14)} ${(x.usdValue == null ? "n/a" : "$" + f(x.usdValue, 2)).padStart(22)}  ${x.matchesDriverOutstanding ? "MATCH" : "DIFFERS"}  — ${x.label}`);
  console.log(`\n${r.allMatch ? "✔ All four locations reconcile exactly." : "✖ DIFFERENCE between locations — see DIFFERS rows."}   blocked write attempts during the report: ${installed.blocked.length} (expected 0)`);
  process.exitCode = r.allMatch ? 0 : 1;
}
main().catch((e) => { console.error("RUNNER ERROR", (e as Error).message); process.exitCode = 2; }).finally(() => prisma.$disconnect());
