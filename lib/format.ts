// Money & date formatting. CDF and USD are always kept separate.

// Placeholder shown instead of a real figure when the viewer lacks permission to see it (e.g.
// Dashboard cash/expense/revenue figures for a user without finance/expense-management/suppliers
// view access) — a fixed string rather than blanking the field, so it's visually obvious this is
// a masked value and not a genuine "0".
export const MASKED_AMOUNT = "•••";

export function fmt(n: number, digits = 0): string {
  return n.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function money(n: number, currency: "CDF" | "USD"): string {
  if (currency === "USD") return "$" + fmt(n, n % 1 === 0 ? 0 : 2);
  return fmt(Math.round(n)) + " FC";
}

// Same currency formatting as money(), but for a PER-UNIT rate rather than a monetary total —
// money()'s CDF branch always rounds to the nearest whole franc, which is right for a real amount
// (nothing in this app is ever paid/owed in fractional CDF) but silently misrepresents a per-unit
// cost/fee that genuinely carries CDF cents (e.g. a 1.50 CDF/unit declaration fee rounds to
// "2 CDF/unit" via money(), which then doesn't reconcile against its own correctly-computed total
// — see DeclarerStockRow.declarationFee/supplierPrice/landedCost, lib/declarers.ts). Use this
// wherever a figure is being shown "per unit"/"per item", never for a total.
export function unitMoney(n: number, currency: "CDF" | "USD"): string {
  return currency === "USD" ? "$" + fmt(n, n % 1 === 0 ? 0 : 2) : fmt(n, n % 1 === 0 ? 0 : 2) + " FC";
}

// THE one canonical safety-net formatter (2026-09-14 global number-formatting fix) for a raw
// JS number landing in a generic report cell whose currency isn't independently known at render
// time (lib/reports.ts's ReportTable.rows is `(string|number)[]` with only a numericCols index
// list — no per-column currency type). Reused identically by the on-screen report table
// (ReportPreview.tsx's DataTable), the PDF route, and the CSV route, so a raw number that slips
// through un-pre-formatted from ANY report builder still never reaches the user as unrounded
// floating-point noise (e.g. -103.4934497816594) in any of the three. Same "n % 1 === 0 ? 0 : 2"
// rule money()/unitMoney()/fmtQty() above already use for exactly this "don't know the real
// precision" case, PLUS accounting parentheses for negative — never a bare "-" — matching every
// other financial figure in this app's own established convention. Display-only: never touches
// the underlying stored/calculated value.
export function fmtReportCell(n: number): string {
  const digits = n % 1 === 0 ? 0 : 2;
  const v = fmt(Math.abs(n), digits);
  return n < 0 ? `(${v})` : v;
}

// USD-only accounting cell — always 2 decimals, "$" prefix inside the parentheses for a negative
// value, and "$0.00" for zero (never blank, never dropped to 0 decimals for a whole number). The
// Faraj General Report's "Value (USD)" column is the one place this app shows a report figure
// that's unconditionally USD (2026-09-14 "General Report USD-only" fix) — distinct from
// fmtReportCell (infers 0-vs-2 decimals from the number and carries no currency symbol, for
// reports whose column currency isn't independently known at render time) and from money()
// (drops decimals for a whole USD amount). Display-only: never touches the underlying value.
export function fmtUsdCell(n: number): string {
  const v = "$" + fmt(Math.abs(n), 2);
  return n < 0 ? `(${v})` : v;
}

// The CDF counterpart to fmtUsdCell — whole francs (this app's own established "CDF is never
// fractional" convention, same rounding money()'s CDF branch already uses), " FC" suffix,
// parentheses for a negative value. Used by the simplified entity/stock/expense summary tables
// (2026-09-14 "Name + Outstanding Balance only" cleanup) so their CDF column formats identically
// to fmtUsdCell's USD column instead of a bare "-" sign. Display-only: never touches the value.
export function fmtCdfCell(n: number): string {
  const v = fmt(Math.round(Math.abs(n))) + " FC";
  return n < 0 ? `(${v})` : v;
}

// Goods quantity — whole numbers show no decimals, fractional quantities (e.g. weights) show up
// to 2. Used by the Statement of Account's Qty column and Goods Summary (never a currency).
export function fmtQty(n: number): string {
  return fmt(n, n % 1 === 0 ? 0 : 2);
}

export function pct(n: number, digits = 1): string {
  return `${fmt(n, digits)}%`;
}

// short form: 1.24M, 3.5B, 940K
export function compact(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(1) + "B";
  if (a >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (a >= 1e3) return (n / 1e3).toFixed(0) + "K";
  return fmt(n);
}

const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// A business transaction date ("2026-09-07") is a calendar day with no time-of-day — it must
// render identically no matter which OS timezone the server happens to be running in or which
// timezone the viewer's browser is set to. Parses "YYYY-MM-DD" purely by string-splitting —
// NEVER via `new Date(str)` (a bare date-only string parses as UTC MIDNIGHT per the JS spec,
// and re-formatting that instant with any locale-aware method then resolves in whichever
// timezone happens to be running the code — the exact bug this guards against: a viewer whose
// browser is west of UTC sees the day shift back by one). Returns null for anything that isn't
// this exact shape (e.g. a full ISO datetime with a time/zone suffix), so callers can fall back.
function splitDateOnly(s: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
}

// THE one canonical way to turn a "YYYY-MM-DD" business-date string (an HTML `<input
// type="date">` value, a report filter bound, etc.) into a Prisma-storable Date (2026-09-16
// "Live Date/Time Verification And Fix" — see docs/DATE_TIME_ARCHITECTURE.md). Anchors the
// instant at UTC midnight via Date.UTC(), which is fully deterministic regardless of
// process.env.TZ or the server's ambient OS/container timezone — unlike the pattern this
// replaces everywhere (`new Date(str + "T00:00:00")`), which the ECMAScript spec parses as LOCAL
// time (no zone suffix = local, unlike a bare "YYYY-MM-DD" alone, which IS always UTC) — so the
// exact same string could silently resolve to a different stored instant depending on which
// timezone happened to be running the process at that moment. Throws on anything that isn't a
// real, well-formed calendar date (including "2026-02-30" — JS's own Date constructor would
// otherwise silently roll that into March, corrupting the intended date instead of rejecting it).
export function parseBusinessDate(s: string): Date {
  const parts = splitDateOnly(s);
  if (!parts) throw new Error(`parseBusinessDate: "${s}" is not a YYYY-MM-DD date string.`);
  const { y, m, d } = parts;
  const date = new Date(Date.UTC(y, m - 1, d));
  // Date.UTC silently normalizes an out-of-range day/month (e.g. Date.UTC(2026,1,30) becomes
  // March 2 instead of throwing) — reading the constructed date's own UTC components back out
  // and comparing catches that instead of storing a quietly-corrupted date.
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    throw new Error(`parseBusinessDate: "${s}" is not a real calendar date.`);
  }
  return date;
}

// The inclusive end-of-day counterpart to parseBusinessDate — for a `lte`/`<=` upper bound on a
// business-date range filter (e.g. a report's "to" date). Same UTC-anchored determinism; 23:59:59.999
// UTC on the given calendar day, never the server's ambient midnight-of-tomorrow.
export function endOfBusinessDate(s: string): Date {
  const d = parseBusinessDate(s);
  return new Date(d.getTime() + 24 * 60 * 60 * 1000 - 1);
}

export function fmtDate(d: Date | string): string {
  if (typeof d === "string") {
    const parts = splitDateOnly(d);
    // The common, correct case: `d` is already a "YYYY-MM-DD" business-date string (from
    // fmtDateInput, or a table row that was built as a string server-side) — format it with
    // zero Date construction, so this can never be timezone-shifted by anything downstream.
    if (parts) return `${String(parts.d).padStart(2, "0")} ${MONTH_ABBR[parts.m - 1]} ${parts.y}`;
  }
  // A real Date object (or an unusual non-date-only string, e.g. a full ISO datetime) — reduce
  // it to the same "YYYY-MM-DD" shape via fmtDateInput's own UTC-getter extraction (deterministic
  // regardless of which process/timezone happens to be running this code — see fmtDateInput's own
  // comment) and format via the identical string path above, so a Date and its equivalent string
  // can never render differently from each other.
  const date = typeof d === "string" ? new Date(d) : d;
  return fmtDate(fmtDateInput(date));
}

// UTC calendar-date components (2026-09-16 fix — was local/ambient getters). A business date is
// always stored anchored at UTC midnight now (see parseBusinessDate above), so extracting it via
// UTC getters is what makes the write->store->read round-trip deterministic in EVERY environment
// — local machine, Render, a redeploy, a different container base image, anything — none of
// which need to agree on an ambient timezone any more. (A Date built the old way, via `new
// Date(str + "T00:00:00")` under a non-UTC ambient timezone, would NOT be exactly UTC midnight —
// see docs/DATE_TIME_ARCHITECTURE.md's own note on auditing any such pre-existing records.)
export function fmtDateInput(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// @deprecated (2026-09-16 date/time consistency audit) — DO NOT USE for any real event
// timestamp (createdAt/approvedAt/generatedAt/etc). `toLocaleTimeString` with no `timeZone`
// resolves in whichever timezone the CURRENT PROCESS happens to run in — the server's own
// default (UTC on Render) when called server-side, or the viewer's own device clock when called
// client-side — never the app's configured business timezone (Africa/Lubumbashi by default).
// That silently showed every instant 2-3 hours off from the Audit Log's own correct time (and,
// near a day boundary, the wrong calendar date entirely) everywhere this used to be called; every
// real call site has been migrated to formatLocalTime (lib/timezone.ts) — the exact function the
// Audit Log itself already used, and now this app's one canonical way to display an instant.
// Kept only so a stray old reference fails loudly rather than silently — do not add new callers.
export function fmtTime(d: Date | string): string {
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
}

// Derived, display-only report number — not stored, just a readable label built from the
// branch's initials (numeric suffixes like "Luilu 1"/"Luilu 2" survive as "L1"/"L2") + date.
export function reportNumber(branchName: string, date: Date | string): string {
  const code = branchName.trim().split(/\s+/).map((w) => w[0]).join("").toUpperCase() || "BR";
  // String input: split it directly (no Date, no timezone — see fmtDate's own comment). Date
  // input: reduce via fmtDateInput's local getters (safe only server-side, same as fmtDate).
  const parts = typeof date === "string" ? splitDateOnly(date) : null;
  const d = parts ? `${parts.y}${String(parts.m).padStart(2, "0")}${String(parts.d).padStart(2, "0")}` : fmtDateInput(typeof date === "string" ? new Date(date) : date).replace(/-/g, "");
  return `RPT-${code}-${d}`;
}

// Human-facing supplier payment number ("Payment #1025") — built from the real, stable `seq`
// autoincrement column (see SupplierPayment.seq), offset by 1000 for a consistent 4+ digit look.
export function paymentNumber(seq: number): string {
  return `#${1000 + seq}`;
}

// Human-facing Expense Management reference ("EXP-1004") — same convention as
// paymentNumber, built from CompanyExpense.seq.
export function companyExpenseNumber(seq: number): string {
  return `EXP-${1000 + seq}`;
}

// Human-facing Supplier Goods Settlement reference ("GS-1004") — same convention as
// paymentNumber/companyExpenseNumber, built from SupplierGoodsSettlement.seq.
export function goodsSettlementNumber(seq: number): string {
  return `GS-${1000 + seq}`;
}

// Human-facing Branch Goods Dispatch reference ("BD-1004") — same convention as
// paymentNumber/goodsSettlementNumber, built from BranchGoodsDispatch.seq.
export function branchDispatchNumber(seq: number): string {
  return `BD-${1000 + seq}`;
}

// Human-facing Branch Payment reference ("BP-1004") — same convention, built from
// BranchPayment.seq.
export function branchPaymentNumber(seq: number): string {
  return `BP-${1000 + seq}`;
}

// Human-facing Branch Goods Settlement reference ("BGS-1004") — same convention as
// goodsSettlementNumber/branchDispatchNumber, built from BranchGoodsSettlement.seq. Deliberately a
// distinct prefix from Supplier Goods Settlement's own "GS-####" — never the same reference space,
// per the 2026-09-13 spec's own "do not reuse Supplier settlement references" requirement.
export function branchGoodsSettlementNumber(seq: number): string {
  return `BGS-${1000 + seq}`;
}

// Human-facing Declarer Dispatch reference ("DD-1004") — same convention, built from
// DeclarerDispatch.seq.
export function declarerDispatchNumber(seq: number): string {
  return `DD-${1000 + seq}`;
}

// A report's totals row label ("Total", "Total (approved)", ...) reads stronger in all-caps —
// applied at render time only, in every one of the 4 report surfaces (in-app preview, print,
// PDF, Excel) that draw a totals row, so they all agree; the underlying ReportTable.totals
// string itself is never modified. `ci === 0` is always the label column in every report
// builder's totals array (see lib/reports.ts).
export function uppercaseTotalsCell(val: string | number, ci: number): string | number {
  return ci === 0 && typeof val === "string" ? val.toUpperCase() : val;
}

// Sign-based text color for a single numeric figure — red for negative, undefined (inherit) for
// zero/positive, so a positive value keeps its surrounding element's normal color instead of
// forcing a "good" green everywhere. Never changes the number itself (never abs()/clamps).
export function negColor(n: number): string | undefined {
  return n < 0 ? "var(--crit)" : undefined;
}

// Accounting-style negative notation — "(500,000)" instead of "-500,000" — used ONLY by the
// Statement of Account documents (the app's actual "accounting reports"; see StatementDocument),
// never by the rest of the app, which keeps its existing, already-established minus-sign
// convention (negColor + fmt) unchanged everywhere else. Still never abs()'s/clamps the value —
// the parenthesis IS the negative sign, not a hidden one.
export function fmtAccounting(n: number, digits = 0): string {
  const abs = fmt(Math.abs(n), digits);
  return n < 0 ? `(${abs})` : abs;
}

// Splits a composite "CDF 150,000 · USD 200"-style totals label (see the `" · "`-joined
// totalsLabel strings built in lib/reports.ts's profitMonthlyTable/profitBranchTable/
// purchaseTable/companyExpenseTable, and the summaryPair() helpers in ReportDocument.tsx/the PDF
// and Excel report routes) into its independent per-currency parts, each flagged by its own
// sign — so CDF and USD are colored independently instead of one color (or none) for the whole
// string. Returns null when the string isn't actually composite, so callers fall back to normal
// single-value rendering.
export function splitCurrencyParts(raw: string): { text: string; negative: boolean }[] | null {
  if (!raw.includes(" · ")) return null;
  const parts = raw.split(" · ").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  return parts.map((text) => ({ text, negative: text.includes("-") }));
}

// CDF and USD as independently-signed parts (CDF always shown; USD only when non-zero) — for
// callers that need to draw/color each currency separately (jsPDF, ExcelJS rich text) rather
// than build one pre-joined display string. Mirrors the `${cur} ${amt}"` · "`-joined shape
// splitCurrencyParts parses back out of lib/reports.ts's totalsLabel strings, but built directly
// from the real numbers when they're already at hand.
export function dualAmountParts(cdf: number, usd: number): { text: string; negative: boolean }[] {
  const parts = [{ text: `${fmt(Math.round(cdf))} CDF`, negative: cdf < 0 }];
  if (usd !== 0) parts.push({ text: `$${fmt(usd, 2)} USD`, negative: usd < 0 });
  return parts;
}

export function timeAgo(d: Date | string): string {
  const date = typeof d === "string" ? new Date(d) : d;
  const s = Math.floor((Date.now() - date.getTime()) / 1000);
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} minute${m > 1 ? "s" : ""} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h > 1 ? "s" : ""} ago`;
  const days = Math.floor(h / 24);
  return `${days} day${days > 1 ? "s" : ""} ago`;
}
