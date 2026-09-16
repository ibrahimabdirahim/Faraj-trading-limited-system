// Ensures node_modules/server-only exists as an INERT (never-throwing) stub before `npm test`
// runs. Several lib/*.ts files (e.g. lib/aiPeriod.ts, lib/aiContext.ts) start with
// `import "server-only";` — a bundler-only safety marker Next.js resolves via its own built-in
// special-casing of that literal import specifier (confirmed in this repo's own CI investigation:
// removing the package entirely from node_modules had zero effect on `tsc`/`next build`/`next
// dev` — Next never actually reads this file's contents). Plain `tsx --test` has no such
// special-casing, so importing one of those files directly in a test — needed to test their real,
// already-existing pure logic rather than duplicating it — fails with a bare MODULE_NOT_FOUND
// unless *something* resolvable sits at this path.
//
// Deliberately NOT the real npm "server-only" package: its actual implementation unconditionally
// throws (it relies entirely on being dead-code-eliminated by a bundler for server code, never on
// a runtime `typeof window` check) — installing it as a real dependency broke importing
// lib/aiPeriod.ts even worse (verified live). This stub is the opposite: a no-op module, safe to
// import from anywhere, matching exactly what Next's own build already effectively treats this
// specifier as for server code.
//
// Never added to package.json/package-lock.json (no new real dependency, no supply-chain surface)
// — recreated fresh by this script's own `pretest` invocation every time, on this machine and in
// CI alike, so it never depends on an accidental leftover from an unrelated npm install.
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { join } from "path";

const dir = join(process.cwd(), "node_modules", "server-only");
if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "server-only", version: "0.0.1-test-stub", main: "index.js" }, null, 2));
writeFileSync(join(dir, "index.js"), "// Test-only inert stub — see scripts/ensureServerOnlyStub.ts\nmodule.exports = {};\n");
