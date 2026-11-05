// READ-ONLY production trace of the Transport outstanding behind the Faraj General Report. Only SELECTs (through the app's own read functions) — nothing is written, no migration is run.
// Answers, from the live database: every driver's balance (as the Drivers List shows it), every approved obligation that carries a balance or has NO driver (paid / partly paid / unpaid), approved Other driver payments,
// the company Transport Opening Balance, per-driver opening balances — tied back to the General Report's Transport figure, which is the SUM OF THE DRIVERS' balances (getDriversOutstandingHistorical).
// Usage (Render Shell):  npx tsx scripts/traceTransportOutstanding.ts        exit 0 = the pieces add up to the General Report figure, 1 = they do not (General Report ≠ sum of drivers)
import { prisma } from "../lib/db";
import { fmtUsdCell } from "../lib/format";
import { getDrivers, getDriversOutstandingHistorical, generalReportTransportUsd } from "../lib/drivers";
import { getActiveFinanceRate } from "../lib/rateResolution";
import { getTransportPayableRows, getDriverOtherPayments, getTransportOpeningBalances, transportNumber, transportSourceRate } from "../lib/transport";

const f = (n: number, d = 0) => n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const cur = (n: number, c: string) => (c === "USD" ? `$${f(n, 2)}` : `${f(n)} FC`);

(async () => {
  const url = process.env.DATABASE_URL ?? ""; const m = /@([^/:]+)(?::\d+)?\/([^?]+)/.exec(url);
  console.log(`ENVIRONMENT: database "${m?.[2] ?? "?"}" on host "${m?.[1] ?? "?"}" ${/localhost|127\.0\.0\.1/.test(url) ? "(LOCAL)" : "(REMOTE — treat as production)"}   [credentials never printed]`);
  console.log(`Run at ${new Date().toISOString()}   deployed commit: ${process.env.RENDER_GIT_COMMIT ? process.env.RENDER_GIT_COMMIT.slice(0, 7) : "unknown (RENDER_GIT_COMMIT not set)"}\n`);

  const [drivers, rows, others, openings, hist, financeRate, driverOpenings] = await Promise.all([
    getDrivers({ withTransport: true }), getTransportPayableRows(), getDriverOtherPayments(), getTransportOpeningBalances(), getDriversOutstandingHistorical(), getActiveFinanceRate(),
    prisma.driverOpeningBalance.findMany({ include: { driver: { select: { name: true, driverNo: true } } } }),
  ]);

  // ---------- 1. ALL DRIVERS, as the Drivers List shows them (opening balance + costs − payments − Other)
  console.log(`=== 1. DRIVERS (${drivers.length}) — balance exactly as the Drivers List computes it (includes each driver's OWN opening balance)`);
  let listCdf = 0, listUsd = 0, nonZero = 0;
  for (const d of drivers) {
    const cdf = d.transport.find((t) => t.currency === "CDF")?.outstanding ?? 0, usd = d.transport.find((t) => t.currency === "USD")?.outstanding ?? 0;
    listCdf += cdf; listUsd += usd;
    if (cdf !== 0 || usd !== 0) { nonZero++; console.log(`  ${d.name} (${d.driverNo || "no no."})  CDF ${f(cdf)}  USD ${f(usd, 2)}`); }
  }
  console.log(`  drivers with a NON-ZERO balance: ${nonZero} of ${drivers.length}${nonZero === 0 ? "  (every driver is zero)" : ""}   |   sum of driver balances: CDF ${f(listCdf)} · USD ${f(listUsd, 2)}\n`);

  // ---------- 2. PER-DRIVER OPENING BALANCES (on the Drivers List; NOT in the Transport Report / General Report)
  console.log("=== 2. PER-DRIVER OPENING BALANCES (DriverOpeningBalance) — INCLUDED in each driver's balance and in the General Report");
  const drvOpenCdf = driverOpenings.reduce((a, o) => a + o.amountCdf, 0), drvOpenUsd = driverOpenings.reduce((a, o) => a + o.amountUsd, 0);
  for (const o of driverOpenings) if (o.amountCdf !== 0 || o.amountUsd !== 0) console.log(`  ${o.driver.name} (${o.driver.driverNo || "no no."})  CDF ${f(o.amountCdf)}  USD ${f(o.amountUsd, 2)}`);
  console.log(`  ${driverOpenings.filter((o) => o.amountCdf !== 0 || o.amountUsd !== 0).length} non-zero of ${driverOpenings.length} rows   |   total CDF ${f(drvOpenCdf)} · USD ${f(drvOpenUsd, 2)}\n`);

  // ---------- 3. EVERY APPROVED OBLIGATION that has a balance, or has NO driver
  const withDriver = rows.filter((r) => r.driverId), noDriver = rows.filter((r) => !r.driverId);
  const state = (r: (typeof rows)[number]) => (r.outstanding === 0 ? "FULLY PAID" : r.paid === 0 ? "UNPAID" : r.outstanding < 0 ? "OVERPAID" : "PARTLY PAID");
  const line = (r: (typeof rows)[number]) => {
    const rate = r.currency === "CDF" ? transportSourceRate(r, financeRate) : null;
    const usd = r.currency === "USD" ? r.outstanding : rate?.rate ? r.outstanding / rate.rate : null;
    return `  ${transportNumber(r.seq)}  ${r.date}  source: ${r.sourceType}${r.sourceLabel && r.sourceLabel !== "—" ? ` (${r.sourceLabel})` : ""}  driver: ${r.driverName ? `${r.driverName}` : "NONE"}  ${r.currency} amount ${cur(r.amount, r.currency)}  paid(approved) ${cur(r.paid, r.currency)}${r.pendingPaid ? ` pending ${cur(r.pendingPaid, r.currency)}` : ""}  OUTSTANDING ${cur(r.outstanding, r.currency)}  [${state(r)}]  rate ${rate ? (rate.rate ? `${f(rate.rate, 2)} (${rate.source})` : "NONE") : "n/a (USD)"}  USD-equiv ${usd === null ? "UNCONVERTED" : fmtUsdCell(usd)}  approval: ${r.dispatchStatus ? `source dispatch ${r.dispatchStatus}` : "no approval step on the source (purchase / unlinked) — counted as approved"}`;
  };
  console.log(`=== 3a. APPROVED OBLIGATIONS WITH NO DRIVER ASSIGNED (${noDriver.length}) — purchase-sourced, unlinked (source deleted), or a dispatch without a Managed Driver`);
  for (const r of noDriver) console.log(line(r));
  const sumBy = (rs: typeof rows, c: string, k: "outstanding" | "paid" | "amount") => rs.filter((r) => r.currency === c).reduce((a, r) => a + r[k], 0);
  console.log(`  no-driver totals: amount CDF ${f(sumBy(noDriver, "CDF", "amount"))} · USD ${f(sumBy(noDriver, "USD", "amount"), 2)}   paid CDF ${f(sumBy(noDriver, "CDF", "paid"))} · USD ${f(sumBy(noDriver, "USD", "paid"), 2)}   OUTSTANDING CDF ${f(sumBy(noDriver, "CDF", "outstanding"))} · USD ${f(sumBy(noDriver, "USD", "outstanding"), 2)}`);
  console.log(`  of which fully paid: ${noDriver.filter((r) => r.outstanding === 0).length}   partly paid: ${noDriver.filter((r) => r.paid > 0 && r.outstanding > 0).length}   unpaid: ${noDriver.filter((r) => r.paid === 0 && r.amount > 0).length}   overpaid: ${noDriver.filter((r) => r.outstanding < 0).length}\n`);
  const drvOpen = withDriver.filter((r) => r.outstanding !== 0);
  console.log(`=== 3b. APPROVED OBLIGATIONS WITH A DRIVER AND A NON-ZERO BALANCE (${drvOpen.length})`);
  for (const r of drvOpen) console.log(line(r));
  if (drvOpen.length === 0) console.log("  none");
  console.log(`  (${withDriver.length} approved driver obligations in total; ${withDriver.length - drvOpen.length} fully settled)\n`);

  // ---------- 4. OTHER DRIVER PAYMENTS, COMPANY OPENING, PENDING RECORDS
  const approvedOthers = others.filter((o) => o.status === "approved");
  console.log(`=== 4. APPROVED OTHER DRIVER PAYMENTS (${approvedOthers.length}; each is deducted IN FULL = applied + beyond-owed) and COMPANY TRANSPORT OPENING BALANCE`);
  for (const o of approvedOthers) console.log(`  DPY ${o.seq}  ${o.date}  ${o.driverName}  ${o.currency} ${cur(o.amount, o.currency)}  applied ${f(o.appliedToOutstanding, 2)} + beyond owed ${f(o.excessOwed, 2)}`);
  console.log(`  approved Transport payments on all approved obligations: CDF ${f(sumBy(rows, "CDF", "paid"))} · USD ${f(sumBy(rows, "USD", "paid"), 2)}   |   pending / unapproved Transport payments (excluded, shown per obligation above): CDF ${f(rows.filter((r) => r.currency === "CDF").reduce((a, r) => a + r.pendingPaid, 0))} · USD ${f(rows.filter((r) => r.currency === "USD").reduce((a, r) => a + r.pendingPaid, 0), 2)}`);
  console.log(`  not approved (excluded): ${others.length - approvedOthers.length} Other payment(s)   |   approved Other total: CDF ${f(approvedOthers.filter((o) => o.currency === "CDF").reduce((a, o) => a + o.appliedToOutstanding + o.excessOwed, 0))} · USD ${f(approvedOthers.filter((o) => o.currency === "USD").reduce((a, o) => a + o.appliedToOutstanding + o.excessOwed, 0), 2)}`);
  console.log(`  company Transport Opening Balance: ${openings.length ? openings.map((o) => `${o.currency} ${f(o.amount, o.currency === "USD" ? 2 : 0)} (effective ${o.effectiveDate}${o.notes ? `, note "${o.notes}"` : ""})`).join(" · ") : "none"}\n`);

  // ---------- 5. TIE-OUT: General Report Transport = the sum of the drivers' balances (owner rule 2026-11-05); no-driver obligations and the company opening are reported separately
  const oth = (c: string) => approvedOthers.filter((o) => o.currency === c).reduce((a, o) => a + o.appliedToOutstanding + o.excessOwed, 0);
  const drvOpen2 = (c: "CDF" | "USD") => (c === "CDF" ? drvOpenCdf : drvOpenUsd);
  const calc = (c: "CDF" | "USD") => sumBy(withDriver, c, "outstanding") + drvOpen2(c) - oth(c);
  const listSum = (c: "CDF" | "USD") => (c === "CDF" ? listCdf : listUsd);
  console.log("=== 5. TIE-OUT — General Report Transport = SUM OF ALL DRIVERS' FINAL BALANCES");
  for (const c of ["CDF", "USD"] as const) {
    const d = c === "USD" ? 2 : 0;
    console.log(`  ${c}: driver obligations ${f(sumBy(withDriver, c, "outstanding"), d)} + drivers' opening balances ${f(drvOpen2(c), d)} − approved Other ${f(oth(c), d)} = ${f(calc(c), d)}   |   Drivers List sum ${f(listSum(c), d)}   |   General Report basis ${f(hist.outstanding[c], d)}`);
  }
  console.log(`  Drivers' perspective USD equivalent (Drivers List sign: positive = Faraj owes the driver): ${fmtUsdCell(hist.usdEquivalent)}`);
  console.log(`  GENERAL REPORT Transport (company perspective = −(sum of the drivers' balances); a driver credit / overpaid is POSITIVE): ${fmtUsdCell(generalReportTransportUsd(hist))}   |   unconverted CDF: ${f(hist.unconvertedCdf)}   |   valued at the Finance FALLBACK: ${hist.fallback.length ? hist.fallback.map((x) => `${x.ref} ${f(x.cdf)} FC`).join("; ") : "none"}   |   no rate at all: ${hist.missing.length ? hist.missing.map((x) => `${x.ref} ${f(x.cdf)} FC`).join("; ") : "none"}`);
  console.log(`  REPORTED SEPARATELY (NOT in the General Report Transport): approved obligations with NO driver: CDF ${f(sumBy(noDriver, "CDF", "outstanding"))} · USD ${f(sumBy(noDriver, "USD", "outstanding"), 2)} (${noDriver.filter((r) => r.outstanding !== 0).length} with a balance)   |   company Transport Opening Balance: CDF ${f(openings.filter((o) => o.currency === "CDF").reduce((a, o) => a + o.amount, 0))} · USD ${f(openings.filter((o) => o.currency === "USD").reduce((a, o) => a + o.amount, 0), 2)}`);
  for (const c of ["CDF", "USD"] as const) console.log(`  independent reconciliation difference (${c}): rows-recomputed ${f(calc(c), c === "USD" ? 2 : 0)} − General Report basis ${f(hist.outstanding[c], c === "USD" ? 2 : 0)} = ${f(calc(c) - hist.outstanding[c], c === "USD" ? 2 : 0)}   |   Drivers List sum − General Report basis = ${f(listSum(c) - hist.outstanding[c], c === "USD" ? 2 : 0)}`);
  const ok = (["CDF", "USD"] as const).every((c) => Math.abs(calc(c) - hist.outstanding[c]) < 0.005 && Math.abs(listSum(c) - hist.outstanding[c]) < 0.005);
  console.log(ok ? "\n✔ The General Report Transport equals the sum of the drivers' balances (Drivers List), to the cent." : "\n✖ The General Report Transport does NOT equal the sum of the drivers' balances — see section 5; nothing was changed.");
  process.exit(ok ? 0 : 1);
})();
