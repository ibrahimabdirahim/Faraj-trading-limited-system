// The production-shell scripts must load under plain `npx tsx`. Next.js's `import "server-only"`
// marker is resolved ONLY inside the Next bundler — there is no such package in production's
// node_modules (locally `npm test`'s pretest hook writes an inert stub, which is exactly why a
// script that depends on the marker works here and crashes there: "Cannot find module
// 'server-only'", 2026-09-21). So this walks each script's whole runtime import graph from source
// and fails if any module in it carries the marker. `import type` is erased at compile time and is
// skipped, same as the real loader.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.join(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? path.join(root, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
  if (!base) return null; // a package, not project source
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) if (fs.existsSync(base + ext) && fs.statSync(base + ext).isFile()) return base + ext;
  return null;
}

// Every chain from `entry` to a module that imports "server-only".
function serverOnlyChains(entry: string): string[] {
  const seen = new Set<string>(), chains: string[] = [];
  const walk = (file: string, chain: string[]) => {
    if (seen.has(file)) return;
    seen.add(file);
    const here = [...chain, path.relative(root, file)];
    const src = fs.readFileSync(file, "utf8");
    const re = /^\s*(?:import|export)\s+(type\s+)?[^;]*?from\s+"([^"]+)"|^\s*import\s+"([^"]+)"/gm;
    for (let m = re.exec(src); m; m = re.exec(src)) {
      if (m[1]) continue;
      const spec = m[2] ?? m[3];
      if (spec === "server-only") { chains.push(here.join(" -> ")); continue; }
      const next = resolveImport(file, spec);
      if (next) walk(next, here);
    }
  };
  walk(path.join(root, entry), []);
  return chains;
}

describe("standalone scripts run outside the Next.js bundler", () => {
  for (const script of ["scripts/reconcile-account-balances.ts", "scripts/fix-branch-payment-flow-direction.ts", "scripts/migrate-account-balance-convention.ts", "scripts/reconcile-cash-balance.ts", "scripts/audit-declarer-unit-cost.ts", "scripts/trace-declarer-stock-cost.ts", "scripts/traceTransportOutstanding.ts", "scripts/reconcileGeneralReport.ts"]) {
    test(`${script}: no module in its runtime import graph carries \`import "server-only"\``, () => {
      assert.deepEqual(serverOnlyChains(script), []);
    });
  }

  test("the walker itself works: it DOES find the marker behind the app-facing entry points", () => {
    assert.ok(serverOnlyChains("lib/statementReport.ts").length > 0);
    assert.ok(serverOnlyChains("lib/reports.ts").length > 0, "lib/reports.ts -> lib/permissions.ts");
  });
});

describe("one implementation, two callers — nothing was duplicated to make the script runnable", () => {
  test("lib/statementReport.ts is only the server-only entry: it re-exports lib/statementBuilders.ts and defines nothing", () => {
    const entry = read("lib/statementReport.ts").replace(/^\/\/.*$/gm, "").trim();
    assert.equal(entry, 'import "server-only";\n\nexport * from "./statementBuilders";');
    assert.doesNotMatch(read("lib/statementBuilders.ts"), /^import "server-only";/m);
  });

  test("getReportTable dispatches to the SAME balance tables the script calls; the pop-up renders the SAME buildLedger", () => {
    const reports = read("lib/reports.ts");
    assert.match(reports, /import \{ outstandingBalanceTable, customerBalanceTable, branchSettlementTable, rangeLabel, unconvertedCdfNote \} from "\.\/balanceReportTables";/);
    for (const fn of ["outstandingBalanceTable", "customerBalanceTable", "branchSettlementTable"]) {
      assert.doesNotMatch(reports, new RegExp(`function ${fn}\\(`), `${fn} is defined once, in lib/balanceReportTables.ts`);
      assert.match(reports, new RegExp(`table = await ${fn}\\(filters\\)`));
    }
    const modal = read("components/branches/accounts/BranchGoodsDetailModal.tsx");
    assert.match(modal, /import \{ buildLedger \} from "@\/lib\/branchGoodsLedger";/);
    assert.doesNotMatch(modal, /function buildLedger\(/);
    const script = read("scripts/reconcile-account-balances.ts");
    assert.match(script, /from "\.\.\/lib\/statementBuilders"/);
    assert.match(script, /from "\.\.\/lib\/balanceReportTables"/);
    assert.match(script, /from "\.\.\/lib\/branchGoodsLedger"/);
  });

  test("the reconciliation script is read-only: it contains no Prisma write call of any kind", () => {
    const script = read("scripts/reconcile-account-balances.ts");
    assert.doesNotMatch(script, /\.(create|createMany|update|updateMany|upsert|delete|deleteMany|\$executeRaw|\$executeRawUnsafe|\$transaction)\(/);
    assert.doesNotMatch(script, /--apply/);
  });
});
