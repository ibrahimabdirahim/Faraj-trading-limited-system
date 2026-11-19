/* eslint-disable @typescript-eslint/no-require-imports */
// Test-only preload for scripts/transportInvestigation.ts (never used by the app or in production). It OBSERVES the run: every Prisma client construction, every SQL statement and every stdout line go to one ordered log file,
// so a test can prove the order "safety probes → report" and that exactly ONE Prisma client exists. With GUARD_SPY_BREAK=1 it deliberately weakens the guard rule for ONE harmless probe (updateMany on a non-existent id) to prove the abort path.
const Module = require("node:module"); const fs = require("node:fs");
const LOG = process.env.GUARD_SPY_LOG; const log = (l) => fs.appendFileSync(LOG, l + "\n");
const origLoad = Module._load;
Module._load = function (request) {
  const m = origLoad.apply(this, arguments);
  if (request === "@prisma/client" && !m.__spied) {
    const Real = m.PrismaClient;
    class Spy extends Real { constructor(o) { super({ ...(o || {}), log: [{ emit: "event", level: "query" }] }); log("CLIENT_CONSTRUCTED"); this.$on("query", (e) => log("QUERY " + String(e.query).replace(/\s+/g, " ").slice(0, 200))); } }
    return Object.assign({}, m, { PrismaClient: Spy, __spied: true });
  }
  if (process.env.GUARD_SPY_BREAK && /readOnlyGuard$/.test(String(request)) && m.readOnlyViolation && !m.__broken) {
    return Object.assign({}, m, { readOnlyViolation: (op, args) => (op === "updateMany" ? null : m.readOnlyViolation(op, args)), __broken: true });
  }
  return m;
};
const ow = process.stdout.write.bind(process.stdout);
process.stdout.write = (c, ...a) => { for (const l of String(c).split("\n")) if (l.trim()) log("STDOUT " + l.slice(0, 140)); return ow(c, ...a); };
