// Money & date formatting. CDF and USD are always kept separate.
import { splitDateOnly, formatBusinessDate, formatBusinessDateInput } from "./businessDate";
export { parseBusinessDate, endOfBusinessDate } from "./businessDate";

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
// A USD amount to the cent, exactly as fmtUsdCell shows it — so a total of rounded rows equals the sum of what the page displays (never -0).
export function roundCents(n: number): number {
  return Math.round(n * 100) / 100 + 0;
}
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

// Business-date parsing/validation/comparison/formatting now lives in ONE canonical file,
// lib/businessDate.ts (2026-09-16 "Permanent Date/Time Architecture — Zero Recurrence") — see
// that file's own header for the full policy. fmtDate/fmtDateInput are kept here, as thin aliases
// of formatBusinessDate/formatBusinessDateInput, purely for backward compatibility: they're
// already used at 100+ call sites across this codebase under these exact names, and renaming
// every one would be pure churn with no behavior change. New code should prefer importing
// formatBusinessDate/formatBusinessDateInput (or parseBusinessDate/isValidBusinessDate/
// compareBusinessDates) directly from "@/lib/businessDate" — these re-exports exist so existing
// "@/lib/format" imports keep working unchanged, not as the preferred way to reach them.
export const fmtDate = formatBusinessDate;
export const fmtDateInput = formatBusinessDateInput;

// THE canonical way to compute "today, as a business-date string, in the company's configured
// timezone" — for a CLIENT component's own date-input default (2026-09-16 "Trace One Wrong Date
// Against Audit Log"). Takes `tz` as a plain string, already resolved server-side and passed down
// as a prop (the exact same pattern app/(app)/audit-log/page.tsx already uses for AuditLogTable's
// own `tz` prop) — never fetched here, since lib/timezone.ts's getConfiguredTimezone() transitively
// imports lib/settings.ts -> lib/db.ts (Prisma), which cannot be bundled into client code at all.
//
// Root cause this replaces: ~20 client "Create X" forms across the app each defined their own
// `const today = () => fmtDateInput(new Date())` — fmtDateInput/formatBusinessDateInput is UTC-
// getter-based, CORRECT for an already business-date-anchored Date, but WRONG for `new Date()` (the
// current real-world instant, not a business date) — it silently extracted the UTC calendar day of
// "right now" instead of the COMPANY TIMEZONE (Africa/Lubumbashi, UTC+2) calendar day. Confirmed
// live: between 00:00 and 01:59 CAT (a real, recurring ~2-hour window every single day — UTC has
// not yet rolled into the new day), every one of those forms defaulted its Date field to
// YESTERDAY. This function uses the same Intl.DateTimeFormat technique lib/timezone.ts's own
// civilDateInZone/formatLocalDateStamp already use server-side (never a second, diverging
// implementation of "what day is it in this timezone" — just the one that's safe to call from a
// browser once `tz` has already been resolved server-side).
export function todayInZone(tz: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

// Local-getter ISO date string ("YYYY-MM-DD") for a Date already anchored on a COMPANY calendar
// day (via todayInZone above), never fmtDateInput's UTC getters — deliberately paired with
// LOCAL-getter Date construction (`new Date(y, m, d)`) throughout the client components that use
// this, since mixing local construction with UTC-getter formatting was the exact previously-
// shipped bug this pattern replaces (see todayInZone's own "Trace One Wrong Date Against Audit
// Log" comment above). Client-safe — no server-only import.
export function localIso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// `n` days before todayInZone(tz) (0 = today itself), as a local ISO date string — shared by
// every client component that needs "N days ago" in company-calendar terms (Dashboard Cash Flow
// panel, Report Toolbar's own presetRange), rather than each reimplementing the same
// todayInZone-anchor + local-getter-arithmetic pattern independently.
export function localDateOffset(tz: string, days: number): string {
  const [y, m, d] = todayInZone(tz).split("-").map(Number);
  return localIso(new Date(y, m - 1, d - days));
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

// Branch Expense reference ("BE-0001") — a reporting-only record's display id, built from
// BranchExpense.seq; exists purely for traceability to/from its Daily Report.
export function branchExpenseNumber(seq: number): string {
  return `BE-${String(seq).padStart(4, "0")}`;
}

// "Give Cash" (BranchCashGiven) — its own series, so it can never be read as a Branch Payment.
export function branchCashGivenNumber(seq: number): string {
  return `GC-${1000 + seq}`;
}

// Declarer Stock Adjustment (2026-11-02) — its own series.
export function declarerStockAdjustmentNumber(seq: number): string {
  return `DSA-${1000 + seq}`;
}

// Branch-to-Branch Payment reference ("B2B-0001") — ONE transaction seen from both branches.
export function branchToBranchNumber(seq: number): string {
  return `B2B-${String(seq).padStart(4, "0")}`;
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
  return parts.map((text) => ({ text, negative: text.includes("-") || text.startsWith("(") })); // a report-cell negative is written in parentheses ("(1,000,000 FC)") — a credit reads red too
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

// ---- Warehouse display name (2026-09-20 "Standardize 'Head Office Warehouse' Display Name") ----
// The internal database name of Faraj OS's ONE central warehouse-type Branch — exactly what's
// seeded/stored (database/prisma/seed.ts) and NEVER renamed at the database level: real historical
// StockMovement.fromName/toName rows already have this exact string baked in as a snapshot. See
// database/prisma/seed.ts and branchDispatchStockMovementData/branchSettlementStockMovementData in
// app/actions.ts. "Central Stock" is the business-facing display name ONLY — the Branch row's own
// id/name/type are all untouched.
const INTERNAL_CENTRAL_WAREHOUSE_NAME = "Head Office Warehouse";
export const CENTRAL_STOCK_DISPLAY_NAME = "Central Stock";

// THE one centralized display-name transform for a warehouse-type location (2026-09-20) — every
// user-facing surface that renders a warehouse's name must go through this, never `warehouse.name`
// directly and never its own ad hoc `=== "Head Office Warehouse"` check (avoids scattering the
// same presentation rule across dozens of components).
//
// Two call shapes, in preference order:
//   1. Pass `type` when available — the STABLE identifier this codebase already uses everywhere
//      to mean "the one central warehouse" (see getCentralBranch in lib/distribution.ts:
//      `where: { type: "warehouse" }`). `type === "warehouse"` always displays as "Central Stock",
//      regardless of whatever its real stored `name` happens to be — never a string comparison.
//   2. Omit `type` only when no stable identifier survived to this call site — e.g. a
//      StockMovement.fromName/toName snapshot, which is free text captured at transaction time,
//      not a live relation. Falls back to matching the known internal literal name. This is the
//      ONE sanctioned exception to "no brittle string matching," used only where nothing better
//      is available.
export function warehouseDisplayName(name: string | null | undefined, type?: string): string {
  if (!name) return name ?? "";
  if (type !== undefined) return type === "warehouse" ? CENTRAL_STOCK_DISPLAY_NAME : name;
  return name === INTERNAL_CENTRAL_WAREHOUSE_NAME ? CENTRAL_STOCK_DISPLAY_NAME : name;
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
