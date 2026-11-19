// READ-ONLY Transport investigation (2026-11-19), the SECOND production diagnostic. Evidence only — it changes no rule, no calculation and no record, and it makes NO accounting decision.
//   A. every USD-denominated Transport obligation (the $913,000 driver-linked total): record, source lines, saved rate, payments, audit trail, and indicators for/against "genuine USD"
//   B. TP-1204 vs TP-1215 (and, for comparison, TP-1055 vs TP-1057): same obligation?, full payment history of that obligation, audit timeline
//   C. TR-1055 / TR-1056 / TR-1076 (and every other UNLINKED obligation): full record, payments, what can/cannot be recovered about the deleted source dispatch, candidate audit events, look-alike obligations
//   D. every purchase-sourced / no-driver obligation: supplier, purchase, saved rate, outstanding, void state, purchase-line transport reconciliation, audit trail; independent total reconciliation
//   E. unresolved questions and a summary that separates CONFIRMED findings (read from the data) from POSSIBLE explanations (indicators)
//
// SAFETY — read-only by construction:
//   1. lib/readOnlyPrisma.ts installs a Prisma client extension (rule: lib/readOnlyGuard.ts) as THE shared client BEFORE lib/db or any app module loads;
//   2. at start-up 9 kinds of write (model create/update/delete/upsert, a write inside a transaction, $executeRaw, raw DELETE, raw CTE write) are attempted and ALL must be refused — otherwise the script aborts (exit 2) before reading anything;
//   3. no migration, seed, backfill, cleanup or repair exists in this file; it never prints DATABASE_URL, a password or any other secret (database NAME and host only).
// Usage (Render Shell, from the project root):   npx tsx scripts/transportInvestigation.ts
// Exit code: 0 = ran to the end (findings are in the report; this script does not judge them), 2 = could not run (guard not verified / error).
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
// ---- the guard goes first: nothing that can reach Prisma is loaded before it
const guardLib = require("../lib/readOnlyPrisma") as typeof import("../lib/readOnlyPrisma");
const installed = guardLib.installReadOnlyPrisma(process.env.DATABASE_URL ?? "");
const { prisma } = require("../lib/db") as typeof import("../lib/db");
/* eslint-enable @typescript-eslint/no-require-imports */
// The app modules that READ data are loaded only AFTER every safety probe has passed (inside main) — no application code runs before then.
let transport!: typeof import("../lib/transport");
let rateRes!: typeof import("../lib/rateResolution");
let fmtDateInput!: typeof import("../lib/format").fmtDateInput;
let money!: typeof import("../lib/format").money;

const f = (n: number, d = 0) => (Math.round(n * 10 ** d) / 10 ** d + 0).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const cur = (c: string) => (c === "USD" ? "USD" : "CDF") as "CDF" | "USD";
const amt = (n: number, c: string) => (cur(c) === "USD" ? `$${f(n, 2)}` : `${f(n)} FC`);
const TR = (seq: number) => `TR-${1000 + seq}`, TP = (seq: number) => `TP-${1000 + seq}`;
const head = (t: string) => console.log(`\n${"=".repeat(8)} ${t}`);
const confirmed: string[] = [], possible: string[] = [], unresolved: string[] = [];
// Optional arguments (defaults = the records named in the 2026-11-19 request): --pairs=204+215,55+57  (TP numbers minus 1000, first pair = the reported possible duplicate)   --unlinked=55,56,76  (TR numbers minus 1000)
const argOf = (name: string, def: string) => (process.argv.find((a) => a.startsWith(`--${name}=`)) ?? `--${name}=${def}`).split("=")[1];
const PAIRS = argOf("pairs", "204+215,55+57").split(",").map((p) => p.split("+").map(Number)).filter((p) => p.every(Number.isFinite));
const UNLINKED_FOCUS = argOf("unlinked", "55,56,76").split(",").map(Number).filter(Number.isFinite);
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : "—");

type AuditRow = { id: string; createdAt: Date; action: string; entity: string; detail: string; userId: string | null; previousValues: string | null; newValues: string | null };
let AUDITS: AuditRow[] = []; const USERS = new Map<string, string>();
const who = (id: string | null | undefined) => (id ? USERS.get(id) ?? "(user removed)" : "—");
const auditLine = (a: AuditRow) => `      ${iso(a.createdAt)}  ${a.action.padEnd(9)} ${a.entity.padEnd(16)} by ${who(a.userId)} — ${a.detail.slice(0, 150)}${a.previousValues || a.newValues ? `  [before: ${(a.previousValues ?? "").slice(0, 80)} | after: ${(a.newValues ?? "").slice(0, 80)}]` : ""}`;
const auditHits = (needles: string[], entities?: string[]) => AUDITS.filter((a) => (!entities || entities.includes(a.entity)) && needles.some((n) => n && a.detail.includes(n)));

async function main() {
  const url = process.env.DATABASE_URL ?? ""; const m = /@([^/:]+)(?::\d+)?\/([^?]+)/.exec(url);
  console.log(`TRANSPORT INVESTIGATION (read-only, evidence only) — database "${m?.[2] ?? "?"}" on host "${m?.[1] ?? "?"}" ${/localhost|127\.0\.0\.1/.test(url) ? "(LOCAL)" : "(REMOTE — treat as production)"}   [credentials never printed]`);
  console.log(`Run at ${new Date().toISOString()}   deployed commit: ${process.env.RENDER_GIT_COMMIT ? process.env.RENDER_GIT_COMMIT.slice(0, 12) : "unknown (RENDER_GIT_COMMIT not set)"}`);
  // ---- SAFETY CHECK 1: the app's shared client IS the guarded client (lib/db reused globalThis.prisma) — no alternate unguarded client
  if ((prisma as unknown) !== installed.client || (globalThis as unknown as { prisma?: unknown }).prisma !== installed.client) { console.error("ABORT: the shared Prisma client is not the guarded client — nothing was read."); process.exitCode = 2; return; }
  console.log("Shared client: the application's Prisma client (lib/db) IS the guarded client.");
  // ---- SAFETY CHECK 2: nine write probes, each must be refused BY THE GUARD; any failure aborts BEFORE any data query or application module load
  const probes = await guardLib.runStartupProbes(prisma, installed.blocked);
  for (const p of probes) console.log(`  probe ${p.n}/9  ${p.name.padEnd(42)} ${p.operation.padEnd(40)} → ${p.blockedByGuard ? "BLOCKED" : "NOT BLOCKED"}: ${p.actual}`);
  if (probes.length !== 9 || probes.some((p) => !p.blockedByGuard)) { console.error(`ABORT: ${probes.filter((p) => !p.blockedByGuard).length} write probe(s) were not blocked by the guard — nothing was read, no report was produced.`); process.exitCode = 2; return; }
  console.log("Write guard: VERIFIED — all 9 start-up write probes were refused by the guard (none reached the database); the whole run is read-only. The runtime counter below starts at 0 and counts only attempts made AFTER this check.");
  // ---- only now may application code that reads data load
  /* eslint-disable @typescript-eslint/no-require-imports */
  transport = require("../lib/transport"); rateRes = require("../lib/rateResolution"); ({ fmtDateInput, money } = require("../lib/format"));
  /* eslint-enable @typescript-eslint/no-require-imports */

  // ---- load everything once (reads only)
  const [financeRate, rows, users, audits] = await Promise.all([
    rateRes.getActiveFinanceRate(), transport.getTransportPayableRows(),
    prisma.user.findMany({ select: { id: true, name: true } }),
    prisma.auditLog.findMany({ where: { entity: { in: ["Transport", "TransportPayment", "DriverPayment", "DeclarerDispatch", "SupplierPurchase"] } }, orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true, action: true, entity: true, detail: true, userId: true, previousValues: true, newValues: true } }),
  ]);
  for (const u of users) USERS.set(u.id, u.name); AUDITS = audits as AuditRow[];
  const rowById = new Map(rows.map((r) => [r.id, r]));
  console.log(`Loaded: ${rows.length} approved-source obligations, ${AUDITS.length} audit events (Transport / TransportPayment / DriverPayment / DeclarerDispatch / SupplierPurchase). Finance rate ${financeRate ? f(financeRate, 2) : "none"} (used ONLY where labelled "Finance fallback"; never as a silent substitute).`);
  const tInclude = {
    payments: { orderBy: { date: "asc" as const }, include: { createdBy: { select: { name: true } } } }, createdBy: { select: { name: true } },
    dispatch: { select: { id: true, seq: true, date: true, status: true, reference: true, exchangeRate: true, driverName: true, advanceAmount: true, advanceCurrency: true, declarer: { select: { name: true } }, driver: { select: { name: true } }, lines: { select: { quantity: true, currency: true, transportCost: true } } } },
    purchase: { select: { id: true, invoiceNumber: true, date: true, currency: true, exchangeRate: true, totalAmount: true, voidedAt: true, voidReason: true, supplier: { select: { name: true } }, lines: { select: { transportCost: true } } } },
  };
  const rateOf = (t: { dispatch: { exchangeRate: number | null } | null; purchase: { exchangeRate: number | null } | null }) => t.dispatch ? t.dispatch.exchangeRate : t.purchase ? t.purchase.exchangeRate : null;
  const payLine = (p: { seq: number; date: Date; amount: number; currency: string; status: string; method: string; referenceNumber: string; notes: string; approvedAt: Date | null; createdAt: Date; charges: number; chargesCurrency: string; version: number; locked: boolean; createdBy: { name: string } | null }) =>
    `      ${TP(p.seq)}  date ${fmtDateInput(p.date)}  ${amt(p.amount, p.currency)}  [${p.status}${p.locked ? ", locked" : ""}, v${p.version}]  ${p.method}${p.referenceNumber ? ` ref "${p.referenceNumber}"` : ""}${p.notes ? ` notes "${p.notes.slice(0, 40)}"` : ""}  created ${iso(p.createdAt)} by ${p.createdBy?.name ?? "—"}  approved ${iso(p.approvedAt)}${p.charges ? `  charges ${amt(p.charges, p.chargesCurrency)}` : ""}`;

  // =====================================================================================================================================
  head("A. USD-DENOMINATED TRANSPORT OBLIGATIONS (the $913,000 driver-linked total)");
  const usdAll = await prisma.transport.findMany({ where: { currency: "USD" }, orderBy: { seq: "asc" }, include: tInclude });
  const usdDriver = usdAll.filter((t) => rowById.get(t.id)?.driverId), usdNoDriver = usdAll.filter((t) => !rowById.get(t.id)?.driverId && rowById.has(t.id));
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const paidUsd = (t: (typeof usdAll)[number]) => sum(t.payments.filter((p) => transport.isApprovedTransportPayment(p) && p.currency === "USD").map((p) => p.amount));
  console.log(`  USD obligations: ${usdAll.length} total — driver-linked ${usdDriver.length} (amount $${f(sum(usdDriver.map((t) => t.amount)), 2)}, approved USD payments $${f(sum(usdDriver.map(paidUsd)), 2)}); no-driver ${usdNoDriver.length}; not in the approved-source set ${usdAll.length - usdDriver.length - usdNoDriver.length}`);
  const amounts = usdDriver.map((t) => t.amount).sort((a, b) => a - b);
  if (amounts.length) console.log(`  driver-linked USD amounts: min $${f(amounts[0], 2)} · median $${f(amounts[Math.floor(amounts.length / 2)], 2)} · max $${f(amounts[amounts.length - 1], 2)} · ≥ $10,000: ${amounts.filter((a) => a >= 10_000).length} · whole-thousand amounts: ${amounts.filter((a) => a % 1000 === 0).length}`);
  confirmed.push(`USD obligations: ${usdDriver.length} driver-linked totalling $${f(sum(usdDriver.map((t) => t.amount)), 2)}; approved USD payments on them $${f(sum(usdDriver.map(paidUsd)), 2)}; outstanding $${f(sum(usdDriver.map((t) => t.amount - paidUsd(t))), 2)}.`);
  const shown = usdDriver.length <= 60 ? usdDriver : [...usdDriver].sort((a, b) => b.amount - a.amount).slice(0, 40);
  if (usdDriver.length > 60) console.log(`  (${usdDriver.length} rows — showing the 40 largest in full; the amount distribution above covers all)`);
  let usdAsCdfIndicators = 0, usdGenuineIndicators = 0;
  for (const t of shown) {
    const r = rowById.get(t.id); const rate = rateOf(t);
    const lineSumUsd = t.dispatch ? sum(t.dispatch.lines.filter((l) => l.currency === "USD").map((l) => l.transportCost)) : 0;
    const lineSumCdf = t.dispatch ? sum(t.dispatch.lines.filter((l) => l.currency !== "USD").map((l) => l.transportCost)) : 0;
    const purchaseLines = t.purchase ? sum(t.purchase.lines.map((l) => l.transportCost)) : 0;
    console.log(`  ${TR(t.seq)}  id ${t.id}  driver ${r?.driverName ?? "—"}  date ${fmtDateInput(t.date)}  created ${iso(t.createdAt)} by ${t.createdBy?.name ?? "—"}  lineAllocated ${t.lineAllocated}  ref "${t.reference}"  notes "${t.notes.slice(0, 50)}"  transporterName "${t.transporterName}"`);
    console.log(`      AMOUNT ${amt(t.amount, "USD")}  | saved rate ${rate ? f(rate, 2) + " (source " + (t.dispatch ? "dispatch" : "purchase") + ")" : "NONE saved"}  | value at the SAVED rate: ${rate ? `${f(t.amount * rate)} FC` : "not converted (no saved rate; a Finance fallback would be labelled)"}  | outstanding ${amt(r?.outstanding ?? t.amount - paidUsd(t), "USD")}  [${r?.status ?? "?"}]`);
    if (t.dispatch) console.log(`      source: Declarer Dispatch DD-${t.dispatch.seq} (${t.dispatch.declarer.name}) ${fmtDateInput(t.dispatch.date)} ${t.dispatch.status}, ref "${t.dispatch.reference}"; its lines carry transport cost: USD ${f(lineSumUsd, 2)} · CDF ${f(lineSumCdf)}; dispatch advance ${amt(t.dispatch.advanceAmount, t.dispatch.advanceCurrency)}`);
    else if (t.purchase) console.log(`      source: Purchase ${t.purchase.supplier.name} · ${t.purchase.invoiceNumber || "no invoice #"} ${fmtDateInput(t.purchase.date)} ${t.purchase.currency}; its lines carry transport cost ${f(purchaseLines, 2)}`);
    else console.log("      source: NONE (unlinked)");
    const pays = t.payments; console.log(`      payments (${pays.length}): approved ${amt(sum(pays.filter((p) => transport.isApprovedTransportPayment(p)).map((p) => p.amount)), "USD")}; currencies ${[...new Set(pays.map((p) => p.currency))].join("/") || "—"}`);
    for (const p of pays) console.log(payLine(p));
    const hits = auditHits([money(t.amount, "USD"), `(${TR(t.seq)})`, TR(t.seq)], ["Transport", "TransportPayment"]).sort((x, y) => Math.abs(x.createdAt.getTime() - t.createdAt.getTime()) - Math.abs(y.createdAt.getTime() - t.createdAt.getTime())); console.log(`      audit events mentioning this amount / ${TR(t.seq)}: ${hits.length}`); for (const a of hits.slice(0, 8)) console.log(auditLine(a));
    // indicators — labelled, never conclusions
    if (lineSumCdf > 0 && Math.abs(lineSumCdf - t.amount) < 0.5) { usdAsCdfIndicators++; console.log(`      ⚑ POSSIBLE INDICATOR (CDF recorded as USD): the source dispatch's lines carry exactly ${f(lineSumCdf)} in CDF — the same number as this USD obligation`); }
    if (lineSumUsd > 0 && Math.abs(lineSumUsd - t.amount) < 0.005) { usdGenuineIndicators++; console.log("      ✔ INDICATOR (genuine USD): the source dispatch's lines carry the same amount in USD"); }
    if (t.amount >= 10_000) console.log(`      ⚑ size indicator: ${amt(t.amount, "USD")} is large for one transport leg (at the Finance rate ≈ ${f(t.amount * (financeRate ?? 0))} FC) — an indicator only`);
  }
  console.log(`  indicators over the rows shown: "CDF number recorded as USD" ${usdAsCdfIndicators} · "source lines agree it is USD" ${usdGenuineIndicators}`);
  if (usdAsCdfIndicators > 0) possible.push(`USD obligations: ${usdAsCdfIndicators} row(s) whose source dispatch lines carry the identical number in CDF — a CDF amount may have been saved as USD (needs owner confirmation against the paper records).`);
  if (usdDriver.length && usdAsCdfIndicators === 0 && usdGenuineIndicators === 0) unresolved.push("USD obligations: no source-line evidence either way (lines carry no matching transport cost) — genuineness cannot be established from the data alone.");
  // USD Other driver payments and stray-currency payments
  const usdOther = await prisma.driverPayment.findMany({ where: { currency: "USD" }, select: { seq: true, amount: true, status: true, date: true } });
  console.log(`  USD "Other" driver payments: ${usdOther.length}${usdOther.slice(0, 10).map((p) => ` DPY-${1000 + p.seq} ${amt(p.amount, "USD")} ${p.status} ${fmtDateInput(p.date)}`).join(";")}`);

  // =====================================================================================================================================
  head(`B. PAYMENT COMPARISON — ${PAIRS.map((p) => p.map(TP).join(" vs ")).join(" ; ")} (first = reported possible duplicate, the rest = comparison)`);
  const compare = async (label: string, seqs: number[]) => {
    console.log(`\n  ${label}`);
    const pays = await prisma.transportPayment.findMany({ where: { seq: { in: seqs } }, include: { createdBy: { select: { name: true } }, transport: { include: tInclude } } });
    for (const s of seqs) if (!pays.find((p) => p.seq === s)) { console.log(`    ${TP(s)}: NOT FOUND in the database (deleted? audit below)`); unresolved.push(`${TP(s)} does not exist in the database.`); }
    for (const p of pays) {
      const t = p.transport; const r = rowById.get(t.id);
      console.log(`    ${TP(p.seq)}  id ${p.id}  → obligation ${TR(t.seq)} (id ${t.id})  driver ${r?.driverName ?? "—"}  obligation ${amt(t.amount, t.currency)} dated ${fmtDateInput(t.date)}  source ${t.dispatch ? `DD-${t.dispatch.seq}` : t.purchase ? `purchase ${t.purchase.supplier.name}` : "none"}`);
      console.log(payLine(p).replace(/^ {6}/, "      "));
    }
    const sameT = pays.length > 1 && new Set(pays.map((p) => p.transportId)).size === 1;
    if (pays.length > 1) console.log(`    → linked to the SAME obligation: ${sameT ? "YES" : "NO"}; same amount ${new Set(pays.map((p) => p.amount)).size === 1 ? "YES" : "NO"}; same date ${new Set(pays.map((p) => fmtDateInput(p.date))).size === 1 ? "YES" : "NO"}; same creator ${new Set(pays.map((p) => p.createdBy?.name)).size === 1 ? "YES (" + pays[0].createdBy?.name + ")" : "NO"}; created ${f(Math.abs(pays[0].createdAt.getTime() - pays[pays.length - 1].createdAt.getTime()) / 60000, 1)} minutes apart; method/ref: ${pays.map((p) => `${p.method}/"${p.referenceNumber}"`).join(" vs ")}`);
    const tids = [...new Set(pays.map((p) => p.transportId))];
    for (const id of tids) {
      const t = pays.find((p) => p.transportId === id)!.transport; const all = await prisma.transportPayment.findMany({ where: { transportId: id }, orderBy: { date: "asc" }, include: { createdBy: { select: { name: true } } } });
      const approved = sum(all.filter((p) => transport.isApprovedTransportPayment(p)).map((p) => p.amount));
      console.log(`    obligation ${TR(t.seq)} complete payment history (${all.length}): approved ${amt(approved, t.currency)} of ${amt(t.amount, t.currency)} → outstanding ${amt(t.amount - approved, t.currency)}${approved > t.amount ? "  ⚠ OVERPAID" : ""}`);
      for (const p of all) console.log(payLine(p));
      const tl = auditHits([`(${TR(t.seq)})`], ["TransportPayment"]); console.log(`    audit timeline for payments of ${TR(t.seq)} (${tl.length} events):`); for (const a of tl) console.log(auditLine(a));
      const pairSum = sum(pays.filter((p) => p.transportId === id).map((p) => p.amount)), otherSum = approved - pairSum;
      console.log(`    arithmetic: the compared payments total ${amt(pairSum, t.currency)}; the other approved payments ${amt(otherSum, t.currency)}; obligation ${amt(t.amount, t.currency)}${Math.abs(approved - t.amount) < 0.5 ? " — the payments settle the obligation EXACTLY with both counted" : approved > t.amount ? " — exceeds the obligation" : " — obligation not fully settled"}`);
      if (Math.abs(approved - t.amount) < 0.5 && pays.length > 1) confirmed.push(`${label.split(" ")[0]}: with BOTH payments counted, ${TR(t.seq)} is settled exactly (${amt(approved, t.currency)}) — removing either would leave ${amt(pays[0].amount, t.currency)} outstanding.`);
      else if (approved > t.amount) possible.push(`${TR(t.seq)} is overpaid by ${amt(approved - t.amount, t.currency)} — a duplicate payment is possible.`);
    }
    const lost = auditHits(seqs.map((s) => `(${TP(s)})`).concat(seqs.map((s) => TP(s))), ["TransportPayment"]); if (lost.length) { console.log(`    audit events naming these payment numbers: ${lost.length}`); for (const a of lost) console.log(auditLine(a)); }
  };
  for (const [i, pair] of PAIRS.entries()) await compare(`${pair.map(TP).join(" vs ")} ${i === 0 ? "(reported possible duplicate)" : "(comparison — previously judged legitimate)"}`, pair);

  // =====================================================================================================================================
  head(`C. UNLINKED OBLIGATIONS — ${UNLINKED_FOCUS.map(TR).join(", ")} and every other unlinked obligation with a balance`);
  const unlinkedAll = await prisma.transport.findMany({ where: { purchaseId: null, dispatchId: null }, orderBy: { seq: "asc" }, include: tInclude });
  console.log(`  unlinked obligations in the database (no purchase, no dispatch): ${unlinkedAll.length}: ${unlinkedAll.map((t) => `${TR(t.seq)} ${amt(t.amount, t.currency)}${rowById.get(t.id) && rowById.get(t.id)!.outstanding !== 0 ? ` (outstanding ${amt(rowById.get(t.id)!.outstanding, t.currency)})` : " (settled)"}`).join("; ")}`);
  const focus = unlinkedAll.filter((t) => UNLINKED_FOCUS.includes(t.seq) || (rowById.get(t.id)?.outstanding ?? 0) !== 0);
  const deleteEvents = AUDITS.filter((a) => a.action === "delete" && ["DeclarerDispatch", "SupplierPurchase", "Transport"].includes(a.entity));
  console.log(`  what the database can and cannot tell: Transport.dispatchId is ON DELETE SET NULL — deleting a dispatch silently turns its obligations into "unlinked"; the dispatch row and its lines are GONE (not recoverable from the live tables); only the audit trail (detail text, no record ids) and the obligation's own fields survive.`);
  console.log(`  audit: ${deleteEvents.filter((a) => a.entity === "DeclarerDispatch").length} Declarer Dispatch deletions, ${deleteEvents.filter((a) => a.entity === "SupplierPurchase").length} Supplier Purchase deletions and ${deleteEvents.filter((a) => a.entity === "Transport").length} transport-cost removals recorded in total.`);
  let unlinkedOutstanding = 0;
  for (const t of focus) {
    const r = rowById.get(t.id); const approved = sum(t.payments.filter((p) => transport.isApprovedTransportPayment(p)).map((p) => p.amount)); unlinkedOutstanding += t.amount - approved;
    console.log(`\n  ${TR(t.seq)}  id ${t.id}  ${amt(t.amount, t.currency)}  dated ${fmtDateInput(t.date)}  created ${iso(t.createdAt)} by ${t.createdBy?.name ?? "(user removed)"}  lineAllocated ${t.lineAllocated}`);
    console.log(`      transporterName "${t.transporterName}"  reference "${t.reference}"  notes "${t.notes}"  purchaseId ${t.purchaseId ?? "null"}  dispatchId ${t.dispatchId ?? "null"}`);
    console.log(`      saved exchange rate: NONE (no source remains) → a CDF obligation can only be valued at the Finance rate (${financeRate ? f(financeRate, 2) : "none"}) — labelled FALLBACK, never a historical rate`);
    console.log(`      payments (${t.payments.length}): approved ${amt(approved, t.currency)} → remaining balance ${amt(t.amount - approved, t.currency)} [${r?.status ?? "?"}]`); for (const p of t.payments) console.log(payLine(p));
    // candidate audit trail: events whose detail carries this amount, plus deletions shortly before/after creation
    const byAmount = auditHits([money(t.amount, cur(t.currency))], ["Transport", "DeclarerDispatch", "SupplierPurchase"]);
    console.log(`      audit events carrying this exact amount (${money(t.amount, cur(t.currency))}): ${byAmount.length}`); for (const a of byAmount.slice(0, 10)) console.log(auditLine(a));
    const afterDeletes = deleteEvents.filter((a) => a.createdAt >= t.createdAt && a.entity !== "SupplierPurchase" && a.entity !== "TransportPayment").slice(0, 12);
    console.log(`      source-removal CANDIDATES (Declarer Dispatch deletions / transport-cost removals recorded after this obligation was created; the audit text has no record id, so a match is an indicator only): ${afterDeletes.length}`); for (const a of afterDeletes) console.log(auditLine(a));
    const sims = await prisma.transport.findMany({ where: { amount: t.amount, currency: t.currency, id: { not: t.id }, date: { gte: new Date(t.date.getTime() - 5 * 86_400_000), lte: new Date(t.date.getTime() + 5 * 86_400_000) } }, include: { payments: true } });
    console.log(`      look-alike obligations (same amount & currency, ±5 days): ${sims.length}${sims.map((s) => ` ${TR(s.seq)} ${fmtDateInput(s.date)} ${s.dispatchId ? "dispatch-linked" : s.purchaseId ? "purchase-linked" : "unlinked"} paid ${amt(sum(s.payments.filter((p) => transport.isApprovedTransportPayment(p)).map((p) => p.amount)), s.currency)}`).join(";")}`);
    if (sims.some((s) => s.dispatchId || s.purchaseId)) possible.push(`${TR(t.seq)}: a linked look-alike obligation (same amount, ±5 days) exists — the unlinked row may be a superseded/duplicate copy of it.`);
    console.log(`      supporting documentation recoverable: purchase ${t.purchaseId ? "yes" : "NO (none linked)"}, supplier ${t.purchase ? "yes" : "NO"}, driver ${t.transporterName ? `only the free-text name "${t.transporterName}"` : "NO"}, source dispatch NO (deleted)`);
  }
  confirmed.push(`Unlinked obligations: ${unlinkedAll.length} exist; the focus rows ${focus.map((t) => TR(t.seq)).join(", ")} total ${f(sum(focus.map((t) => t.amount)))} FC with remaining balance ${f(unlinkedOutstanding)} FC; none has a source, a saved rate or a driver.`);
  unresolved.push("Unlinked obligations: the deleted source dispatch cannot be recovered from live tables; whether each balance is still genuinely owed needs the owner's paper/cash records.");

  // =====================================================================================================================================
  head("D. PURCHASE-SOURCED / NO-DRIVER OBLIGATIONS (excluded from Transport Payable by the current rule)");
  const noDriverRows = rows.filter((r) => !r.driverId); const noDriverIds = new Set(noDriverRows.map((r) => r.id));
  const nd = await prisma.transport.findMany({ where: { id: { in: [...noDriverIds] } }, orderBy: { seq: "asc" }, include: tInclude });
  const purchaseSourced = nd.filter((t) => t.purchaseId); const dispatchNoDriver = nd.filter((t) => t.dispatchId);
  console.log(`  no-driver obligations: ${nd.length} — purchase-sourced ${purchaseSourced.length}, unlinked ${nd.filter((t) => !t.purchaseId && !t.dispatchId).length}, dispatch-sourced without a driver ${dispatchNoDriver.length}`);
  let psOutstanding = 0; const psUnsupported: string[] = [];
  for (const t of purchaseSourced) {
    const r = rowById.get(t.id)!; const p = t.purchase; const approved = sum(t.payments.filter((x) => transport.isApprovedTransportPayment(x)).map((x) => x.amount)); psOutstanding += r.outstanding;
    const rate = p?.exchangeRate ?? null; const lineT = p ? sum(p.lines.map((l) => l.transportCost)) : 0;
    const rs = transport.transportSourceRate(r, financeRate);
    console.log(`  ${TR(t.seq)}  id ${t.id}  supplier ${p?.supplier.name ?? "— (purchase missing)"}  purchase ${p?.invoiceNumber || "no invoice #"} dated ${p ? fmtDateInput(p.date) : "—"} (${p?.currency ?? "—"} ${p ? f(p.totalAmount, p.currency === "USD" ? 2 : 0) : "—"})  created ${iso(t.createdAt)} by ${t.createdBy?.name ?? "—"}`);
    console.log(`      obligation ${amt(t.amount, t.currency)} (lineAllocated ${t.lineAllocated})  paid ${amt(approved, t.currency)}  OUTSTANDING ${amt(r.outstanding, t.currency)}  [${r.status}]  approval: no approval step (purchase-sourced counts as approved)  | saved rate ${rate ? f(rate, 2) : "NONE"} → used ${rs.rate ? f(rs.rate, 2) : "none"} (${rateRes.RATE_SOURCE_LABEL[rs.source]})  | related driver/transport: ${t.transporterName ? `"${t.transporterName}"` : "none recorded"}`);
    console.log(`      purchase lines' transport cost total ${f(lineT, 2)} ${lineT > 0 && t.lineAllocated ? (Math.abs(lineT - t.amount) < 0.5 ? "— equals the obligation ✔" : "— DIFFERS from the obligation ⚠") : t.lineAllocated ? "(lineAllocated but lines carry no transport cost ⚠)" : "(standalone obligation, not line-allocated)"}  | purchase voided: ${p?.voidedAt ? `YES ${iso(p.voidedAt)} "${p.voidReason}"` : "no"}`);
    const hits = auditHits([p ? `${p.supplier.name} · ${p.invoiceNumber || "no invoice #"}` : "§none§", money(t.amount, cur(t.currency))], ["SupplierPurchase", "Transport"]);
    hits.sort((x, y) => Math.abs(x.createdAt.getTime() - t.createdAt.getTime()) - Math.abs(y.createdAt.getTime() - t.createdAt.getTime())); // nearest to the obligation's creation first
    console.log(`      audit events (purchase / this amount), nearest to this obligation's creation first: ${hits.length}`); for (const a of hits.slice(0, 6)) console.log(auditLine(a));
    if (!p) psUnsupported.push(`${TR(t.seq)}: purchase record missing`);
    if (p?.voidedAt) psUnsupported.push(`${TR(t.seq)}: purchase is VOIDED but its transport obligation is still outstanding ${amt(r.outstanding, t.currency)}`);
    if (t.lineAllocated && p && Math.abs(lineT - t.amount) >= 0.5) psUnsupported.push(`${TR(t.seq)}: obligation ${amt(t.amount, t.currency)} ≠ purchase-line transport ${f(lineT, 2)}`);
    if (!rate && t.currency === "CDF") psUnsupported.push(`${TR(t.seq)}: purchase has no saved exchange rate (Finance fallback needed for USD value)`);
  }
  const rawPurchaseSum = sum(purchaseSourced.map((t) => t.amount - sum(t.payments.filter((x) => transport.isApprovedTransportPayment(x)).map((x) => x.amount))));
  console.log(`\n  INDEPENDENT RECONCILIATION: Σ (amount − approved payments) over purchase-sourced obligations (raw tables) = ${f(rawPurchaseSum)} FC; Σ of the loader's per-row outstanding = ${f(psOutstanding)} FC; difference ${f(rawPurchaseSum - psOutstanding)}${Math.abs(rawPurchaseSum - psOutstanding) < 0.5 ? " ✔" : " ⚠"}`);
  const byCur = (xs: typeof nd) => ({ CDF: sum(xs.filter((t) => t.currency !== "USD").map((t) => rowById.get(t.id)!.outstanding)), USD: sum(xs.filter((t) => t.currency === "USD").map((t) => rowById.get(t.id)!.outstanding)) });
  const total = byCur(nd), ps = byCur(purchaseSourced), ul = byCur(nd.filter((t) => !t.purchaseId && !t.dispatchId));
  console.log(`  no-driver outstanding total ${f(total.CDF)} FC / $${f(total.USD, 2)} = purchase-sourced ${f(ps.CDF)} FC / $${f(ps.USD, 2)} + unlinked ${f(ul.CDF)} FC / $${f(ul.USD, 2)} + dispatch-sourced-no-driver ${f(byCur(dispatchNoDriver).CDF)} FC`);
  console.log(`  by supplier (outstanding): ${[...new Set(purchaseSourced.map((t) => t.purchase?.supplier.name ?? "—"))].map((s) => `${s} ${f(sum(purchaseSourced.filter((t) => (t.purchase?.supplier.name ?? "—") === s).map((t) => rowById.get(t.id)!.outstanding)))} FC`).join(" · ")}`);
  confirmed.push(`No-driver outstanding ${f(total.CDF)} FC / $${f(total.USD, 2)}: purchase-sourced ${f(ps.CDF)} FC (independent raw sum ${f(rawPurchaseSum)} FC) + unlinked ${f(ul.CDF)} FC.`);
  if (psUnsupported.length) { console.log("  records that CANNOT be fully supported by the available data:"); for (const u of psUnsupported) console.log(`    ⚑ ${u}`); possible.push(...psUnsupported.map((u) => `Purchase-sourced: ${u}`)); }
  else console.log("  every purchase-sourced obligation has its purchase, a saved rate and matching line transport (no unsupported record found)");

  // =====================================================================================================================================
  head("E. AUDIT EVIDENCE OVERVIEW AND LIMITATIONS");
  const tally = new Map<string, number>(); for (const a of AUDITS) tally.set(`${a.entity}/${a.action}`, (tally.get(`${a.entity}/${a.action}`) ?? 0) + 1);
  console.log(`  audit events by entity/action: ${[...tally.entries()].sort().map(([k, v]) => `${k} ${v}`).join(" · ")}`);
  console.log(`  oldest event in these entities: ${iso(AUDITS[0]?.createdAt)}`);
  console.log("  limitations: audit rows carry descriptive text (names, amounts, TR numbers for payments) but NO record id; a deleted record can be matched to audit text only by amount / name / date, which is an indicator, not proof. Hard-deleted rows (dispatches, their lines, deleted payments) are not recoverable from the tables.");

  head("F. UNRESOLVED QUESTIONS");
  for (const u of unresolved) console.log(`  ? ${u}`); if (!unresolved.length) console.log("  (none)");
  head("G. SUMMARY");
  console.log("  CONFIRMED (read directly from the data):"); for (const c of confirmed) console.log(`    ✔ ${c}`);
  console.log("  POSSIBLE EXPLANATIONS (indicators only — not decided):"); for (const p of possible) console.log(`    ~ ${p}`); if (!possible.length) console.log("    (none raised by the indicators)");
  console.log(`\n  blocked write attempts during the report (start-up probes are counted separately and excluded): ${installed.blocked.length} (expected 0). No accounting rule, calculation or record was changed; no decision on including or excluding the no-driver obligations is made here.`);
}
main().catch((e) => { console.error("RUNNER ERROR", (e as Error).message); process.exitCode = 2; }).finally(() => prisma.$disconnect());
