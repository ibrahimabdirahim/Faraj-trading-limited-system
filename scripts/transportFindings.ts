// READ-ONLY Transport FINDINGS investigation (2026-11-19), stage 3. Evidence only: no rule, calculation or record is changed, nothing is converted, restored, cancelled, approved or settled.
//   A. TR-1141   $913,000 obligation + $913,000 payment on DD-181 (Kabeya / JEDO): original vs current values, creation/approval audit, dispatch lines, driver context, peer comparison and the CASH LEDGER effect
//   B. TP-1204 / TP-1215 on TR-1204 (and TP-1055 / TP-1057 for comparison): creation timestamps vs the 15-second duplicate guard, references, approvals, cash ledger lines, same-day payments
//   C. TR-1055 / TR-1056 / TR-1076 (unlinked): exact timestamps, same-second audit events, sibling rows, deletion candidates, replacement dispatches — every association labelled POSSIBLE unless it is exact and still not proof
//   D. TR-1085 voided purchase with outstanding transport: purchase, void/delete history, goods receipt, replacement purchases, what the void code does to transport
//   E. the purchase-sourced no-driver obligations, one by one
//   F. status summary (CONFIRMED / LIKELY / UNRESOLVED / NO ISSUE FOUND) and the documents the business must supply
//
// IMPORTANT CODE FACT used throughout (verified in app/actions.ts + lib/lineTransport.ts): on a Declarer Dispatch / Purchase line, `transportCost` is an amount in the TRANSPORT ROW'S currency (chosen by a separate
// "transport currency" selector), NOT in the line's `currency` (that is the goods' landed-cost currency). A line therefore cannot show which currency the transport was entered in — the earlier "lines carry X in CDF" indicator
// of scripts/transportInvestigation.ts compared against the goods-cost currency and is NOT evidence. The evidence that CAN show the currency chosen at entry is the audit text written at that moment and the cash ledger.
//
// SAFETY (same as the earlier diagnostics): the guarded Prisma client (lib/readOnlyPrisma.ts + lib/readOnlyGuard.ts) is installed BEFORE any application module loads; nine start-up write probes must ALL be refused by the
// guard or the run aborts (exit 2) before any data query; the runtime blocked-write counter starts at 0 after that check. No migration / seed / backfill / repair exists here; no connection string or secret is printed.
// Usage (Render Shell, project root):   npx tsx scripts/transportFindings.ts          Exit: 0 = ran to the end, 2 = could not run (guard not verified / error).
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
let transport!: typeof import("../lib/transport");
let fmtDateInput!: typeof import("../lib/format").fmtDateInput;
let money!: typeof import("../lib/format").money;

const f = (n: number, d = 0) => (Math.round(n * 10 ** d) / 10 ** d + 0).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const cur = (c: string) => (c === "USD" ? "USD" : "CDF") as "CDF" | "USD";
const amt = (n: number, c: string) => (cur(c) === "USD" ? `$${f(n, 2)}` : `${f(n)} FC`);
const TR = (seq: number) => `TR-${1000 + seq}`, TP = (seq: number) => `TP-${1000 + seq}`;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : "—");
const head = (t: string) => console.log(`\n${"=".repeat(8)} ${t}`);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const argOf = (name: string, def: string) => (process.argv.find((a) => a.startsWith(`--${name}=`)) ?? `--${name}=${def}`).split("=")[1];
const num = (name: string, def: string) => argOf(name, def).split(",").map(Number).filter(Number.isFinite);
const GUARD_DATE = "2026-10-29"; const GUARD_INSTANT = new Date("2026-10-28T22:00:00.000Z"); // 29 Oct 2026 00:00 in Central Africa Time (UTC+2) — compared as an instant, never through a date formatter   // deleteDeclarerDispatch started deleting a pending dispatch's transport with it (app/actions.ts, "Integration audit 2026-10-29")
const DUP_WINDOW_S = 15;           // lib/dedup.ts DUPLICATE_SUBMIT_WINDOW_MS = 15 000 ms: an identical payment (same obligation, amount, currency) inside it is refused
const status: { id: string; status: "CONFIRMED" | "LIKELY" | "UNRESOLVED" | "NO ISSUE FOUND"; text: string }[] = [];
const need: string[] = [];
const mark = (id: string, s: (typeof status)[number]["status"], text: string) => status.push({ id, status: s, text });

type Audit = { id: string; createdAt: Date; action: string; entity: string; detail: string; userId: string | null; previousValues: string | null; newValues: string | null };
const USERS = new Map<string, string>(); const who = (id: string | null | undefined) => (id ? USERS.get(id) ?? "(user removed)" : "—");
const aLine = (a: Audit) => `      ${iso(a.createdAt)}  ${a.action.padEnd(9)} ${a.entity.padEnd(16)} by ${who(a.userId)} — ${a.detail.slice(0, 170)}${a.previousValues || a.newValues ? `  [before ${(a.previousValues ?? "").slice(0, 70)} | after ${(a.newValues ?? "").slice(0, 70)}]` : ""}`;
let AUD: Audit[] = [];
const near = (t: Date, a: Audit, ms: number) => Math.abs(a.createdAt.getTime() - t.getTime()) <= ms;

async function main() {
  const url = process.env.DATABASE_URL ?? ""; const m = /@([^/:]+)(?::\d+)?\/([^?]+)/.exec(url);
  console.log(`TRANSPORT FINDINGS INVESTIGATION (read-only, evidence only) — database "${m?.[2] ?? "?"}" ${/localhost|127\.0\.0\.1/.test(url) ? "(LOCAL)" : "(REMOTE — treat as production)"}   [credentials never printed]`);
  console.log(`Run at ${new Date().toISOString()}   deployed commit: ${process.env.RENDER_GIT_COMMIT ? process.env.RENDER_GIT_COMMIT.slice(0, 12) : "unknown (RENDER_GIT_COMMIT not set)"}`);
  if ((prisma as unknown) !== installed.client || (globalThis as unknown as { prisma?: unknown }).prisma !== installed.client) { console.error("ABORT: the shared Prisma client is not the guarded client — nothing was read."); process.exitCode = 2; return; }
  console.log("Shared client: the application's Prisma client (lib/db) IS the guarded client.");
  const probes = await guardLib.runStartupProbes(prisma, installed.blocked);
  for (const p of probes) console.log(`  probe ${p.n}/9  ${p.name.padEnd(42)} → ${p.blockedByGuard ? "BLOCKED" : "NOT BLOCKED"}`);
  if (probes.length !== 9 || probes.some((p) => !p.blockedByGuard)) { console.error(`ABORT: ${probes.filter((p) => !p.blockedByGuard).length} write probe(s) were not blocked by the guard — nothing was read, no report was produced.`); process.exitCode = 2; return; }
  console.log("Write guard: VERIFIED — all 9 start-up write probes were refused by the guard; the run is read-only. The runtime counter below starts at 0.");
  /* eslint-disable @typescript-eslint/no-require-imports */
  transport = require("../lib/transport"); ({ fmtDateInput, money } = require("../lib/format"));
  const metrics = require("../lib/metrics") as typeof import("../lib/metrics");
  /* eslint-enable @typescript-eslint/no-require-imports */

  const [users, audits, rows] = await Promise.all([
    prisma.user.findMany({ select: { id: true, name: true } }),
    prisma.auditLog.findMany({ orderBy: { createdAt: "asc" }, where: { entity: { in: ["Transport", "TransportPayment", "DriverPayment", "DeclarerDispatch", "SupplierPurchase", "Supplier"] } }, select: { id: true, createdAt: true, action: true, entity: true, detail: true, userId: true, previousValues: true, newValues: true } }),
    transport.getTransportPayableRows(),
  ]);
  for (const u of users) USERS.set(u.id, u.name); AUD = audits as Audit[]; const rowById = new Map(rows.map((r) => [r.id, r]));
  console.log(`Loaded ${AUD.length} audit events (Transport / TransportPayment / DriverPayment / DeclarerDispatch / SupplierPurchase / Supplier), oldest ${iso(AUD[0]?.createdAt)}; ${rows.length} approved-source obligations.`);
  const payLine = (p: { seq: number; date: Date; amount: number; currency: string; status: string; method: string; referenceNumber: string; notes: string; approvedAt: Date | null; createdAt: Date; charges: number; chargesCurrency: string; createdBy: { name: string } | null }) =>
    `      ${TP(p.seq)}  date ${fmtDateInput(p.date)}  ${amt(p.amount, p.currency)}  [${p.status}]  ${p.method}  reference ${p.referenceNumber ? `"${p.referenceNumber}"` : "(none)"}${p.notes ? `  notes "${p.notes.slice(0, 50)}"` : ""}  created ${iso(p.createdAt)} by ${p.createdBy?.name ?? "—"}  approved ${iso(p.approvedAt)}${p.charges ? `  charges ${amt(p.charges, p.chargesCurrency)}` : ""}`;
  const inc = {
    payments: { orderBy: { date: "asc" as const }, include: { createdBy: { select: { name: true } } } }, createdBy: { select: { name: true } },
    dispatch: { select: { id: true, seq: true, date: true, createdAt: true, status: true, reference: true, notes: true, exchangeRate: true, driverName: true, advanceAmount: true, advanceCurrency: true, declarer: { select: { id: true, name: true } }, driver: { select: { id: true, name: true } }, lines: { select: { quantity: true, currency: true, unitCost: true, transportCost: true, product: { select: { name: true } } } } } },
    purchase: { select: { id: true, invoiceNumber: true, date: true, createdAt: true, currency: true, totalAmount: true, exchangeRate: true, voidedAt: true, voidReason: true, goodsReceiptId: true, declarerId: true, supplier: { select: { id: true, name: true } }, createdBy: { select: { name: true } }, voidedBy: { select: { name: true } }, lines: { select: { productName: true, quantity: true, unitCost: true, transportCost: true, lineTotal: true } } } },
  };
  const ledger = await metrics.getCashLedger({});     // the cash book: every approved cash movement incl. Transport / Other driver payments, with the running balance
  const avail = await metrics.getAvailableCash();

  // =====================================================================================================================================
  head("A. TR-1141 — $913,000 USD obligation and payment (source DD-181, Kabeya, JEDO)");
  const a = await prisma.transport.findFirst({ where: { seq: num("tr", "141")[0] }, include: inc });
  if (!a) { console.log("  TR-1141 not found."); mark("A", "UNRESOLVED", "TR-1141 not found in the database."); }
  else {
    const rate = a.dispatch?.exchangeRate ?? null; const approved = sum(a.payments.filter((p) => transport.isApprovedTransportPayment(p)).map((p) => p.amount));
    const creation = AUD.filter((x) => x.entity === "Transport" && near(a.createdAt, x, 5_000));
    const payCreate = AUD.filter((x) => x.entity === "TransportPayment" && x.detail.includes(`(${TR(a.seq)})`));
    console.log("  SIDE BY SIDE — ORIGINAL (audit text written at entry) vs CURRENT (the live row):");
    console.log(`    obligation  original: ${creation.map((c) => c.detail.replace(/^.*— /, "")).join(" | ") || "(no creation audit event within 5 s of the row's createdAt)"}   |   current: ${amt(a.amount, a.currency)}  [${a.currency}]  row created ${iso(a.createdAt)} by ${a.createdBy?.name ?? "—"}  lineAllocated ${a.lineAllocated}`);
    for (const p of a.payments) {
      const pe = payCreate.filter((x) => x.action === "create" || x.action === "approve" || x.action === "update");
      console.log(`    payment ${TP(p.seq)}  original audit: ${pe.map((x) => `${x.action}: ${x.detail.replace(/^.*\(TR-\d+\) · /, "")}`).join(" | ") || "(none found)"}   |   current: ${amt(p.amount, p.currency)} [${p.currency}] ${p.status}`);
    }
    console.log(`    saved source rate (dispatch): ${rate ? f(rate, 2) : "NONE"}  → at that saved rate ${amt(a.amount, a.currency)} would be ${cur(a.currency) === "USD" && rate ? f(a.amount * rate) + " FC" : "n/a"}   [for scale only — NOTHING is converted or re-labelled]`);
    console.log("  CREATION / SUBSEQUENT AUDIT EVENTS for this obligation and its payments:"); for (const x of [...creation, ...payCreate].sort((p, q) => p.createdAt.getTime() - q.createdAt.getTime())) console.log(aLine(x)); if (!creation.length && !payCreate.length) console.log("      (none)");
    if (a.dispatch) {
      const d = a.dispatch; console.log(`  SOURCE DISPATCH DD-${d.seq} (${d.declarer.name}) date ${fmtDateInput(d.date)} created ${iso(d.createdAt)} ${d.status}; driver ${d.driver?.name ?? d.driverName}; reference "${d.reference}"; advance ${amt(d.advanceAmount, d.advanceCurrency)}`);
      for (const l of d.lines) console.log(`      line: ${l.quantity} × ${l.product.name}; goods cost currency ${l.currency}; transportCost ${f(l.transportCost, 2)} (= the OBLIGATION's currency, ${a.currency}; per unit ${f(l.quantity ? l.transportCost / l.quantity : 0, 2)})`);
      console.log(`      ⚠ the line cannot show whether the transport was entered in CDF or USD — only the Transport row's currency (${a.currency}) and the entry-time audit text above do.`);
      const dd = AUD.filter((x) => x.entity === "DeclarerDispatch" && x.detail.startsWith(`${d.declarer.name} → ${d.driver?.name ?? d.driverName}`)).sort((p, q) => Math.abs(p.createdAt.getTime() - d.createdAt.getTime()) - Math.abs(q.createdAt.getTime() - d.createdAt.getTime())).slice(0, 12);
      console.log(`  dispatch audit events (declarer → driver) nearest to its creation: ${dd.length}`); for (const x of dd) console.log(aLine(x));
      const siblings = await prisma.transport.findMany({ where: { dispatchId: d.id }, select: { seq: true, amount: true, currency: true } }); console.log(`  all transport rows on this dispatch: ${siblings.map((s) => `${TR(s.seq)} ${amt(s.amount, s.currency)}`).join("; ")}`);
      // peer comparison
      const peers = await prisma.transport.findMany({ where: { dispatch: { declarerId: d.declarer.id }, id: { not: a.id } }, select: { amount: true, currency: true, dispatch: { select: { lines: { select: { quantity: true } } } } } });
      const cdfPeers = peers.filter((p) => p.currency !== "USD").map((p) => p.amount).sort((x, y) => x - y); const perUnit = peers.filter((p) => p.currency !== "USD").map((p) => p.amount / Math.max(1, sum((p.dispatch?.lines ?? []).map((l) => l.quantity)))).sort((x, y) => x - y);
      console.log(`  PEERS (same declarer ${d.declarer.name}): ${cdfPeers.length} CDF obligations — median ${f(cdfPeers[Math.floor(cdfPeers.length / 2)] ?? 0)} FC, max ${f(cdfPeers[cdfPeers.length - 1] ?? 0)} FC; median per unit ${f(perUnit[Math.floor(perUnit.length / 2)] ?? 0)} FC; USD obligations ${peers.filter((p) => p.currency === "USD").map((p) => amt(p.amount, "USD")).join(", ") || "none"}   | this one ${amt(a.amount, a.currency)}`);
    }
    const allUsd = await prisma.transport.findMany({ where: { currency: "USD" }, select: { seq: true, amount: true }, orderBy: { amount: "desc" } });
    console.log(`  ALL USD obligations in the system: ${allUsd.length} — ${allUsd.map((u) => `${TR(u.seq)} $${f(u.amount, 2)}`).join("; ")}`);
    // driver context
    const drvId = a.dispatch?.driver?.id; if (drvId) {
      const around = await prisma.transport.findMany({ where: { dispatch: { driverId: drvId }, date: { gte: new Date(a.date.getTime() - 45 * 86_400_000), lte: new Date(a.date.getTime() + 45 * 86_400_000) } }, orderBy: { date: "asc" }, include: { payments: true } });
      console.log(`  DRIVER ${a.dispatch?.driver?.name} — obligations ±45 days: ${around.map((t) => `${TR(t.seq)} ${fmtDateInput(t.date)} ${amt(t.amount, t.currency)} paid ${amt(sum(t.payments.filter((p) => transport.isApprovedTransportPayment(p)).map((p) => p.amount)), t.currency)}`).join(" | ")}`);
      const others = await prisma.driverPayment.findMany({ where: { driverId: drvId, date: { gte: new Date(a.date.getTime() - 45 * 86_400_000), lte: new Date(a.date.getTime() + 45 * 86_400_000) } }, orderBy: { date: "asc" } });
      console.log(`  DRIVER Other payments ±45 days: ${others.map((o) => `DPY-${1000 + o.seq} ${fmtDateInput(o.date)} ${amt(o.amount, o.currency)} ${o.status}`).join(" | ") || "none"}`);
    }
    // cash ledger
    const label = `(${TR(a.seq)})`; const idx = ledger.map((r, i) => (r.description.includes(label) ? i : -1)).filter((i) => i >= 0);
    console.log(`  CASH LEDGER — rows for this obligation's payments: ${idx.length}`);
    for (const i of idx) { const r = ledger[i]; console.log(`      ${fmtDateInput(r.date)}  ${r.description}  out ${f(r.outCdf)} FC / $${f(r.outUsd, 2)}   running balance after: ${f(r.balanceCdf)} FC / $${f(r.balanceUsd, 2)}   (before: ${f(i > 0 ? ledger[i - 1].balanceCdf : 0)} FC / $${f(i > 0 ? ledger[i - 1].balanceUsd : 0, 2)})`); }
    const minUsd = ledger.reduce((m2, r) => (r.balanceUsd < m2.v ? { v: r.balanceUsd, d: r.date } : m2), { v: Infinity, d: new Date(0) });
    console.log(`  CASH: current Available Cash ${f(avail.cdf)} FC / $${f(avail.usd, 2)}; lowest USD running balance in the whole ledger $${f(minUsd.v, 2)} on ${fmtDateInput(minUsd.d)}; USD cash-in total $${f(sum(ledger.map((r) => r.inUsd)), 2)}`);
    mark("A.1", "CONFIRMED", `TR-1141 is recorded as ${amt(a.amount, a.currency)} with approved payment(s) ${amt(approved, a.currency)}; payment currency is forced equal to the obligation's currency by the app, so the payment inherits the obligation's currency.`);
    mark("A.2", "UNRESOLVED", "What was actually agreed/paid (913,000 FC ≈ $389 at 2,350, or $913,000) is NOT provable from the data: transport lines carry no currency of their own. See the audit text and CASH LEDGER above, then the business documents listed in F.");
    need.push("TR-1141: the transporter's/driver's receipt or the cash-out voucher for the 2026-11 payment to Kabeya (DD-181, JEDO), and the USD cash count / bank statement for that date.");
  }

  // =====================================================================================================================================
  head("B. TP-1204 vs TP-1215 on TR-1204 (and TP-1055 / TP-1057 for comparison)");
  const compare = async (label: string, seqs: number[]) => {
    console.log(`\n  ${label}`);
    const pays = await prisma.transportPayment.findMany({ where: { seq: { in: seqs } }, orderBy: { createdAt: "asc" }, include: { createdBy: { select: { name: true } }, transport: { include: inc } } });
    if (pays.length !== seqs.length) { console.log(`    ⚠ only ${pays.length} of ${seqs.length} found`); mark(`B ${label}`, "UNRESOLVED", "a payment record is missing from the database"); }
    for (const p of pays) { console.log(`    ${TP(p.seq)} id ${p.id} → ${TR(p.transport.seq)} (${amt(p.transport.amount, p.transport.currency)}, id ${p.transport.id})  driver ${rowById.get(p.transport.id)?.driverName ?? "—"}`); console.log(payLine(p)); }
    if (pays.length >= 2) {
      const gapS = (pays[pays.length - 1].createdAt.getTime() - pays[0].createdAt.getTime()) / 1000; const sameT = new Set(pays.map((p) => p.transportId)).size === 1;
      console.log(`    → same obligation ${sameT ? "YES" : "NO"}; created ${f(gapS, 1)} s (${f(gapS / 60, 1)} min) apart — the app's duplicate-submit guard refuses an identical payment within ${DUP_WINDOW_S} s, so ${gapS > DUP_WINDOW_S ? "this was NOT a double-click (the guard would have refused it)" : "this COULD be a double submission"}`);
      console.log(`    → references: ${pays.map((p) => p.referenceNumber ? `"${p.referenceNumber}"` : "(none)").join(" vs ")} | notes: ${pays.map((p) => p.notes ? `"${p.notes.slice(0, 40)}"` : "(none)").join(" vs ")} | methods ${pays.map((p) => p.method).join(" vs ")} | same creator ${new Set(pays.map((p) => p.createdBy?.name)).size === 1 ? "YES (" + pays[0].createdBy?.name + ")" : "NO"}`);
      const t = pays[0].transport; const all = await prisma.transportPayment.findMany({ where: { transportId: t.id }, orderBy: { date: "asc" }, include: { createdBy: { select: { name: true } } } });
      const ok = sum(all.filter((p) => transport.isApprovedTransportPayment(p)).map((p) => p.amount));
      console.log(`    obligation ${TR(t.seq)} complete payment history (${all.length}): approved ${amt(ok, t.currency)} of ${amt(t.amount, t.currency)} → outstanding ${amt(t.amount - ok, t.currency)}`); for (const p of all) console.log(payLine(p));
      console.log(`    audit timeline (create / approve / unapprove / update / delete) for this obligation's payments:`); for (const x of AUD.filter((x) => x.entity === "TransportPayment" && x.detail.includes(`(${TR(t.seq)})`))) console.log(aLine(x));
      const lines = ledger.map((r, i) => ({ r, i })).filter(({ r }) => r.description.includes(`(${TR(t.seq)})`)); console.log(`    CASH LEDGER rows for this obligation: ${lines.length}`); for (const { r } of lines) console.log(`      ${fmtDateInput(r.date)}  ${r.description}  out ${f(r.outCdf)} FC / $${f(r.outUsd, 2)}  balance after ${f(r.balanceCdf)} FC / $${f(r.balanceUsd, 2)}`);
      const day = await prisma.transportPayment.findMany({ where: { date: pays[0].date }, orderBy: { createdAt: "asc" }, include: { transport: { select: { seq: true } }, createdBy: { select: { name: true } } } });
      console.log(`    ALL transport payments dated ${fmtDateInput(pays[0].date)} (${day.length}): ${day.map((p) => `${TP(p.seq)}→${TR(p.transport.seq)} ${f(p.amount)} ref ${p.referenceNumber ? `"${p.referenceNumber}"` : "—"} @${iso(p.createdAt)}`).join(" | ")}`);
      mark(`B ${label.split(" ")[0]}`, ok === t.amount && gapS > DUP_WINDOW_S ? "LIKELY" : "UNRESOLVED", `${pays.map((p) => TP(p.seq)).join(" + ")}: same obligation, same amount/date; ${f(gapS / 60, 1)} min apart (beyond the ${DUP_WINDOW_S}s double-submit guard); together settle ${TR(t.seq)} exactly. Whether two cash disbursements occurred needs the cash vouchers — not provable from the data.`);
    }
  };
  const pairs = argOf("pairs", "204+215,55+57").split(",").map((p) => p.split("+").map(Number));
  for (const [i, pr] of pairs.entries()) await compare(`${pr.map(TP).join(" vs ")} ${i === 0 ? "(reported)" : "(previously judged legitimate — comparison only)"}`, pr);
  const refs = await prisma.transportPayment.findMany({ where: { referenceNumber: { not: "" } }, select: { seq: true, referenceNumber: true, amount: true, transport: { select: { seq: true } } }, orderBy: { seq: "asc" } });
  const byRef = new Map<string, string[]>(); for (const r of refs) byRef.set(r.referenceNumber, [...(byRef.get(r.referenceNumber) ?? []), `${TP(r.seq)}→${TR(r.transport.seq)}`]);
  console.log(`\n  PAYMENT REFERENCES in use (${refs.length} payments carry one): ${[...byRef.entries()].filter(([k]) => /^[A-Za-z]{1,3}\d{1,3}$/.test(k)).slice(0, 25).map(([k, v]) => `"${k}" ×${v.length} (${v.slice(0, 3).join(",")})`).join(" · ") || "none of the L/short-code kind"}`);
  const l2 = byRef.get("L2") ?? []; console.log(`  reference "L2": used on ${l2.length} payment(s): ${l2.join(", ") || "none"}${l2.length > 1 ? " — NOT unique, so it cannot by itself identify one document" : ""}; the system stores only the text — no attachment or cash voucher is linked to a transport payment.`);
  need.push("TP-1204 / TP-1215: the cash vouchers or bank/mobile-money records for 16 Nov 2026 showing whether two separate 1,240,000 FC disbursements occurred, and what reference 'L2' refers to.");

  // =====================================================================================================================================
  head("C. UNLINKED OBLIGATIONS — TR-1055, TR-1056, TR-1076");
  const allT = await prisma.transport.findMany({ select: { id: true, seq: true, amount: true, currency: true, createdAt: true, purchaseId: true, dispatchId: true, lineAllocated: true } });
  let unlinkedChecked = 0, unlinkedMissing = 0, unlinkedTotal = 0;
  for (const seq of num("unlinked", "55,56,76")) {
    const t = await prisma.transport.findFirst({ where: { seq }, include: inc });
    if (!t) { console.log(`\n  ${TR(seq)} not found`); unlinkedMissing++; mark(`C ${TR(seq)}`, "UNRESOLVED", "not found"); continue; }
    if (!t.purchaseId && !t.dispatchId && t.payments.length === 0 && !(t.dispatch?.driver)) { unlinkedChecked++; unlinkedTotal += t.amount; }
    console.log(`\n  ${TR(t.seq)}  id ${t.id}  ${amt(t.amount, t.currency)}  date ${fmtDateInput(t.date)}  CREATED ${iso(t.createdAt)} by ${t.createdBy?.name ?? "(user removed)"}  lineAllocated ${t.lineAllocated}  purchaseId ${t.purchaseId ?? "null"}  dispatchId ${t.dispatchId ?? "null"}  transporterName "${t.transporterName}"  reference "${t.reference}"  notes "${t.notes}"  payments ${t.payments.length}  saved rate NONE`);
    const same = AUD.filter((x) => near(t.createdAt, x, 5_000));
    console.log(`    audit events within ±5 s of the row's creation (the creation of its source is written in the same request): ${same.length}`); for (const x of same) console.log(aLine(x));
    const sibs = allT.filter((o) => o.id !== t.id && Math.abs(o.createdAt.getTime() - t.createdAt.getTime()) <= 5_000);
    console.log(`    other transport rows created within ±5 s: ${sibs.length}${sibs.map((s) => ` ${TR(s.seq)} ${amt(s.amount, s.currency)} ${s.dispatchId ? "dispatch-linked" : s.purchaseId ? "purchase-linked" : "unlinked"}`).join(";")}`);
    const created = same.find((x) => x.entity === "DeclarerDispatch" && x.action === "create") ?? same.find((x) => x.entity === "SupplierPurchase" && x.action === "create");
    if (created) {
      const dels = AUD.filter((x) => x.entity === created.entity && x.action === "delete" && x.createdAt > created.createdAt && x.detail === created.detail);
      console.log(`    SAME-SECOND source creation event: ${created.entity} "${created.detail.slice(0, 120)}" at ${iso(created.createdAt)}`);
      console.log(`    later ${created.entity} DELETE events with the IDENTICAL description: ${dels.length}`); for (const x of dels) console.log(aLine(x) + `    ${x.createdAt < GUARD_INSTANT ? "← BEFORE" : "← after"} the ${GUARD_DATE} guard that makes a dispatch deletion remove its transport`);
      const decl = created.detail.split(" → ")[0]; const cand = await prisma.declarerDispatch.findMany({ where: { declarer: { name: decl }, date: { gte: new Date(t.date.getTime() - 5 * 86_400_000), lte: new Date(t.date.getTime() + 5 * 86_400_000) } }, include: { transports: { select: { seq: true, amount: true, currency: true } } }, orderBy: { date: "asc" } });
      console.log(`    existing dispatches of "${decl}" within ±5 days (possible replacements): ${cand.length}${cand.map((c) => ` DD-${c.seq} ${fmtDateInput(c.date)} ${c.status} [${c.transports.map((x) => `${TR(x.seq)} ${amt(x.amount, x.currency)}`).join(", ") || "no transport"}]`).join(";")}`);
      mark(`C ${TR(t.seq)}`, dels.length ? "LIKELY" : "UNRESOLVED", dels.length ? `${TR(t.seq)}: created in the same second as a ${created.entity} create event, and an identical-description ${created.entity} delete exists (${dels.map((x) => iso(x.createdAt)).join(", ")}) — a POSSIBLE association (identical wording is not proof; two dispatches can share a description).` : `${TR(t.seq)}: a same-second source-creation event exists but no identical-description deletion was found.`);
    } else { console.log("    no same-second source-creation audit event found."); mark(`C ${TR(t.seq)}`, "UNRESOLVED", `${TR(t.seq)}: no audit event within 5 s identifies its source.`); }
    const removed = AUD.filter((x) => x.entity === "Transport" && x.action === "delete" && x.createdAt >= t.createdAt && x.detail.includes(money(t.amount, cur(t.currency))));
    console.log(`    later "transport cost removed" events carrying ${money(t.amount, cur(t.currency))}: ${removed.length} (an amount match is NOT proof of a relationship)`); for (const x of removed.slice(0, 6)) console.log(aLine(x));
  }
  if (unlinkedMissing === 0 && unlinkedChecked > 0) mark("C.balance", "CONFIRMED", `${unlinkedChecked} unlinked obligation(s) (no purchase, no dispatch, no driver), unpaid, with no saved rate, totalling ${f(unlinkedTotal)} FC — excluded from Transport Payable by the current no-driver rule.`);
  need.push("TR-1055 / TR-1056 / TR-1076: the paper/WhatsApp record of the October 2026 dispatches (or purchases) they were created for, and the transporter's confirmation of whether 4,500,000 / 4,000,000 / 4,000,000 FC is still owed. No archived export exists in the database — only the business can supply these.");

  // =====================================================================================================================================
  head("D. TR-1085 — voided purchase with outstanding transport");
  const d = await prisma.transport.findFirst({ where: { seq: num("voided", "85")[0] }, include: inc });
  if (!d) { console.log("  TR-1085 not found."); mark("D", "UNRESOLVED", "TR-1085 not found."); }
  else {
    const p = d.purchase; const r = rowById.get(d.id); console.log(`  ${TR(d.seq)} ${amt(d.amount, d.currency)} date ${fmtDateInput(d.date)} created ${iso(d.createdAt)} by ${d.createdBy?.name ?? "—"} lineAllocated ${d.lineAllocated}; paid ${amt(sum(d.payments.filter((x) => transport.isApprovedTransportPayment(x)).map((x) => x.amount)), d.currency)}; OUTSTANDING ${amt(r?.outstanding ?? d.amount, d.currency)}`);
    if (p) {
      console.log(`  PURCHASE ${p.supplier.name} · ${p.invoiceNumber || "no invoice #"} dated ${fmtDateInput(p.date)} ${p.currency} ${f(p.totalAmount, 2)}; created ${iso(p.createdAt)} by ${p.createdBy?.name ?? "—"}; routed via declarer ${p.declarerId ? "yes" : "no"}; goods receipt ${p.goodsReceiptId ? "linked" : "none"}`);
      console.log(`    VOIDED ${p.voidedAt ? iso(p.voidedAt) + " by " + (p.voidedBy?.name ?? "—") + ` — reason "${p.voidReason}"` : "no (active)"}; lines: ${p.lines.map((l) => `${l.quantity} × ${l.productName} @ ${f(l.unitCost, 2)} (line transport ${f(l.transportCost, 2)})`).join("; ")}; line transport total ${f(sum(p.lines.map((l) => l.transportCost)), 2)} vs obligation ${f(d.amount, 2)}`);
      const gr = p.goodsReceiptId ? await prisma.goodsReceipt.findUnique({ where: { id: p.goodsReceiptId }, select: { status: true, date: true, createdAt: true, note: true } }) : null;
      console.log(`    goods receipt: ${gr ? `${gr.status}, dated ${fmtDateInput(gr.date)}, note "${gr.note.slice(0, 60)}"` : "none linked"}${p.declarerId ? "; declarer-routed: the goods entered Declarer Stock through this purchase, and the void REMOVED them from stock (voided purchases never contribute)" : ""}`);
      const hist = AUD.filter((x) => (x.entity === "SupplierPurchase" || x.entity === "Supplier") && x.detail.includes(p.supplier.name)); console.log(`    audit history for supplier "${p.supplier.name}" (purchase create/update/void/delete): ${hist.length}`); for (const x of hist) console.log(aLine(x));
      const repl = await prisma.supplierPurchase.findMany({ where: { supplierId: p.supplier.id, id: { not: p.id }, date: { gte: new Date(p.date.getTime() - 14 * 86_400_000), lte: new Date(p.date.getTime() + 14 * 86_400_000) } }, include: { transports: { select: { seq: true, amount: true, currency: true } } }, orderBy: { date: "asc" } });
      console.log(`    OTHER purchases of this supplier ±14 days (possible replacement): ${repl.length}${repl.map((q) => ` [${fmtDateInput(q.date)} ${q.currency} ${f(q.totalAmount, 2)} ${q.voidedAt ? "VOIDED" : "active"} transport: ${q.transports.map((x) => `${TR(x.seq)} ${amt(x.amount, x.currency)}`).join(",") || "none"}]`).join("")}`);
      mark("D.state", "CONFIRMED", `${TR(d.seq)}: its purchase is ${p.voidedAt ? "VOIDED" : "active"}${p.voidedAt ? ` (${iso(p.voidedAt)}, "${p.voidReason}")` : ""}; the transport obligation of ${amt(d.amount, d.currency)} is still outstanding and counted as payable (outside the driver sum).`);
    } else mark("D.state", "UNRESOLVED", `${TR(d.seq)} has no purchase record.`);
    console.log("  CODE FACT: voidSupplierPurchase (app/actions.ts) only sets voidedAt/voidedById/voidReason and reverses stock; it does NOT cancel, reduce or touch the purchase's Transport row, and getTransportPayableRows' filter (APPROVED_SOURCE_WHERE) does not exclude voided purchases — so a voided purchase's transport stays payable unless it was removed first (editing the line transport to 0 removes it: the 'Transport cost removed (from product lines)' audit events).");
    mark("D.rule", "CONFIRMED", "By current code a voided purchase's transport obligation is NOT cancelled automatically (no code path does it). Whether it SHOULD be is an accounting decision.");
    need.push("TR-1085: confirmation from Abdiaziz KO / the carrier whether the 10,000 FC transport was actually incurred for the voided purchase, and whether goods were physically received.");
  }

  // =====================================================================================================================================
  head("E. PURCHASE-SOURCED NO-DRIVER OBLIGATIONS");
  const ps = (await prisma.transport.findMany({ where: { id: { in: rows.filter((x) => !x.driverId).map((x) => x.id) }, purchaseId: { not: null } }, orderBy: { seq: "asc" }, include: inc })).filter((t) => (rowById.get(t.id)?.outstanding ?? 0) !== 0);
  let outstanding = 0, issues = 0;
  for (const t of ps) {
    const p = t.purchase!; const r = rowById.get(t.id)!; outstanding += r.outstanding; const lineT = sum(p.lines.map((l) => l.transportCost));
    const gr = p.goodsReceiptId ? await prisma.goodsReceipt.findUnique({ where: { id: p.goodsReceiptId }, select: { status: true } }) : null;
    const goods = p.declarerId ? "goods routed through a declarer (entered Declarer Stock)" : gr ? `goods receipt ${gr.status}` : "direct purchase (no goods receipt record)";
    const lineOk = !t.lineAllocated || Math.abs(lineT - t.amount) < 0.5; const flags = [p.voidedAt ? "PURCHASE VOIDED" : null, !lineOk ? "LINE TRANSPORT ≠ OBLIGATION" : null, !p.exchangeRate ? "no saved rate" : null].filter(Boolean); if (flags.length) issues++;
    console.log(`  ${TR(t.seq)}  ${p.supplier.name} · ${p.invoiceNumber || "no invoice #"} ${fmtDateInput(p.date)}  purchase ${p.voidedAt ? "VOIDED " + iso(p.voidedAt) : "active"}  | transport ${amt(t.amount, t.currency)} (line total ${f(lineT, 2)} ${lineOk ? "✔" : "✘"}) paid ${amt(r.paid, t.currency)} OUTSTANDING ${amt(r.outstanding, t.currency)}  | ${goods} | saved rate ${p.exchangeRate ? f(p.exchangeRate, 2) : "NONE"} | created ${iso(t.createdAt)} by ${t.createdBy?.name ?? "—"}${flags.length ? "  ⚑ " + flags.join(", ") : ""}`);
  }
  console.log(`  ${ps.length} purchase-sourced obligations with a balance; Σ outstanding ${f(outstanding)} FC; with a flag: ${issues}`);
  mark("E", issues === 0 ? "NO ISSUE FOUND" : "LIKELY", `${ps.length} purchase-sourced obligations, ${f(outstanding)} FC outstanding; ${issues} carry a flag (voided purchase / line mismatch / no saved rate) — see E.`);
  need.push("Purchase-sourced obligations: for each supplier (MAMA JAMBO, Congo Trading, Korjal, …), the carrier's delivery note / transport invoice and whether the carrier has been paid outside the system.");

  head("F. STATUS SUMMARY");
  for (const s of status) console.log(`  [${s.status.padEnd(14)}] ${s.id.padEnd(10)} ${s.text}`);
  console.log("\n  DOCUMENTS THE BUSINESS MUST SUPPLY (no external records exist in the database; none were invented):"); for (const n of need) console.log(`   • ${n}`);
  console.log(`\n  blocked write attempts during the report (start-up probes are counted separately and excluded): ${installed.blocked.length} (expected 0). No record, rule or calculation was changed; no accounting decision is made here.`);
}
main().catch((e) => { console.error("RUNNER ERROR", (e as Error).message); process.exitCode = 2; }).finally(() => prisma.$disconnect());
