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

export function fmtDate(d: Date | string): string {
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

// Local calendar-date components, not UTC — a Date built as local midnight (as report dates
// are) would otherwise shift a day when the server's timezone isn't UTC (toISOString does).
export function fmtDateInput(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function fmtTime(d: Date | string): string {
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
}

// Derived, display-only report number — not stored, just a readable label built from the
// branch's initials (numeric suffixes like "Luilu 1"/"Luilu 2" survive as "L1"/"L2") + date.
export function reportNumber(branchName: string, date: Date): string {
  const code = branchName.trim().split(/\s+/).map((w) => w[0]).join("").toUpperCase() || "BR";
  const d = fmtDateInput(typeof date === "string" ? new Date(date) : date).replace(/-/g, "");
  return `RPT-${code}-${d}`;
}

// Human-facing supplier payment number ("Payment #1025") — built from the real, stable `seq`
// autoincrement column (see SupplierPayment.seq), offset by 1000 for a consistent 4+ digit look.
export function paymentNumber(seq: number): string {
  return `#${1000 + seq}`;
}

// Human-facing Product Distribution reference ("DIST-1004") — built from the real, stable
// `seq` autoincrement column (see Distribution.seq), same offset convention as paymentNumber.
export function distributionNumber(seq: number): string {
  return `DIST-${1000 + seq}`;
}

// Human-facing Expense Management reference ("EXP-1004") — same convention as
// distributionNumber/paymentNumber, built from CompanyExpense.seq.
export function companyExpenseNumber(seq: number): string {
  return `EXP-${1000 + seq}`;
}

// Human-facing Supplier Goods Settlement reference ("GS-1004") — same convention as
// distributionNumber/companyExpenseNumber, built from SupplierGoodsSettlement.seq.
export function goodsSettlementNumber(seq: number): string {
  return `GS-${1000 + seq}`;
}

// Human-facing Branch Goods Dispatch reference ("BD-1004") — same convention as
// distributionNumber/goodsSettlementNumber, built from BranchGoodsDispatch.seq.
export function branchDispatchNumber(seq: number): string {
  return `BD-${1000 + seq}`;
}

// Human-facing Branch Payment reference ("BP-1004") — same convention, built from
// BranchPayment.seq.
export function branchPaymentNumber(seq: number): string {
  return `BP-${1000 + seq}`;
}

// Human-facing Declaration Payment reference ("DECP-1004") — same convention, built from
// DeclarationPayment.seq. The Declaration itself uses its own user-typed declarationNumber
// (e.g. "DEC-2026-001") instead of this seq-based scheme — that field is a real business/customs
// reference, not an internal display number.
export function declarationPaymentNumber(seq: number): string {
  return `DECP-${1000 + seq}`;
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
