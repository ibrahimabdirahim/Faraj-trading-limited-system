// READ-ONLY Transport Payable reconciliation (2026-11-19). Compares the Faraj General Report's Transport figure, the Dashboard's, and an INDEPENDENT recomputation from the raw tables, CDF and USD separately,
// lists every contributing / excluded / pending record, analyses the no-driver obligations (Scenario A = current rule, Scenario B = including them), driver credits, payment settlement states, duplicates,
// deleted/unapproved payment audit events, the exchange-rate source of every CDF amount and the deployed commit.
//
// SAFETY — this script cannot write, by construction:
//   1. it installs a Prisma client extension BEFORE any app module loads that THROWS on every create / update / delete / upsert (single and many) and on $executeRaw / $executeRawUnsafe;
//      a probe write is attempted at start-up and must be blocked, or the script aborts;
//   2. it runs no migration, no backfill, no seed; it imports only the app's read loaders;
//   3. it never prints DATABASE_URL, a password or any other secret (only the database NAME and host).
// Usage (Render Shell, from the project root):
//     npx tsx scripts/transportPayableReconciliation.ts
// Exit code: 0 = General Report == Dashboard == independent recomputation (CDF, USD and the USD value), 1 = a difference / data problem was found (listed), 2 = could not run (guard failed / error).
// Perspective: the reconciliation table is in the DRIVERS' perspective (positive = Faraj owes) like the Drivers List; the General Report / Dashboard carry the COMPANY perspective (owed = negative) and are
// converted to the drivers' perspective for the comparison.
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
// ---- the write guard: installed as THE shared client (lib/db reuses globalThis.prisma when present) before anything else loads
const { PrismaClient } = require("@prisma/client") as typeof import("@prisma/client");
const { readOnlyViolation } = require("../lib/readOnlyGuard") as typeof import("../lib/readOnlyGuard");
const blockedWrites: string[] = [];
const guarded = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL ?? "" } } }).$extends({
  query: {
    $allOperations({ model, operation, args, query }) {
      const why = readOnlyViolation(operation, args);
      if (why) { blockedWrites.push(`${model ?? "raw"}.${operation}`); throw new Error(`READ-ONLY GUARD: blocked ${model ?? "raw"}.${operation} (${why})`); }
      return query(args);
    },
  },
});
(globalThis as unknown as { prisma: unknown }).prisma = guarded;
const { prisma } = require("../lib/db") as typeof import("../lib/db");
const dash = require("../lib/dashboardOverview") as typeof import("../lib/dashboardOverview");
const mgmt = require("../lib/managementSummary") as typeof import("../lib/managementSummary");
const drivers = require("../lib/drivers") as typeof import("../lib/drivers");
const transport = require("../lib/transport") as typeof import("../lib/transport");
const rateRes = require("../lib/rateResolution") as typeof import("../lib/rateResolution");
const deploy = require("../lib/deployVersion") as typeof import("../lib/deployVersion");
const { fmtDateInput } = require("../lib/format") as typeof import("../lib/format");
/* eslint-enable @typescript-eslint/no-require-imports */

// Commits that contain each stage of the Transport Payable calculation (derived from git history, 2026-11-19). A SHA outside these lists is "unknown" — never assumed older or newer.
const DRIVER_SUM_RULE = ["8bbf21a", "f1b3c4f"];                       // General Report Transport = sum of drivers (8bbf21a), company perspective (f1b3c4f)
const UNIFIED_POSITION = ["9caafb3", "22e5fa2", "ba171d0"];            // ONE shared getTransportPayablePosition: Dashboard == General Report == Financial Position (2026-11-17)
const OLDER_THAN_DRIVER_SUM = [...deploy.CALC_ABSENT_COMMITS, ...deploy.CALC_PRESENT_COMMITS, "9e99356"];

const f = (n: number, d = 2) => (Math.round(n * 10 ** d) / 10 ** d + 0).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const amt = (n: number, c: string) => (c === "USD" ? `$${f(n)}` : `${f(n, 0)} FC`);
const line = (label: string, cdf: number | null, usd: number | null) => console.log(`  ${label.padEnd(56)} ${(cdf == null ? "—" : f(cdf, 0) + " FC").padStart(20)} ${(usd == null ? "—" : "$" + f(usd)).padStart(16)}`);
const head = (t: string) => console.log(`\n${"=".repeat(8)} ${t}`);
const cur = (c: string) => (c === "USD" ? "USD" : "CDF") as "CDF" | "USD";
const zero = () => ({ CDF: 0, USD: 0 });
let failed = false;
const problems: string[] = [];
const flag = (msg: string) => { failed = true; problems.push(msg); };

async function main() {
  const url = process.env.DATABASE_URL ?? ""; const m = /@([^/:]+)(?::\d+)?\/([^?]+)/.exec(url);
  console.log(`TRANSPORT PAYABLE RECONCILIATION (read-only) — database "${m?.[2] ?? "?"}" on host "${m?.[1] ?? "?"}" ${/localhost|127\.0\.0\.1/.test(url) ? "(LOCAL)" : "(REMOTE — treat as production)"}   [credentials never printed]`);
  console.log(`Run at ${new Date().toISOString()}`);

  // ---- guard self-test: a probe write MUST be blocked before anything else happens
  let probeBlocked = false;
  try { await prisma.transportPayment.deleteMany({ where: { id: "__read_only_guard_probe__" } }); } catch (e) { probeBlocked = /READ-ONLY GUARD/.test(String((e as Error).message)); }
  if (!probeBlocked) { console.error("ABORT: the read-only guard did not block a probe write — nothing was run."); process.exitCode = 2; return; }
  console.log("Write guard: ACTIVE (a probe delete was blocked; every create/update/delete/upsert/executeRaw is refused for the whole run)");

  // ---- A. deployed version
  head("A. DEPLOYED VERSION");
  const sha = (process.env.RENDER_GIT_COMMIT ?? "").trim();
  const v = deploy.classifyDeployedCommit(sha || null);
  console.log(`  RENDER_GIT_COMMIT: ${sha ? sha.slice(0, 12) : "(not set in this shell)"}`);
  const has = (list: string[]) => !!sha && list.some((c) => sha.toLowerCase().startsWith(c));
  console.log(`  historical-rate General Report calc: ${v.verdict === "current" ? "present" : v.verdict === "older" ? "ABSENT (older version)" : "unknown"}`);
  console.log(`  driver-sum General Report rule (8bbf21a / f1b3c4f): ${has(DRIVER_SUM_RULE) ? "this exact commit" : has(UNIFIED_POSITION) ? "included (later commit)" : has(OLDER_THAN_DRIVER_SUM) ? "NOT included — production runs an OLDER calculation" : "unknown commit — compare on the dev machine: git merge-base --is-ancestor 8bbf21a " + (sha ? sha.slice(0, 7) : "<sha>") + " && echo included"}`);
  console.log(`  unified Transport position (9caafb3: Dashboard == General Report by construction): ${has(UNIFIED_POSITION) ? "included" : has(OLDER_THAN_DRIVER_SUM) ? "NOT included" : "unknown — git merge-base --is-ancestor 9caafb3 " + (sha ? sha.slice(0, 7) : "<sha>") + " && echo included"}`);
  if (!sha) console.log("  (RENDER_GIT_COMMIT is empty in this shell — read the deployed commit from Render dashboard → the service → Events/Deploys, then run the two git commands above on the dev machine)");

  // ---- raw data
  const [rows, others, driverOpenings, companyOpenings, allTransports, allPayments, allOthers, audits, financeRate] = await Promise.all([
    transport.getTransportPayableRows(), transport.getDriverOtherPayments(), prisma.driverOpeningBalance.findMany({ include: { driver: { select: { name: true } } } }), transport.getTransportOpeningBalances(),
    prisma.transport.findMany({ select: { id: true, seq: true, amount: true, currency: true, dispatchId: true, purchaseId: true, dispatch: { select: { status: true, seq: true } } } }),
    prisma.transportPayment.findMany({ select: { id: true, seq: true, amount: true, currency: true, status: true, transportId: true, date: true } }),
    prisma.driverPayment.findMany({ select: { id: true, seq: true, amount: true, currency: true, status: true, driverId: true, date: true } }),
    prisma.auditLog.findMany({ where: { entity: { in: ["Transport", "TransportPayment", "DriverPayment"] }, action: { in: ["delete", "unapprove", "reject", "void"] } }, orderBy: { createdAt: "desc" }, take: 200, select: { createdAt: true, action: true, entity: true, detail: true } }),
    rateRes.getActiveFinanceRate(),
  ]);
  const opening = zero(), obligations = zero(), payments = zero(), otherApproved = zero(), noDriverOut = zero(), companyOpening = zero();
  for (const o of driverOpenings) { opening.CDF += o.amountCdf; opening.USD += o.amountUsd; }
  for (const o of companyOpenings) companyOpening[o.currency] += o.amount;
  const driverRows = rows.filter((r) => r.driverId), noDriverRows = rows.filter((r) => !r.driverId);
  for (const r of driverRows) { obligations[cur(r.currency)] += r.amount; payments[cur(r.currency)] += r.payments.filter((p) => transport.isApprovedTransportPayment(p)).reduce((a, p) => a + p.amount, 0); }
  for (const r of noDriverRows) noDriverOut[cur(r.currency)] += r.outstanding;
  for (const p of others) if (p.status === "approved") otherApproved[cur(p.currency)] += p.amount;
  const driverTotal = { CDF: opening.CDF + obligations.CDF - payments.CDF - otherApproved.CDF, USD: opening.USD + obligations.USD - payments.USD - otherApproved.USD };

  // ---- what the product displays
  const overview = await dash.getDashboardOverview(); const summary = await mgmt.getManagementSummary(); const general = await mgmt.getGeneralReportUsd(summary); const pos = await drivers.getTransportPayablePosition();
  const fpRow = overview.financialPosition.rows.find((r) => r.key === "transport");
  const grNative = { CDF: -summary.transport.cdf + 0, USD: -summary.transport.usd + 0 }, dbNative = { CDF: -overview.transport.cdf + 0, USD: -overview.transport.usd + 0 };

  head("B. RECONCILIATION TABLE (drivers' perspective: positive = Faraj owes; the screens show the same amounts with the sign reversed, owed = negative)");
  console.log(`  ${"Item".padEnd(56)} ${"CDF".padStart(20)} ${"USD".padStart(16)}`);
  line("Opening Transport Balance (drivers' own openings)", opening.CDF, opening.USD);
  line("Approved Transport Obligations (driver-linked)", obligations.CDF, obligations.USD);
  line("Payments and Settlements (approved, on obligations)", -payments.CDF, -payments.USD);
  line("  + approved Other driver payments", -otherApproved.CDF, -otherApproved.USD);
  line("Reversals and Adjustments (none applied — see section G)", 0, 0);
  line("Driver Balance Total (independent recomputation)", driverTotal.CDF, driverTotal.USD);
  line("No-Driver Obligations (outstanding; NOT in the driver sum)", noDriverOut.CDF, noDriverOut.USD);
  line("General Report Transport Payable (native, drivers' persp.)", grNative.CDF, grNative.USD);
  line("Dashboard Transport Payable (native, drivers' persp.)", dbNative.CDF, dbNative.USD);
  const dG = { CDF: grNative.CDF - driverTotal.CDF, USD: grNative.USD - driverTotal.USD }, dD = { CDF: dbNative.CDF - grNative.CDF, USD: dbNative.USD - grNative.USD };
  line("Difference: General Report − Driver Balance Total", dG.CDF, dG.USD);
  line("Difference: Dashboard − General Report", dD.CDF, dD.USD);
  const bad = (d: { CDF: number; USD: number }) => Math.abs(d.CDF) > 0.5 || Math.abs(d.USD) > 0.005;
  if (bad(dG)) flag(`General Report ≠ independent Driver Balance Total (CDF ${f(dG.CDF, 0)}, USD ${f(dG.USD)})`);
  if (bad(dD)) flag(`Dashboard ≠ General Report (CDF ${f(dD.CDF, 0)}, USD ${f(dD.USD)})`);
  console.log("\n  USD VALUE shown on screen (company perspective, owed = negative):");
  const uD = general.transport - overview.transport.usdEquivalent, uF = (fpRow?.usd ?? 0) - general.transport, uP = pos.usd - general.transport;
  console.log(`    General Report $${f(general.transport)} | Dashboard $${f(overview.transport.usdEquivalent)} | Financial Position row $${f(fpRow?.usd ?? 0)} | shared position $${f(pos.usd)} | differences ${f(uD)} / ${f(uF)} / ${f(uP)}`);
  if ([uD, uF, uP].some((d) => Math.abs(d) > 0.005)) flag("USD value differs between General Report / Dashboard / Financial Position / shared position");

  head("C. CALCULATION BEHIND EACH FIGURE");
  console.log("  Driver Balance Total = Σ drivers' own opening + Σ approved obligations of driver-linked transport − Σ approved Transport payments − Σ approved Other driver payments (per currency, never capped, credits stay negative).");
  console.log("  Approved obligation = a Transport row whose source is a purchase / unlinked (counted as approved) or a Declarer Dispatch whose status is 'approved'. Payments count only when status = 'approved'.");
  console.log("  USD value = USD native + each CDF amount ÷ its rate: (1) the source's SAVED rate, (2) the active Finance → Exchange Rate (flagged fallback), (3) unconverted & listed. Sign reversed for the company perspective.");
  const h = pos.historical;
  console.log(`  CDF valued ${f(h.convertedCdf, 0)} FC, UNCONVERTED ${f(h.unconvertedCdf, 0)} FC (${h.missing.length} item(s)); Finance rate ${financeRate ? f(financeRate) : "none set"}; Finance-fallback items ${h.fallback.length}`);
  for (const x of h.fallback) console.log(`    FINANCE-RATE FALLBACK  ${x.kind} ${x.ref}  ${f(x.cdf, 0)} FC → $${f(x.usd)} (${x.why})`);
  for (const x of h.missing) { console.log(`    NO RATE (not converted) ${x.kind} ${x.ref}  ${f(x.cdf, 0)} FC — ${x.reason}`); flag(`unconverted CDF: ${x.ref}`); }

  head("D. EVERY DRIVER-LINKED OBLIGATION WITH A BALANCE, AND EVERY DRIVER");
  for (const r of driverRows.filter((x) => x.outstanding !== 0)) {
    const rs = transport.transportSourceRate(r, financeRate);
    console.log(`  ${transport.transportNumber(r.seq)}  ${r.date}  ${(r.driverName ?? "").padEnd(16)} ${r.currency} amount ${f(r.amount, r.currency === "USD" ? 2 : 0)} paid ${f(r.paid, r.currency === "USD" ? 2 : 0)} outstanding ${f(r.outstanding, r.currency === "USD" ? 2 : 0)}  [${r.status}]  rate ${r.currency === "CDF" ? `${rs.rate ? f(rs.rate) : "none"} (${rateRes.RATE_SOURCE_LABEL[rs.source]})` : "n/a (USD)"}  pending payments ${f(r.pendingPaid, 0)}`);
  }
  const allDrivers = await drivers.getDrivers({ withTransport: true });
  console.log("  Per driver (as the Drivers List shows; + = Faraj owes, − = driver credit):");
  for (const d of allDrivers) { const c = d.transport.find((t) => t.currency === "CDF")?.outstanding ?? 0, u = d.transport.find((t) => t.currency === "USD")?.outstanding ?? 0; if (c !== 0 || u !== 0) console.log(`    ${d.name.padEnd(24)} ${f(c, 0)} FC   $${f(u)}`); }

  head("E. NO-DRIVER OBLIGATIONS (currently EXCLUDED from Transport Payable — owner rule 2026-11-05; NOT changed by this script)");
  const nd = noDriverRows.filter((r) => r.outstanding !== 0 || r.amount !== 0);
  for (const r of nd) {
    const raw = allTransports.find((t) => t.id === r.id); const approval = raw?.dispatchId ? `dispatch ${raw.dispatch?.status ?? "?"}` : "purchase/unlinked — no approval step (counted as approved)";
    const rs = transport.transportSourceRate(r, financeRate);
    console.log(`  ${transport.transportNumber(r.seq)}  ${r.date}  ${r.sourceType.padEnd(9)} ${r.sourceLabel.slice(0, 28).padEnd(28)} ${r.currency} amount ${f(r.amount, r.currency === "USD" ? 2 : 0)} paid ${f(r.paid, r.currency === "USD" ? 2 : 0)} OUTSTANDING ${f(r.outstanding, r.currency === "USD" ? 2 : 0)} [${r.status}]  approval: ${approval}  → EXCLUDED  rate ${r.currency === "CDF" ? `${rs.rate ? f(rs.rate) : "none"} (${rateRes.RATE_SOURCE_LABEL[rs.source]})` : "n/a"}`);
  }
  if (nd.length === 0) console.log("  (none)");
  console.log(`  totals: outstanding ${f(noDriverOut.CDF, 0)} FC / $${f(noDriverOut.USD)}; fully paid ${nd.filter((r) => r.status === "paid" || r.outstanding === 0).length}; partly paid ${nd.filter((r) => r.paid > 0 && r.outstanding > 0).length}; unpaid ${nd.filter((r) => r.paid === 0 && r.outstanding > 0).length}`);
  console.log(`  company-wide Transport Opening Balance (also excluded): ${f(companyOpening.CDF, 0)} FC / $${f(companyOpening.USD)}`);
  // Scenario A / B in USD value, company perspective (owed = negative), the SAME rate rules
  let ndUsdValue = noDriverOut.USD, ndConverted = 0, ndUnconverted = 0, ndFallback = 0;
  for (const r of noDriverRows) { if (r.currency !== "CDF" || r.outstanding === 0) continue; const rs = transport.transportSourceRate(r, financeRate); if (!rs.rate) { ndUnconverted += r.outstanding; continue; } ndConverted += r.outstanding; ndUsdValue += r.outstanding / rs.rate; if (rs.source === "finance-fallback") ndFallback += r.outstanding; }
  console.log("\n  SCENARIOS (company perspective: negative = Faraj owes). B is for your decision only — nothing was changed.");
  console.log(`    Scenario A — CURRENT rule (driver sum only):                       native ${f(-driverTotal.CDF, 0)} FC / $${f(-driverTotal.USD)}   USD value $${f(pos.usd)}`);
  console.log(`    Scenario B — A + approved no-driver obligations (outstanding):     native ${f(-(driverTotal.CDF + noDriverOut.CDF), 0)} FC / $${f(-(driverTotal.USD + noDriverOut.USD))}   USD value $${f(pos.usd - ndUsdValue)}`);
  console.log(`    Impact of including them:                                          ${f(-noDriverOut.CDF, 0)} FC / $${f(-noDriverOut.USD)}   → $${f(-ndUsdValue)} (CDF valued ${f(ndConverted, 0)} FC, of which Finance-fallback ${f(ndFallback, 0)} FC; UNCONVERTED ${f(ndUnconverted, 0)} FC — never guessed)`);
  console.log(`    (the company Transport Opening Balance would be a further ${f(-companyOpening.CDF, 0)} FC / $${f(-companyOpening.USD)} if you also wanted it included)`);

  head("F. DRIVER CREDITS (negative driver balance = overpaid; company perspective POSITIVE = a receivable-like credit that NETS against what is owed to other drivers)");
  let credits = 0;
  for (const d of allDrivers) for (const t of d.transport) if (t.outstanding < 0) { credits++; console.log(`  ${d.name}: ${amt(t.outstanding, t.currency)} (opening ${amt(t.openingBalance, t.currency)}, other payments applied ${amt(t.otherApplied, t.currency)}, beyond owed ${amt(t.otherBeyondOwed, t.currency)})  → raises the company figure by ${amt(-t.outstanding, t.currency)}; never capped at 0, never absolute-valued`); }
  if (credits === 0) console.log("  (no driver is in credit)");
  const eric = allDrivers.filter((d) => /eric/i.test(d.name)); for (const d of eric) console.log(`  Eric check — ${d.name}: ${d.transport.map((t) => `${t.currency} ${amt(t.outstanding, t.currency)}`).join(" · ") || "no transport balance"}`);

  head("G. PAYMENTS AND SETTLEMENTS (approved vs pending; cancelled / reversed; partial; duplicates; openings)");
  const tally = (xs: { status: string; currency: string; amount: number }[]) => { const t: Record<string, string> = {}; for (const s of [...new Set(xs.map((x) => x.status))]) { const sub = xs.filter((x) => x.status === s); t[s] = `${sub.length} (${f(sub.filter((x) => x.currency !== "USD").reduce((a, x) => a + x.amount, 0), 0)} FC / $${f(sub.filter((x) => x.currency === "USD").reduce((a, x) => a + x.amount, 0))})`; } return Object.entries(t).map(([k, x]) => `${k}: ${x}`).join("; ") || "none"; };
  console.log(`  Transport payments by status → ${tally(allPayments)}`);
  console.log(`  Other driver payments by status → ${tally(allOthers)}`);
  const pend = allPayments.filter((p) => p.status !== "approved"), pendO = allOthers.filter((p) => p.status !== "approved");
  for (const p of pend) console.log(`    EXCLUDED pending Transport payment TP-${1000 + p.seq} ${p.status} ${amt(p.amount, p.currency)}`);
  for (const p of pendO) console.log(`    EXCLUDED pending Other payment DPY ${p.seq} ${p.status} ${amt(p.amount, p.currency)}`);
  const unapprovedDispatch = allTransports.filter((t) => t.dispatch && t.dispatch.status !== "approved");
  console.log(`  Obligations on an unapproved Declarer Dispatch (excluded): ${unapprovedDispatch.length}${unapprovedDispatch.map((t) => ` TR-${1000 + t.seq} ${amt(t.amount, t.currency)} (dispatch ${t.dispatch!.status})`).join(";")}`);
  const partial = rows.filter((r) => r.paid > 0 && r.outstanding > 0); console.log(`  Partial settlements: ${partial.length}${partial.slice(0, 15).map((r) => ` ${transport.transportNumber(r.seq)} paid ${f(r.paid, 0)} of ${f(r.amount, 0)} ${r.currency}`).join(";")}`);
  const over = rows.filter((r) => r.outstanding < 0); console.log(`  Overpaid obligations: ${over.length}${over.map((r) => ` ${transport.transportNumber(r.seq)} ${amt(r.outstanding, r.currency)}`).join(";")}`); if (over.length) flag(`${over.length} overpaid obligation(s)`);
  const cross = rows.flatMap((r) => r.payments.filter((p) => transport.isApprovedTransportPayment(p) && p.currency !== r.currency).map((p) => `${transport.transportNumber(r.seq)} (${r.currency}) paid in ${p.currency} ${f(p.amount, 0)}`));
  console.log(`  Approved payments whose currency differs from their obligation's: ${cross.length}${cross.length ? " — " + cross.join("; ") : ""}`); if (cross.length) flag("approved payment(s) in a different currency than their obligation");
  const dupKey = new Map<string, number[]>(); for (const p of allPayments) { const k = `${p.transportId}|${p.amount}|${p.currency}|${fmtDateInput(p.date)}`; dupKey.set(k, [...(dupKey.get(k) ?? []), p.seq]); }
  const dups = [...dupKey.entries()].filter(([, v]) => v.length > 1); console.log(`  Possible duplicate payments (same obligation, amount, currency and date): ${dups.length}${dups.map(([k, v]) => ` ${v.map((s) => "TP-" + (1000 + s)).join("+")} [${k.split("|").slice(1).join(" ")}]`).join(";")}  (informational — may be legitimate installments)`);
  const dupObl = new Map<string, number[]>(); for (const t of allTransports) { const k = `${t.dispatchId ?? t.purchaseId ?? "none"}|${t.amount}|${t.currency}`; dupObl.set(k, [...(dupObl.get(k) ?? []), t.seq]); }
  const dupO = [...dupObl.entries()].filter(([k, v]) => v.length > 1 && !k.startsWith("none")); console.log(`  Possible duplicate obligations (same source, amount, currency): ${dupO.length}${dupO.map(([, v]) => ` ${v.map((s) => "TR-" + (1000 + s)).join("+")}`).join(";")}`); if (dupO.length) flag(`${dupO.length} possible duplicate obligation group(s)`);
  console.log(`  Opening balances: drivers' own ${f(opening.CDF, 0)} FC / $${f(opening.USD)} (included); company-wide ${f(companyOpening.CDF, 0)} FC / $${f(companyOpening.USD)} (excluded)`);
  console.log(`  Cancelled / reversed / deleted: payments have no 'cancelled' status — a payment is deleted or un-approved (both audited). Audit events found (newest 200 scanned): ${audits.length}`);
  for (const a of audits.slice(0, 25)) console.log(`    ${a.createdAt.toISOString()} ${a.action.padEnd(9)} ${a.entity.padEnd(15)} ${a.detail.slice(0, 120)}`);
  const noRowsInSum = driverRows.filter((r) => r.outstanding < 0).length; if (noRowsInSum) flag("negative obligation outstanding");

  head("H. VERDICT");
  const refFlag = (problems.length ? problems : ["none"]).map((p) => `   - ${p}`).join("\n");
  console.log(`  ${failed ? "✖ DIFFERENCES / DATA POINTS FOUND:" : "✔ General Report == Dashboard == independent recomputation (CDF, USD and the USD value); no data problems found"}\n${failed ? refFlag : ""}`);
  console.log(`  blocked write attempts during the run: ${blockedWrites.length - 1} (the start-up probe is the only expected one)`);
  console.log("  NOTE: a clean match proves the screens are internally consistent for THIS data and version; it does not by itself decide whether the owner rule (no-driver obligations excluded, Scenario A) is the intended figure — see section E.");
  process.exitCode = failed ? 1 : 0;
}
main().catch((e) => { console.error("RUNNER ERROR", (e as Error).message); process.exitCode = 2; }).finally(() => prisma.$disconnect());
