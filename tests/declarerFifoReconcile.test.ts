// 2026-11-16 — the production reconciliation script (scripts/declarerFifoReconcile.ts) is SELF-CONTAINED so it can run before the FIFO code is deployed: it embeds a verbatim copy of the engine.
// These tests keep that copy honest (it can never drift from lib/declarerFifo.ts), keep the script read-only, and prove it imports only modules that already exist in the committed (deployed) code.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
const GIT = ["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"].find((p) => existsSync(p)) ?? "git";
const git = (...args: string[]) => execFileSync(GIT, args, { cwd: fileURLToPath(new URL("..", import.meta.url)), maxBuffer: 5e6 }).toString();

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const script = read("scripts/declarerFifoReconcile.ts"), lib = read("lib/declarerFifo.ts").split("\n");
const segA = lib.slice(lib.findIndex((l) => l.startsWith("export type FifoLayerKind")), lib.findIndex((l) => l.startsWith("// The remaining quantity that has NO reliable cost"))).join("\n");
const segB = lib.slice(lib.findIndex((l) => l.startsWith("// ---- Value of a slice in the OTHER currency"))).join("\n");

describe("declarerFifoReconcile.ts — self-contained, read-only", () => {
  test("the embedded FIFO engine is a VERBATIM copy of lib/declarerFifo.ts (replay, layers, slices, rate conversion)", () => {
    assert.ok(script.includes(segA), "layers/replay/slices block is identical to the library");
    assert.ok(script.includes(segB), "the other-currency valuation block is identical to the library");
    assert.match(segA, /export function replayFifo/); assert.match(segB, /export function sliceValueInOther/);
  });
  test("it imports ONLY modules that exist in the committed code (so it runs in production before the FIFO change is deployed)", () => {
    const mods = [...script.matchAll(/from "\.\.\/lib\/([A-Za-z]+)"/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(mods)].sort(), ["currencySettlement", "currencySettlementMath", "db", "declarerStockCost", "format", "lineTransport"]);
    for (const m of new Set(mods)) git("cat-file", "-e", `HEAD:lib/${m}.ts`);
    for (const name of ["getDeclarerAverageLandedPurchaseCost", "declarerUnitCost", "declarerStockValue", "usableRate"]) assert.match(git("show", "HEAD:lib/declarerStockCost.ts"), new RegExp(`export (function|const) ${name}\\b`), `${name} exists in the committed lib`);
    assert.doesNotMatch(script, /from "\.\.\/lib\/(declarers|declarerFifo|inventoryExport)"/, "never the new library files");
  });
  test("every database call is read-only: findMany / groupBy / count only, behind a guard that throws on anything else; no write method appears", () => {
    assert.match(script, /const READ_OPS = new Set\(\["findMany", "groupBy", "count"\]\);/);
    assert.doesNotMatch(script.replace(/READ_OPS[^;]*;/, ""), /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(|\$executeRaw|\$queryRaw|\$transaction/);
    assert.match(script, /writes performed: 0/);
  });
  test("it never prints the connection string, and says what is historical and unchanged", () => {
    assert.doesNotMatch(script, /console\.log\([^)]*DATABASE_URL/); assert.match(script, /\[credentials never printed\]/); assert.match(script, /historical — never changed/);
  });
});
