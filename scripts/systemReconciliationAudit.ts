// READ-ONLY system-wide reconciliation audit: prints lib/systemReconciliation.ts's matrix — the SAME metric read from the Dashboard, the main module, the detail / statement / export views, the Reports and
// the General Report summary, per currency. Writes nothing. Safe to point at any database; credentials are never printed. (tests/systemReconciliation.test.ts runs the same matrix as a regression guard.)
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
const { prisma } = require("../lib/db") as typeof import("../lib/db");
const { buildReconciliationMatrix } = require("../lib/systemReconciliation") as typeof import("../lib/systemReconciliation");
/* eslint-enable @typescript-eslint/no-require-imports */

const f = (x: number | null, d = 2) => (x == null || Number.isNaN(x) ? "n/a" : (Math.round(x * 10 ** d) / 10 ** d).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
async function main() {
  console.log(`SYSTEM-WIDE RECONCILIATION AUDIT (read-only) — ${new Date().toISOString()}\n`);
  const lines = await buildReconciliationMatrix();
  console.log("Metric | Cur | Dashboard | Module loader | Detail (statements / exports) | Report | General Report summary | Result");
  for (const l of lines) console.log(`${l.metric} | ${l.cur} | ${f(l.dashboard)} | ${f(l.module)} | ${f(l.detail)} | ${f(l.report)} | ${f(l.summary)} | ${l.ok ? "SAME" : "DIFFERENT"}${l.note ? `  [${l.note}]` : ""}`);
  const bad = lines.filter((l) => !l.ok);
  console.log(`\nSUMMARY: ${lines.length - bad.length}/${lines.length} metric rows agree across every location that shows them${bad.length ? `; DIFFERENT: ${bad.map((b) => `${b.metric} ${b.cur}`).join(" || ")}` : ""}. Nothing was written.`);
  process.exitCode = bad.length ? 1 : 0;
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exitCode = 2; }).finally(() => prisma.$disconnect());
