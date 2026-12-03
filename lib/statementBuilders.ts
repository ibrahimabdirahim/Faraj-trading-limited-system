// Data layer for the two Statement of Account report types (Supplier Statement, Branch
// Statement) — see app/(app)/reports/page.tsx's StatementWorkspace.
//
// A statement is one chronological, running-balance ledger: opening balance (the entity's
// balance as of just before the selected period, via the SAME canonical fold functions every
// other Supplier/Branch Accounts screen uses) followed by every transaction dated inside the
// period, each applied to the running balance with the exact same sign the fold functions use
// internally, so the closing balance can never disagree with foldOpeningBalance/
// foldBranchGoodsBalance's own totals — this file only decomposes those formulas into per-row
// deltas for display, it never re-derives them.
//
// `debit`/`credit` are DISPLAY-ONLY (which column an amount appears in) and are deliberately
// decoupled from `delta` (the actual signed effect on the running balance) — for BOTH Supplier and
// Branch (2026-09-07: Supplier's own delta signs were fixed to match foldOpeningBalance's
// corrected convention, so the two entities now share the exact same shape). A purchase/dispatch
// is shown under "Debit" for readability (goods received/sent) but SUBTRACTS from the balance
// (deepens the debt — negative = owed), while a payment/settlement is shown under "Credit" but
// ADDS (it reduces what's owed, moving the balance toward/through zero regardless of its current
// sign) — this is foldOpeningBalance/foldBranchGoodsBalance's own confirmed convention
// ("opening − purchased/dispatched + paid/settled"; see each function's own comment), not a
// generic accounting debit/credit rule. Never invert this to match a generic "debit adds, credit
// subtracts" mental model — that was tried and corrected earlier in this codebase specifically
// because it gave the wrong sign for branch balances, and the identical mistake (payment
// subtracting instead of adding) was independently found and fixed on the Supplier side too.
//
// No `import "server-only"` HERE on purpose (2026-09-21): that marker is resolved only inside the
// Next.js bundler, so a plain Node process (scripts/reconcile-account-balances.ts, run in the
// production shell) cannot load a module carrying it. Nothing in this file needs the request
// context — it reads the database through lib/db and the canonical folds. The APP never imports
// this file directly: it imports lib/statementReport.ts, which carries the marker and re-exports
// everything below, so client-bundle protection is exactly what it was.
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { foldOpeningBalance, foldBranchGoodsBalance, branchAttributedRows, singleCurrencyAttributed, resolveDateRange, type DateRangePreset } from "./metrics";
import { foldDeclarerBalance, getDeclarerCharges, relevantCharges, type DeclarerCharge } from "./declarers";
import { foldCustomerBalance } from "./customers";
import { applyCurrencySettlementDirection, goodsSettlementNativeAmounts, type SettlementDirection } from "./currencySettlementMath";
import { isSupplierReceiveCash, supplierPaymentAccountSign, supplierPurchaseAccountSign, supplierGoodsSettlementAccountSign, branchPaymentAccountSign, branchGoodsDispatchAccountSign, branchGiveCashAccountSign, branchGoodsSettlementAccountSign, branchTransferOutAccountSign, branchTransferInAccountSign, branchExpenseAccountSign, customerSaleAccountSign, customerPaymentAccountSign } from "./accountSigns";
import { eligibleSinceOpening, openingAmountsAsOf, isOpeningEffectiveBy } from "./openingEligibility";
import { formatBusinessDate } from "./businessDate";
import { paymentNumber, goodsSettlementNumber, branchDispatchNumber, branchPaymentNumber, branchCashGivenNumber, branchToBranchNumber, branchGoodsSettlementNumber, declarerDispatchNumber, companyExpenseNumber, fmtQty, fmt, money } from "./format";

export { resolveDateRange, type DateRangePreset };

// "receipt" = Supplier Receive Cash: a debit-side movement that is neither goods nor a payment.
type Kind = "goods" | "payment" | "settlement" | "receipt";
type Entry = {
  date: Date; reference: string; description: string; debit: number; credit: number; delta: number; kind: Kind;
  productName?: string; quantity?: number; unitValue?: number;
  // Purely informational (2026-09-03) — the transaction's own snapshotted rate (Purchase/
  // Dispatch/Payment), never fed into delta/debit/credit above, which stay derived from the real
  // currency-separated amount exactly as before this field existed. Deliberately REQUIRED (not
  // `?:`), not just typed `| null` — a payment-entry construction once silently omitted this
  // field entirely (TypeScript let it slide because it was optional), which left a genuinely
  // cross-currency-settled payment's own stored rate invisible in its own statement row even
  // though the database had it (fixed 2026-09-06). Requiring it means any future entry-
  // construction call site that forgets this field fails to COMPILE instead of silently
  // dropping the rate — pass `exchangeRate: null` explicitly when a transaction type genuinely
  // has none (e.g. Goods Settlement, which has no exchangeRate column at all).
  exchangeRate: number | null;
  // True only for a row that is ONE HALF of a transaction that already has a real, independent
  // row in BOTH currencies' own entries array — currently: a "both"-direction Payment (see
  // buildBranchStatement/buildSupplierStatement's payment loops) and, since 2026-09-07, a Goods
  // Dispatch's native row AND its cross-currency equivalent row (see buildBranchStatement's
  // dispatch loop — every dispatch now reduces BOTH currencies, mirroring "both" payments).
  // Optional/falsy for everything else (Purchase, Goods Settlement, every other Payment shape) —
  // those only ever have a real row in ONE currency, so lib/statementExportRows.ts's combined
  // cross-currency ledger must still synthesize a "(converted)" reference row for them. Consumed
  // ONLY by that file's own duplicate-suppression logic (matched by `reference`, scoped to rows
  // flagged true here) — never affects delta/debit/credit/balance above.
  dualCurrency?: boolean;
  // Stable identity of the ORIGINAL transaction this row belongs to (e.g. "purchase:<id>"), stamped
  // by makeTxnStamper from the source record's own database id — never derived from a reference,
  // date or description. The Summary Statement view groups rows by it (lib/statementSummary.ts);
  // it never affects delta/debit/credit/balance.
  txn?: string;
  // DECLARER STATEMENT presentation only (2026-11-30) — never read by any total or balance.
  declarerRow?: boolean;
  purchaseCharge?: boolean; // a declaration charge created by a PURCHASE (2026-12-03): its unitValue is the saved Declarer Total
  shownGoods?: { quantity: number; unitValue: number; total?: boolean }; // see StatementRow.shownGoods
  // A dispatched quantity carrying NO declaration charge (2026-12-03): listed for completeness, never counted into the charged quantity of its transaction (lib/statementSummary.ts).
  unchargedGoods?: boolean;
  // A Goods Received information row (Declarer Statement): its quantity and Declaration Value are shown, nothing is owed yet.
  receivedGoods?: boolean;
};

export type StatementRow = {
  date: Date; reference: string; description: string;
  debit: number; credit: number; balance: number; kind: Kind;
  productName?: string; quantity?: number; unitValue?: number;
  // Required for the same reason as Entry.exchangeRate above — see that field's comment.
  exchangeRate: number | null;
  // See Entry.dualCurrency's own comment — carried through unchanged.
  dualCurrency?: boolean;
  // See Entry.txn — carried through unchanged.
  txn?: string;
  // See Entry.declarerRow — presentation only.
  declarerRow?: boolean;
  purchaseCharge?: boolean; // see Entry.purchaseCharge
  // The quantity and unit value (in the OTHER currency) behind an equivalent row: shown, never added to a total.
  shownGoods?: { quantity: number; unitValue: number; total?: boolean };
  // See Entry.unchargedGoods.
  unchargedGoods?: boolean;
  // See Entry.receivedGoods.
  receivedGoods?: boolean;
  // Declarer Summary rows only: the group's equivalent (lib/declarerEquivalent.ts); null = unknown. Absent on detailed rows.
  equivalentTotal?: number | null;
};

export type CurrencyStatement = {
  currency: "CDF" | "USD";
  openingBalance: number;
  rows: StatementRow[];
  totalGoods: number; totalPayments: number; totalSettlements: number; totalGoodsQuantity: number;
  // Cash received FROM a supplier (Receive Cash) — its own total so it is never counted as a
  // purchase or as a payment made. 0 on every statement that has none.
  totalCashReceived: number;
  closingBalance: number;
  // 2026-10-01 "General Report accounting accuracy" — set when the entity's opening balance is
  // not simply "before this statement": either it becomes effective INSIDE the period (it is
  // included in openingBalance above and the note says so) or only AFTER the period's end (it is
  // excluded — the account has no recorded balance yet — and the note says that instead).
  openingNote?: string;
};

// A purchase/settlement/dispatch header carries one authoritative total (what
// foldOpeningBalance/foldBranchGoodsBalance actually read) but may have 0..N product lines
// underneath it. When the lines' own lineTotal figures sum to exactly that header total (always
// true for settlements/dispatches, true for the overwhelming majority of purchases — see this
// file's header comment), split into one Entry per product line so the goods are genuinely
// visible in the ledger, letting the running balance step through per product exactly as the
// on-screen table shows it. The LAST line absorbs any sub-cent rounding remainder in its DELTA
// only (never in its displayed debit/credit, which always stays that line's own real lineTotal),
// so sum(delta) === deltaSign * parentTotal exactly, always — the split can never disagree with
// the header total by even a fraction of a cent. When lines don't exist or don't reconcile
// (only possible for a purchase whose totalAmount was manually edited after line entry), fall
// back to a single row exactly as before, with the goods list folded into the description text
// instead of invented per-product amounts.
// Tags every Entry pushed between two begin() calls with the id of the source transaction being
// processed, so rows of one transaction (every product line, both currencies' arrays, informational
// and real rows) share one stable `txn`. Call begin(id) at the top of each loop iteration and end()
// once before the builder returns. Purely a label — it never touches amounts or order.
function makeTxnStamper(...lists: Entry[][]) {
  let marks = lists.map((l) => l.length);
  let current: string | null = null;
  const flush = () => {
    if (current !== null) lists.forEach((l, i) => { for (let j = marks[i]; j < l.length; j++) if (l[j].txn === undefined) l[j].txn = current as string; });
    marks = lists.map((l) => l.length);
  };
  return { begin(id: string) { flush(); current = id; }, end() { flush(); current = null; } };
}

type LineLike = { productName: string; quantity: number | null; lineTotal: number; unitValue?: number };
function splitEntriesByLines(
  lines: LineLike[],
  parentTotal: number,
  base: { date: Date; reference: string; description: string; kind: Kind; column: "debit" | "credit"; deltaSign: 1 | -1; exchangeRate: number | null; dualCurrency?: boolean },
  tolerance = 0.01,
): Entry[] {
  // A per-product split row's description carries BOTH the transaction type and the product
  // ("Goods Settlement — Bunga"), same "Type — Goods" convention the no-lines-reconcile fallback
  // below already uses — so the transaction type is always visibly identifiable on its own,
  // never silently replaced by the bare product name.
  const mk = (amount: number, delta: number, extra?: { productName: string; quantity?: number; unitValue?: number }): Entry => ({
    date: base.date, reference: base.reference, kind: base.kind,
    description: extra ? `${base.description} — ${extra.productName}` : base.description,
    debit: base.column === "debit" ? amount : 0,
    credit: base.column === "credit" ? amount : 0,
    delta, productName: extra?.productName, quantity: extra?.quantity, unitValue: extra?.unitValue,
    exchangeRate: base.exchangeRate, dualCurrency: base.dualCurrency,
  });

  if (lines.length === 0) return [mk(parentTotal, base.deltaSign * parentTotal)];

  const sumLines = lines.reduce((a, l) => a + l.lineTotal, 0);
  if (Math.abs(sumLines - parentTotal) >= tolerance) {
    const goodsList = lines.map((l) => `${l.productName || "—"}${l.quantity != null ? ` (${fmtQty(l.quantity)})` : ""}`).join(", ");
    return [{ ...mk(parentTotal, base.deltaSign * parentTotal), description: `${base.description} — ${goodsList}` }];
  }

  let allocated = 0;
  return lines.map((l, i) => {
    const isLast = i === lines.length - 1;
    const lineDelta = isLast ? base.deltaSign * (parentTotal - allocated) : base.deltaSign * l.lineTotal;
    allocated += l.lineTotal;
    return mk(l.lineTotal, lineDelta, { productName: l.productName || "—", quantity: l.quantity ?? undefined, unitValue: l.unitValue });
  });
}

function buildCurrencyStatement(currency: "CDF" | "USD", openingBalance: number, entries: Entry[], openingNote?: string): CurrencyStatement {
  const sorted = [...entries].sort((a, b) => a.date.getTime() - b.date.getTime());
  let running = openingBalance;
  const rows: StatementRow[] = sorted.map((e) => {
    running = running + e.delta;
    return {
      date: e.date, reference: e.reference, description: e.description, debit: e.debit, credit: e.credit, balance: running, kind: e.kind,
      productName: e.productName, quantity: e.quantity, unitValue: e.unitValue, exchangeRate: e.exchangeRate, dualCurrency: e.dualCurrency, txn: e.txn, declarerRow: e.declarerRow, shownGoods: e.shownGoods, purchaseCharge: e.purchaseCharge, unchargedGoods: e.unchargedGoods, receivedGoods: e.receivedGoods,
    };
  });
  return {
    currency, openingBalance, rows,
    totalGoods: sorted.filter((e) => e.kind === "goods").reduce((a, e) => a + e.debit, 0),
    totalPayments: sorted.filter((e) => e.kind === "payment").reduce((a, e) => a + e.credit, 0),
    totalSettlements: sorted.filter((e) => e.kind === "settlement").reduce((a, e) => a + e.credit, 0),
    totalCashReceived: sorted.filter((e) => e.kind === "receipt").reduce((a, e) => a + e.debit, 0),
    totalGoodsQuantity: sorted.filter((e) => e.kind === "goods").reduce((a, e) => a + (e.quantity ?? 0), 0),
    closingBalance: running,
    ...(openingNote ? { openingNote } : {}),
  };
}

// Builds the CDF/USD statement list — a currency filter must only ever GUARANTEE that the
// specifically-requested currency appears (even with zero opening balance and no in-period
// activity, so the caller sees an explicit "nothing here" rather than silent omission); it must
// never SUPPRESS the other currency's real history. Fixed 2026-09-05: the filter previously
// excluded the non-selected currency's statement outright (`wantCdf`/`wantUsd`), which silently
// dropped a supplier/branch's entire CDF (or USD) transaction history — opening balance, every
// purchase/payment/settlement/dispatch row, closing balance — the moment the OTHER currency was
// selected, even though that history was real and relevant to the period. A currency with no
// opening balance and no in-period activity is still omitted (nothing to say about it, and never
// merged into the other) UNLESS it's the one the caller explicitly asked for.
function selectStatements(
  currencyFilter: "CDF" | "USD" | undefined,
  openingCdf: number, openingUsd: number, cdfEntries: Entry[], usdEntries: Entry[], openingNote?: string,
): CurrencyStatement[] {
  const out: CurrencyStatement[] = [];
  if (currencyFilter === "CDF" || openingCdf !== 0 || cdfEntries.length > 0) {
    out.push(buildCurrencyStatement("CDF", openingCdf, cdfEntries, openingNote));
  }
  if (currencyFilter === "USD" || openingUsd !== 0 || usdEntries.length > 0) {
    out.push(buildCurrencyStatement("USD", openingUsd, usdEntries, openingNote));
  }
  if (out.length === 0) out.push(buildCurrencyStatement("CDF", 0, [], openingNote));
  return out;
}

// THE opening-balance eligibility rule for a statement period [from, to) (2026-10-01 — the same
// openingAmountsAsOf every "as of" balance and the ranged branch balance use): the opening counts
// only once in force by the period's END. It stays the statement's opening figure even when its
// effective date falls inside the period (the closing still equals the canonical balance as at
// `to`); the note makes either situation explicit instead of leaving it implied.
function openingForStatement<T extends { effectiveDate: Date; amountCdf: number; amountUsd: number }>(opening: T | null | undefined, from: Date, to: Date): { opening: T | null; note?: string } {
  if (!opening) return { opening: null };
  if (!isOpeningEffectiveBy(opening, to)) return { opening: openingAmountsAsOf(opening, to), note: `opening balance effective ${formatBusinessDate(opening.effectiveDate)} is not yet in force in this period, so it is not included` };
  if (opening.effectiveDate >= from) return { opening, note: `includes the opening balance effective ${formatBusinessDate(opening.effectiveDate)}` };
  return { opening };
}

// Branch and Customer Statements show the CANONICAL signed balance directly (2026-09-21) — the
// same number foldBranchGoodsBalance / foldCustomerBalance produce for the account lists, detail
// pages and reports: POSITIVE = the branch/customer owes Faraj, goods/sales/cash given ADD,
// payments/settlements SUBTRACT (lib/accountSigns.ts). The 2026-09-18 display-only mirroring (every delta negated, so the
// statement closed at 2*opening - canonical) is removed; there is one accounting meaning for a
// signed balance system-wide, and no statement applies a display-specific sign transformation.

export type SupplierStatement = {
  supplier: { id: string; name: string; company: string; contactPerson: string; phone: string };
  from: Date; to: Date; generatedAt: Date;
  statements: CurrencyStatement[];
};

// Base fields common to every line-item table; each include below adds its OWN per-unit field
// name on top (unitCost/unitValue/unitPrice) — these differ per model, so a single shared
// `select` can't cover all three at once (Prisma rejects an unknown field per model).
const BASE_LINE_SELECT = { productName: true, quantity: true, lineTotal: true } as const;
const SUPPLIER_INCLUDE = {
  // A voided purchase (see voidSupplierPurchase) is excluded here — its financial effect is
  // reversed, so it never appears as a statement line nor contributes to opening/closing
  // balance; the underlying row and its void reason stay visible on the Supplier Detail page.
  purchases: { where: { voidedAt: null }, orderBy: { date: "asc" as const }, include: { lines: { select: { ...BASE_LINE_SELECT, unitCost: true } } } },
  payments: { where: { status: "approved" }, orderBy: { date: "asc" as const } },
  // `lines` (2026-09-09) — the goods a settlement covers, with their real Qty/Unit Value, must
  // still be VISIBLE on the statement (Description/Goods, Qty, Unit Value columns), even though
  // they never drive the balance-affecting amount anymore (that's always the real
  // amountCdf/amountUsd below, per the 2026-09-08 dual-currency redesign). See the settlement
  // loop below for how these are rendered without ever letting an unreconciled line total be
  // mistaken for the real payment.
  goodsSettlements: { where: { status: "approved" }, orderBy: { date: "asc" as const }, include: { lines: { select: { productName: true, quantity: true, unitValue: true } } } },
  openingBalance: true,
} as const;
type SupplierWithLedger = Prisma.SupplierGetPayload<{ include: typeof SUPPLIER_INCLUDE }>;

// Builds one supplier's statement from already-fetched relations — shared by getSupplierStatement
// (one supplier) and getAllSuppliersStatement (every supplier, one batched query) so the two
// paths can never compute a supplier's ledger differently from each other.
function buildSupplierStatement(supplierLedger: SupplierWithLedger, from: Date, to: Date, currency: "CDF" | "USD" | undefined, generatedAt: Date): SupplierStatement {
  // Same transaction eligibility as the canonical balance (see eligibleSinceOpening): a row dated
  // before the opening balance's effective date is already inside that opening figure, so it is
  // neither an opening component nor a statement row. Everything below reads these filtered lists.
  const supplier = {
    ...supplierLedger,
    purchases: eligibleSinceOpening(supplierLedger.purchases, supplierLedger.openingBalance),
    payments: eligibleSinceOpening(supplierLedger.payments, supplierLedger.openingBalance),
    goodsSettlements: eligibleSinceOpening(supplierLedger.goodsSettlements, supplierLedger.openingBalance),
  };
  // Supplier account signs (lib/accountSigns.ts): Purchase −, Payment +, Receive Cash −, Goods
  // Settlement + (negative = Faraj owes the supplier). Column placement is unchanged.
  const purchaseSign = supplierPurchaseAccountSign(), settlementSign = supplierGoodsSettlementAccountSign(), paymentSign = supplierPaymentAccountSign("payment");
  const openingRule = openingForStatement(supplier.openingBalance, from, to);
  const opening = foldOpeningBalance(
    supplier.purchases.filter((p) => p.date < from),
    supplier.payments.filter((p) => p.date < from),
    supplier.goodsSettlements.filter((s) => s.date < from),
    openingRule.opening,
  );

  const cdfEntries: Entry[] = [];
  const usdEntries: Entry[] = [];
  const stamp = makeTxnStamper(cdfEntries, usdEntries);

  for (const p of supplier.purchases) {
    stamp.begin(`purchase:${p.id}`);
    if (p.date < from || p.date >= to) continue;
    // 2026-09-09: a purchase now also reduces the OTHER currency via its own stored exchangeRate
    // (never today's rate) — mirrors the exact "both" treatment Branch Goods Dispatch already
    // gives its own single-currency totalValue (see buildBranchStatement's dispatch loop, same
    // shared applyCurrencySettlementDirection "both" formula, never a second one). A purchase
    // carries ONE real native amount (totalAmount/currency — SupplierPurchase has no separate
    // amountCdf/amountUsd fields), so it's passed through as amountCdf OR amountUsd (whichever
    // matches p.currency) with the other forced to 0. Degrades to the original
    // single-currency-only behavior whenever no rate is stored (every historical purchase
    // recorded with none, and any new one where none was entered) — never fabricates one.
    const applied = applyCurrencySettlementDirection(p.currency === "CDF" ? p.totalAmount : 0, p.currency === "USD" ? p.totalAmount : 0, "both", p.exchangeRate);
    const otherAmount = p.currency === "USD" ? applied.cdf : applied.usd;
    // dualCurrency flags BOTH this purchase's rows (native split lines below AND the equivalent
    // row, when one exists) so statementExportRows.ts's combined cross-currency ledger recognizes
    // it already has a real row in BOTH currencies and skips synthesizing a duplicate "(converted)"
    // reference row — see Entry.dualCurrency's own comment. False whenever there's no stored rate
    // (otherAmount === 0, no equivalent row pushed at all) — native rows then behave exactly as
    // before this change, single-currency only.
    const dualCurrency = otherAmount !== 0;
    // A purchase's own invoiceNumber is often blank ("—") and NOT guaranteed unique across
    // different purchases — falling back to a short, genuinely unique id-based tag (same
    // convention lib/reports.ts's Daily Report Supplier Section already uses via its own
    // shortRef("PR", p.id) for exactly this case) so dualCurrency's reference-based matching in
    // statementExportRows.ts can never accidentally pair two unrelated blank-invoice purchases.
    const ref = p.invoiceNumber || `PR-${p.id.slice(-8).toUpperCase()}`;
    // Shown under "Debit" (goods received) but SUBTRACTS from the balance — see
    // foldOpeningBalance (negative = we owe; a purchase deepens that debt), mirroring
    // foldBranchGoodsBalance's own dispatch-subtracts convention exactly. Native currency keeps
    // its full per-product split, unchanged.
    const entries = splitEntriesByLines(p.lines.map((l) => ({ ...l, unitValue: l.unitCost })), p.totalAmount, {
      date: p.date, reference: ref, description: "Goods Received", kind: "goods", column: "debit", deltaSign: purchaseSign,
      exchangeRate: p.exchangeRate, dualCurrency,
    });
    (p.currency === "USD" ? usdEntries : cdfEntries).push(...entries);
    // Cross-currency equivalent, pushed as REAL rows into the OTHER currency's own entries array so that
    // currency's running balance genuinely reflects this purchase too, exactly like a "both" payment's own
    // second real row. 2026-11-02 "Detailed statements — goods in different currencies": the equivalent is
    // split into the SAME per-product rows the native currency shows (product, quantity, converted unit
    // value), exactly as Branch Goods Dispatch already does, so a CDF statement and a USD statement list the
    // same goods for one purchase. Each line is converted at the purchase's OWN stored rate with the same
    // expression applyCurrencySettlementDirection uses (CDF→USD ÷ rate, USD→CDF × rate); the last row absorbs
    // any sub-cent remainder in its delta only, so the rows always sum to otherAmount and the balance cannot
    // move. Split only when the native lines genuinely reconcile to the header total (never invented):
    // otherwise it stays the single combined row it always was.
    if (otherAmount !== 0) {
      const rate = p.exchangeRate as number; // otherAmount !== 0 implies a usable stored rate
      const nativeIsUsd = p.currency === "USD";
      const convert = (v: number) => (nativeIsUsd ? v * rate : v / rate);
      const nativeReconciles = p.lines.length > 0 && Math.abs(p.lines.reduce((a, l) => a + l.lineTotal, 0) - p.totalAmount) < 0.01;
      const otherLines = nativeReconciles ? p.lines.map((l) => ({ productName: l.productName, quantity: l.quantity, lineTotal: convert(l.lineTotal), unitValue: convert(l.unitCost) })) : [];
      const otherEntries = splitEntriesByLines(otherLines, otherAmount, {
        date: p.date, reference: ref, description: `Goods Received (${nativeIsUsd ? "CDF" : "USD"} equivalent)`,
        kind: "goods", column: "debit", deltaSign: purchaseSign, exchangeRate: p.exchangeRate, dualCurrency,
      }, Math.max(0.01, 0.01 * (nativeIsUsd ? rate : 1)));
      (nativeIsUsd ? cdfEntries : usdEntries).push(...otherEntries);
    }
  }
  for (const pay of supplier.payments) {
    stamp.begin(`payment:${pay.id}`);
    if (pay.date < from || pay.date >= to) continue;
    const ref = pay.referenceNumber || paymentNumber(pay.seq);
    // Supplier account convention (see foldOpeningBalance): Purchases = −, Payment = +,
    // Receive Cash = −, Goods Settlement = +. A Receive Cash (the supplier handing cash TO Faraj)
    // therefore sits under Debit and SUBTRACTS, exactly like a purchase, through the same canonical
    // conversion a payment uses — and is never worded as a payment made.
    if (isSupplierReceiveCash(pay.kind)) {
      const sign = supplierPaymentAccountSign(pay.kind);
      const direction: SettlementDirection = pay.usdSettlesCdf && pay.cdfSettlesUsd ? "both" : pay.usdSettlesCdf ? "usd_to_cdf" : pay.cdfSettlesUsd ? "cdf_to_usd" : "none";
      const applied = applyCurrencySettlementDirection(pay.amountCdf, pay.amountUsd, direction, pay.exchangeRate);
      const dualCurrency = applied.cdf !== 0 && applied.usd !== 0;
      const label = (native: number, other: string) => (native > 0 ? `Receive Cash (${pay.method})` : `Receive Cash (${pay.method}, ${other} equivalent)`);
      if (applied.cdf !== 0) cdfEntries.push({ date: pay.date, reference: ref, description: label(pay.amountCdf, "CDF"), debit: applied.cdf, credit: 0, delta: sign * applied.cdf, kind: "receipt", exchangeRate: pay.exchangeRate, dualCurrency });
      if (applied.usd !== 0) usdEntries.push({ date: pay.date, reference: ref, description: label(pay.amountUsd, "USD"), debit: applied.usd, credit: 0, delta: sign * applied.usd, kind: "receipt", exchangeRate: pay.exchangeRate, dualCurrency });
      continue;
    }
    const verb = "Payment Made";
    if (pay.usdSettlesCdf && pay.cdfSettlesUsd) {
      // "Both" (2026-09-06) — the current, only-user-facing payment model: amountCdf and amountUsd
      // are both real portions of the SAME payment, each ALSO converting into the other currency,
      // so both balances move — see applyCurrencySettlementDirection's own "both" comment. This
      // reuses the two existing booleans (see settleSupplierPayments' matching comment) rather
      // than a competing formula — same shared function every other kind here already calls.
      const applied = applyCurrencySettlementDirection(pay.amountCdf, pay.amountUsd, "both", pay.exchangeRate);
      // Rate is never repeated in the description text — the ledger's own dedicated Rate column
      // (fed by the exchangeRate carried on each entry below) is the ONE authoritative place it's
      // shown; the description only names the currency/amount that got converted.
      const cdfDesc = pay.amountUsd > 0 ? `${verb} (${pay.method}, incl. $${pay.amountUsd})` : `${verb} (${pay.method})`;
      const usdDesc = pay.amountCdf > 0 ? `${verb} (${pay.method}, incl. ${pay.amountCdf} CDF)` : `${verb} (${pay.method})`;
      // Shown under "Credit" and ADDS to the balance — see foldOpeningBalance (a payment reduces
      // the debt, moving the balance toward/through zero regardless of its current sign).
      if (applied.cdf !== 0) cdfEntries.push({ date: pay.date, reference: ref, description: cdfDesc, debit: 0, credit: applied.cdf, delta: paymentSign * applied.cdf, kind: "payment", exchangeRate: pay.exchangeRate });
      if (applied.usd !== 0) usdEntries.push({ date: pay.date, reference: ref, description: usdDesc, debit: 0, credit: applied.usd, delta: paymentSign * applied.usd, kind: "payment", exchangeRate: pay.exchangeRate });
    } else if (pay.usdSettlesCdf) {
      // Mirrors settleSupplierPayments: the whole payment (CDF portion + USD portion converted
      // via its own stored exchangeRate) reduces Balance CDF only — Balance USD is untouched.
      const converted = applyCurrencySettlementDirection(pay.amountCdf, pay.amountUsd, "usd_to_cdf", pay.exchangeRate).cdf;
      if (converted !== 0) {
        // Rate shown only via the dedicated Rate column (exchangeRate below) — never repeated in
        // the description text.
        const desc = pay.amountUsd > 0 ? `${verb} (${pay.method}, incl. $${pay.amountUsd})` : `${verb} (${pay.method})`;
        // exchangeRate carried through so the Rate/Equivalent ledger columns can show the rate
        // this payment actually converted at — same "purely informational, never fed into
        // delta/debit/credit" rule this file's header comment already establishes for Goods
        // Dispatched/Purchase; this was previously dropped here, leaving a genuinely-settled
        // cross-currency payment's own stored rate invisible in its own statement row.
        cdfEntries.push({ date: pay.date, reference: ref, description: desc, debit: 0, credit: converted, delta: paymentSign * converted, kind: "payment", exchangeRate: pay.exchangeRate });
      }
    } else if (pay.cdfSettlesUsd) {
      // Reverse direction: the whole payment (USD portion + CDF portion converted via exchangeRate)
      // reduces Balance USD only — Balance CDF is untouched.
      const converted = applyCurrencySettlementDirection(pay.amountCdf, pay.amountUsd, "cdf_to_usd", pay.exchangeRate).usd;
      if (converted !== 0) {
        // Rate shown only via the dedicated Rate column (exchangeRate below) — never repeated in
        // the description text.
        const desc = pay.amountCdf > 0 ? `${verb} (${pay.method}, incl. ${pay.amountCdf} CDF)` : `${verb} (${pay.method})`;
        usdEntries.push({ date: pay.date, reference: ref, description: desc, debit: 0, credit: converted, delta: paymentSign * converted, kind: "payment", exchangeRate: pay.exchangeRate });
      }
    } else {
      // A plain (non-settling) payment never has a stored rate — see createSupplierPayment,
      // which only ever populates exchangeRate for the usdSettlesCdf/cdfSettlesUsd branches above.
      if (pay.amountCdf !== 0) cdfEntries.push({ date: pay.date, reference: ref, description: `${verb} (${pay.method})`, debit: 0, credit: pay.amountCdf, delta: paymentSign * pay.amountCdf, kind: "payment", exchangeRate: null });
      if (pay.amountUsd !== 0) usdEntries.push({ date: pay.date, reference: ref, description: `${verb} (${pay.method})`, debit: 0, credit: pay.amountUsd, delta: paymentSign * pay.amountUsd, kind: "payment", exchangeRate: null });
    }
  }
  for (const s of supplier.goodsSettlements) {
    stamp.begin(`goodsSettlement:${s.id}`);
    if (s.date < from || s.date >= to) continue;
    // Shown under "Credit" and ADDS to the balance, exactly like a cash payment — see
    // foldOpeningBalance (a goods settlement also reduces what we owe).
    //
    // 2026-09-08 dual-currency redesign: mirrors the Payment "both" loop above exactly (never a
    // second formula) — amountCdf/amountUsd are the settlement's REAL, independently-entered
    // amounts (never one converted into the other), each folded via applyCurrencySettlementDirection's
    // "both" formula so it also cross-converts into the other currency through the shared rate.
    // Both rows below reference the SAME goodsSettlementNumber — no double counting, and the two
    // currencies' entries stay linked to one settlement, exactly like a "both" payment's own
    // cdfEntries/usdEntries pair. Legacy rows (created before this redesign) carry
    // amountCdf===amountUsd===0 (the column default) and fall back to the original single-
    // currency totalValue/currency reading — same fallback settleGoodsSettlements (lib/metrics.ts)
    // uses for the balance math, so this can never disagree with it.
    const ref = goodsSettlementNumber(s.seq);
    const isLegacyRow = s.amountCdf === 0 && s.amountUsd === 0;
    const amountCdf = isLegacyRow ? (s.currency === "CDF" ? s.totalValue : 0) : s.amountCdf;
    const amountUsd = isLegacyRow ? (s.currency === "USD" ? s.totalValue : 0) : s.amountUsd;
    const applied = applyCurrencySettlementDirection(amountCdf, amountUsd, "both", s.exchangeRate);
    const dualCurrency = applied.cdf !== 0 && applied.usd !== 0;
    const paymentDesc = "Goods Settlement";
    const pushPaymentRows = (desc: string) => {
      if (applied.cdf !== 0) cdfEntries.push({ date: s.date, reference: ref, description: desc, debit: 0, credit: applied.cdf, delta: settlementSign * applied.cdf, kind: "settlement", exchangeRate: s.exchangeRate, dualCurrency });
      if (applied.usd !== 0) usdEntries.push({ date: s.date, reference: ref, description: desc, debit: 0, credit: applied.usd, delta: settlementSign * applied.usd, kind: "settlement", exchangeRate: s.exchangeRate, dualCurrency });
    };
    if (s.lines.length === 0) {
      pushPaymentRows(paymentDesc);
    } else if (s.lines.length === 1) {
      // One product: real Qty/Unit Value stay on the SAME row as the real credit — there's no
      // allocation ambiguity when there's only one line, unlike the multi-product case below.
      // Unit Value is only ever shown in the goods' OWN pricing currency (s.currency, never the
      // other side's array) — buildDataRow renders unitValue using the STATEMENT's currency, so
      // putting a USD-priced unitValue into a CDF row would silently mislabel it as CDF.
      const l = s.lines[0];
      const desc = `${paymentDesc} — ${l.productName || "—"}`;
      if (applied.cdf !== 0) cdfEntries.push({
        date: s.date, reference: ref, description: desc, debit: 0, credit: applied.cdf, delta: settlementSign * applied.cdf, kind: "settlement", exchangeRate: s.exchangeRate, dualCurrency,
        ...(s.currency === "CDF" ? { productName: l.productName, quantity: l.quantity, unitValue: l.unitValue } : {}),
      });
      if (applied.usd !== 0) usdEntries.push({
        date: s.date, reference: ref, description: desc, debit: 0, credit: applied.usd, delta: settlementSign * applied.usd, kind: "settlement", exchangeRate: s.exchangeRate, dualCurrency,
        ...(s.currency === "USD" ? { productName: l.productName, quantity: l.quantity, unitValue: l.unitValue } : {}),
      });
    } else {
      // Multiple products (2026-09-09): a settlement's real amountCdf/amountUsd doesn't
      // necessarily reconcile with any per-line split (lines are optional/informational since
      // the 2026-09-08 redesign, never the source of the real payment) — so the real credit can
      // never be divided across product rows the way splitEntriesByLines does for Purchase. Each
      // product instead gets its own zero-delta, zero-credit informational row (real Qty/Unit
      // Value, no balance impact) pushed ONLY into the goods' own pricing currency's array
      // (s.currency — never mislabeled into the other currency, same rule as the single-product
      // case above), followed by ONE separate row per affected currency carrying the real
      // credit — so the running balance only ever moves by the real payment, never by a
      // fabricated per-product allocation of it.
      const goodsEntries = s.currency === "USD" ? usdEntries : cdfEntries;
      for (const l of s.lines) {
        goodsEntries.push({
          date: s.date, reference: ref, description: `${paymentDesc} — ${l.productName || "—"}`, debit: 0, credit: 0, delta: 0, kind: "settlement",
          exchangeRate: s.exchangeRate, dualCurrency, productName: l.productName, quantity: l.quantity, unitValue: l.unitValue,
        });
      }
      pushPaymentRows(paymentDesc);
    }
  }

  stamp.end();
  return {
    supplier: { id: supplier.id, name: supplier.name, company: supplier.company, contactPerson: supplier.contactPerson, phone: supplier.phone },
    from, to, generatedAt,
    statements: selectStatements(currency, opening.balanceCdf, opening.balanceUsd, cdfEntries, usdEntries, openingRule.note),
  };
}

export async function getSupplierStatement(input: { supplierId: string; from: Date; to: Date; currency?: "CDF" | "USD" }): Promise<SupplierStatement | null> {
  const supplier = await prisma.supplier.findUnique({ where: { id: input.supplierId }, include: SUPPLIER_INCLUDE });
  if (!supplier) return null;
  return buildSupplierStatement(supplier, input.from, input.to, input.currency, new Date());
}

export type AllSuppliersStatement = { from: Date; to: Date; generatedAt: Date; suppliers: SupplierStatement[] };

// No supplier selected = a complete statement for every supplier, each its own clearly separated
// section — same buildSupplierStatement as the single-supplier path, one batched query instead
// of N round trips.
export async function getAllSuppliersStatement(input: { from: Date; to: Date; currency?: "CDF" | "USD" }): Promise<AllSuppliersStatement> {
  const suppliers = await prisma.supplier.findMany({ orderBy: { name: "asc" }, include: SUPPLIER_INCLUDE });
  const generatedAt = new Date();
  return { from: input.from, to: input.to, generatedAt, suppliers: suppliers.map((s) => buildSupplierStatement(s, input.from, input.to, input.currency, generatedAt)) };
}

// ---- Declarer Statement (2026-09-12, §16-19) — same architecture as Supplier's own statement above, never a second one: opening balance (DeclarerOpeningBalance,
// folded via the SAME foldDeclarerBalance every other Declarer balance surface uses), declaration charges, and approved Declarer Payments.
// CHARGE ON DISPATCH (2026-11-28): the money rows are the declaration value of DISPATCHED goods (lib/declarers.ts getDeclarerCharges — never re-derived here).
// Goods received through a declarer are listed with their declaration value as information only (no debit, no balance effect); a dispatched quantity with no
// declaration value (opening goods, adjusted stock, goods already covered by the opening balance) is listed without a charge. The ordinary purchase cost is never shown.
const DECLARER_INCLUDE = {
  purchases: { where: { voidedAt: null }, orderBy: { date: "asc" as const }, include: { supplier: { select: { name: true } }, lines: true } },
  payments: { where: { status: "approved" }, orderBy: { date: "asc" as const } },
  dispatches: { where: { status: "approved" }, orderBy: { date: "asc" as const }, include: { lines: { include: { product: { select: { name: true } } } } } },
  openingBalance: true,
} as const;
type DeclarerWithLedger = Prisma.DeclarerGetPayload<{ include: typeof DECLARER_INCLUDE }>;

export type DeclarerStatement = {
  declarer: { id: string; name: string; company: string; contactPerson: string; phone: string };
  from: Date; to: Date; generatedAt: Date;
  statements: CurrencyStatement[];
};

// "Payment Made (Cash)" when only this statement's currency changed hands; otherwise the amounts as handed over.
function declarerPaymentText(method: string, amountCdf: number, amountUsd: number, ledger: "CDF" | "USD"): string {
  const handed = ([["CDF", amountCdf], ["USD", amountUsd]] as const).filter(([, v]) => v !== 0);
  if (handed.length === 2) return `Payment Made (${method}, ${money(amountCdf, "CDF")} + ${money(amountUsd, "USD")})`;
  return handed.length === 1 && handed[0][0] !== ledger ? `Payment Made (${method}, paid ${money(handed[0][1], handed[0][0])})` : `Payment Made (${method})`;
}

function buildDeclarerStatement(declarerLedger: DeclarerWithLedger, charges: DeclarerCharge[], from: Date, to: Date, currency: "CDF" | "USD" | undefined, generatedAt: Date): DeclarerStatement {
  // Same eligibility as the canonical Declarer balance (lib/declarers.ts's relevantSince / relevantCharges).
  const declarer = {
    ...declarerLedger,
    payments: eligibleSinceOpening(declarerLedger.payments, declarerLedger.openingBalance),
  };
  const counted = relevantCharges(charges, declarerLedger.openingBalance);
  const openingFees = counted.filter((c) => c.date < from);
  const openingPayments = declarer.payments.filter((p) => p.date < from);
  const openingRule = openingForStatement(declarer.openingBalance, from, to);
  const opening = foldDeclarerBalance(openingFees, openingPayments, openingRule.opening);

  const cdfEntries: Entry[] = [];
  const usdEntries: Entry[] = [];
  const stamp = makeTxnStamper(cdfEntries, usdEntries);

  // Goods received through this declarer — INFORMATION ONLY (no debit, credit or balance effect): the declaration charge falls on dispatch (lib/declarers.ts getDeclarerCharges). The row shows the
  // purchase line's saved Declarer Total (quantity × declaration value, in the purchase's currency, at its own saved rate) — never re-priced and never multiplied again.
  for (const p of declarerLedger.purchases) {
    stamp.begin(`received:${p.id}`);
    if (p.date < from || p.date >= to) continue;
    const ref = p.invoiceNumber || `PR-${p.id.slice(-8).toUpperCase()}`;
    if (p.declarationOnPurchase) {
      // THE PURCHASE IS THE DECLARATION CHARGE (definitive workflow, 2026-12-03): one debit row per product line = its saved Declarer Total in the purchase's currency, with its equivalent in
      // the other currency at the PURCHASE's own saved rate — never a separate Goods Received row. Read from getDeclarerCharges (relevantCharges' opening-balance eligibility), never re-derived.
      for (const l of p.lines) {
        for (const c of counted) {
          if (c.purchaseId !== p.id || c.lineId !== l.id) continue;
          const usd = c.currency === "USD";
          const applied = applyCurrencySettlementDirection(usd ? 0 : c.amount, usd ? c.amount : 0, "both", c.exchangeRate);
          const otherAmount = usd ? applied.cdf : applied.usd;
          const dualCurrency = otherAmount !== 0;
          (usd ? usdEntries : cdfEntries).push({
            date: p.date, reference: ref, description: `Purchase — ${l.productName}`, debit: c.amount, credit: 0, delta: -c.amount, kind: "goods",
            exchangeRate: c.exchangeRate, dualCurrency, productName: l.productName, quantity: c.quantity, unitValue: c.amount /* the saved Declarer Total */, declarerRow: true, purchaseCharge: true,
          });
          if (dualCurrency) (usd ? cdfEntries : usdEntries).push({
            date: p.date, reference: ref, description: `Purchase (${usd ? "CDF" : "USD"} equivalent) — ${l.productName}`,
            debit: otherAmount, credit: 0, delta: -otherAmount, kind: "goods", exchangeRate: c.exchangeRate, dualCurrency, declarerRow: true, purchaseCharge: true, shownGoods: { quantity: c.quantity, unitValue: c.amount, total: true },
          });
        }
      }
      continue;
    }
    for (const l of p.lines) {
      if (!l.productId) continue;
      (p.currency === "USD" ? usdEntries : cdfEntries).push({
        date: p.date, reference: ref, description: `Goods Received — ${l.productName}`,
        debit: 0, credit: 0, delta: 0, kind: "settlement", exchangeRate: p.exchangeRate, declarerRow: true, // the purchase's own saved rate, so the declaration value can be read in both currencies
        productName: l.productName, quantity: l.quantity, unitValue: l.quantity * l.declarationFee, receivedGoods: true,
      });
    }
  }

  for (const pay of declarer.payments) {
    stamp.begin(`payment:${pay.id}`);
    if (pay.date < from || pay.date >= to) continue;
    const ref = pay.referenceNumber || paymentNumber(pay.seq);
    // The statement has no Original Amount column, so the description says what was handed over whenever it is not simply this statement's own currency.
    const text = (ledger: "CDF" | "USD") => declarerPaymentText(pay.method, pay.amountCdf, pay.amountUsd, ledger);
    const shown = { declarerRow: true };
    // delta is POSITIVE here (payments ADD — see the purchase loop's comment above for the full
    // foldDeclarerBalance sign reasoning, 2026-09-14 accounting fix) — shown under the "Credit"
    // column for the same display-only reason.
    if (pay.usdSettlesCdf && pay.cdfSettlesUsd) {
      const applied = applyCurrencySettlementDirection(pay.amountCdf, pay.amountUsd, "both", pay.exchangeRate);
      if (applied.cdf !== 0) cdfEntries.push({ date: pay.date, reference: ref, description: text("CDF"), debit: 0, credit: applied.cdf, delta: applied.cdf, kind: "payment", exchangeRate: pay.exchangeRate, ...shown });
      if (applied.usd !== 0) usdEntries.push({ date: pay.date, reference: ref, description: text("USD"), debit: 0, credit: applied.usd, delta: applied.usd, kind: "payment", exchangeRate: pay.exchangeRate, ...shown });
    } else if (pay.usdSettlesCdf) {
      const converted = applyCurrencySettlementDirection(pay.amountCdf, pay.amountUsd, "usd_to_cdf", pay.exchangeRate).cdf;
      if (converted !== 0) cdfEntries.push({ date: pay.date, reference: ref, description: text("CDF"), debit: 0, credit: converted, delta: converted, kind: "payment", exchangeRate: pay.exchangeRate, ...shown });
    } else if (pay.cdfSettlesUsd) {
      const converted = applyCurrencySettlementDirection(pay.amountCdf, pay.amountUsd, "cdf_to_usd", pay.exchangeRate).usd;
      if (converted !== 0) usdEntries.push({ date: pay.date, reference: ref, description: text("USD"), debit: 0, credit: converted, delta: converted, kind: "payment", exchangeRate: pay.exchangeRate, ...shown });
    } else {
      if (pay.amountCdf !== 0) cdfEntries.push({ date: pay.date, reference: ref, description: text("CDF"), debit: 0, credit: pay.amountCdf, delta: pay.amountCdf, kind: "payment", exchangeRate: null, declarerRow: true });
      if (pay.amountUsd !== 0) usdEntries.push({ date: pay.date, reference: ref, description: text("USD"), debit: 0, credit: pay.amountUsd, delta: pay.amountUsd, kind: "payment", exchangeRate: null, declarerRow: true });
    }
  }

  // Approved Dispatches — each dispatched quantity at its declaration value: the charge (Debit) that reduces the balance, plus its equivalent in the other
  // currency at the PURCHASE's own stored rate (never today's). Charges of one line with the same value / currency / rate are shown as one row.
  for (const d of declarer.dispatches) {
    stamp.begin(`dispatch:${d.id}`);
    if (d.date < from || d.date >= to) continue;
    // A dispatch is an inventory movement, never a Declarer transaction (2026-12-03): only a dispatch that ESTABLISHED a charge before that rule appears — as that historical charge — and nothing else does.
    if (!counted.some((c) => c.dispatchId === d.id)) continue;
    const ref = declarerDispatchNumber(d.seq);
    const unchargedRows: { currency: string; entry: Entry }[] = []; // pushed after every charged row, so a Summary row is led by the charge
    for (const l of d.lines) {
      const groups = new Map<string, DeclarerCharge>();
      for (const c of counted) {
        if (c.lineId !== l.id) continue;
        const k = `${c.currency}|${c.declarationFee}|${c.exchangeRate ?? ""}`;
        const g = groups.get(k);
        if (g) { g.quantity += c.quantity; g.amount += c.amount; } else groups.set(k, { ...c });
      }
      let charged = 0;
      for (const c of groups.values()) {
        charged += c.quantity;
        const usd = c.currency === "USD";
        const applied = applyCurrencySettlementDirection(usd ? 0 : c.amount, usd ? c.amount : 0, "both", c.exchangeRate);
        const otherAmount = usd ? applied.cdf : applied.usd;
        const dualCurrency = otherAmount !== 0;
        (usd ? usdEntries : cdfEntries).push({
          date: d.date, reference: ref, description: `Goods Dispatched — ${l.product.name}`, debit: c.amount, credit: 0, delta: -c.amount, kind: "goods",
          exchangeRate: c.exchangeRate, dualCurrency, productName: l.product.name, quantity: c.quantity, unitValue: c.declarationFee, declarerRow: true,
        });
        if (dualCurrency) (usd ? cdfEntries : usdEntries).push({
          date: d.date, reference: ref, description: `Goods Dispatched (${usd ? "CDF" : "USD"} equivalent) — ${l.product.name}`,
          debit: otherAmount, credit: 0, delta: -otherAmount, kind: "goods", exchangeRate: c.exchangeRate, dualCurrency, declarerRow: true, shownGoods: { quantity: c.quantity, unitValue: c.declarationFee },
        });
      }
      const uncharged = l.quantity - charged;
      if (uncharged > 1e-9) unchargedRows.push({ currency: l.currency, entry: {
        date: d.date, reference: ref, description: `Goods Dispatched (no declaration charge) — ${l.product.name}`,
        debit: 0, credit: 0, delta: 0, kind: "settlement", exchangeRate: null, productName: l.product.name, quantity: uncharged, declarerRow: true, unchargedGoods: true,
      } });
    }
    for (const u of unchargedRows) (u.currency === "USD" ? usdEntries : cdfEntries).push(u.entry);
  }

  stamp.end();
  return {
    declarer: { id: declarer.id, name: declarer.name, company: declarer.company, contactPerson: declarer.contactPerson, phone: declarer.phone },
    from, to, generatedAt,
    // TOTAL quantity of a Declarer Statement = every CHARGED unit dispatched in the period, whichever currency its declaration value is in (2026-11-30) — the same in
    // both currency statements; uncharged goods are not counted. A display figure only: no amount or balance is read from it.
    statements: selectStatements(currency, opening.balanceCdf, opening.balanceUsd, cdfEntries, usdEntries, openingRule.note)
      .map((s) => ({ ...s, totalGoodsQuantity: counted.filter((c) => c.date >= from && c.date < to).reduce((a, c) => a + c.quantity, 0) })),
  };
}

export async function getDeclarerStatement(input: { declarerId: string; from: Date; to: Date; currency?: "CDF" | "USD" }): Promise<DeclarerStatement | null> {
  const declarer = await prisma.declarer.findUnique({ where: { id: input.declarerId }, include: DECLARER_INCLUDE });
  if (!declarer) return null;
  const charges = await getDeclarerCharges([declarer.id]);
  return buildDeclarerStatement(declarer, charges.get(declarer.id) ?? [], input.from, input.to, input.currency, new Date());
}

export type AllDeclarersStatement = { from: Date; to: Date; generatedAt: Date; declarers: DeclarerStatement[] };

// No declarer selected = a complete statement for every declarer, each its own clearly separated
// section — same buildDeclarerStatement as the single-declarer path, one batched query instead of
// N round trips.
export async function getAllDeclarersStatement(input: { from: Date; to: Date; currency?: "CDF" | "USD" }): Promise<AllDeclarersStatement> {
  const declarers = await prisma.declarer.findMany({ orderBy: { name: "asc" }, include: DECLARER_INCLUDE });
  const generatedAt = new Date();
  const charges = await getDeclarerCharges(declarers.map((d) => d.id));
  return { from: input.from, to: input.to, generatedAt, declarers: declarers.map((d) => buildDeclarerStatement(d, charges.get(d.id) ?? [], input.from, input.to, input.currency, generatedAt)) };
}

// ---- Customer Statement (2026-09-12, §13/§19) — same architecture as Supplier's own statement
// above, never a second one: opening balance (CustomerOpeningBalance, folded via the SAME
// foldCustomerBalance every other Customer balance surface uses), Sales (real per-product lines,
// same splitEntriesByLines treatment as a Supplier Purchase), and approved Customer Payments.
// Customer follows Supplier's own delta-sign convention exactly (a Sale SUBTRACTS — deepens the
// receivable — and a Payment ADDS — reduces it), NOT Declarer's negated-payment convention; see
// foldCustomerBalance's own comment for why. No Goods Settlement equivalent exists for Customer.
const CUSTOMER_INCLUDE = {
  sales: { where: { voidedAt: null }, orderBy: { date: "asc" as const }, include: { lines: true } },
  payments: { where: { status: "approved" }, orderBy: { date: "asc" as const } },
  openingBalance: true,
} as const;
type CustomerWithLedger = Prisma.CustomerGetPayload<{ include: typeof CUSTOMER_INCLUDE }>;

export type CustomerStatement = {
  customer: { id: string; name: string; company: string; phone: string; email: string };
  from: Date; to: Date; generatedAt: Date;
  statements: CurrencyStatement[];
};

// Describes one currency-ledger row for a dual-currency Customer Payment (2026-09-14 "customer
// statement dual-currency presentation" fix). `nativeAmount` is what was actually paid in THIS
// row's own currency (0 if none of it was); `otherAmount`/`otherCurrency` describe what was
// actually paid in the OTHER currency, if any. When `nativeAmount` is 0 and `otherAmount` isn't,
// this row's entire credit is a CONVERTED EFFECT of that other-currency payment — never the
// customer's own currency handed over — so the description says so outright ("USD $5,000 (CDF
// Effect)") instead of the ambiguous "incl. $X" phrasing, which reads as a same-currency partial
// inclusion even when nothing at all was paid natively in this row's currency. A genuine mix
// (both amounts real and nonzero) keeps the "incl." phrasing, since that IS an accurate partial-
// inclusion in that case. The Rate/Equivalent columns (buildDataRow, lib/statementExportRows.ts)
// already carry the numbers — this only fixes the row's own wording, never any amount.
function describeCustomerPaymentRow(method: string, nativeAmount: number, otherAmount: number, otherCurrency: "CDF" | "USD"): string {
  const base = `Payment Received (${method})`;
  if (otherAmount <= 0) return base;
  const otherLabel = otherCurrency === "USD" ? `$${fmt(otherAmount, 2)}` : `${fmt(otherAmount)} CDF`;
  if (nativeAmount > 0) return `${base}, incl. ${otherLabel}`;
  const effectCurrency = otherCurrency === "USD" ? "CDF" : "USD";
  return `${base} — ${otherLabel} (${effectCurrency} Effect)`;
}

function buildCustomerStatement(customerLedger: CustomerWithLedger, from: Date, to: Date, currency: "CDF" | "USD" | undefined, generatedAt: Date): CustomerStatement {
  // Same eligibility as the canonical Customer balance (lib/customers.ts's relevantSinceCustomer,
  // which is eligibleSinceOpening).
  const customer = {
    ...customerLedger,
    sales: eligibleSinceOpening(customerLedger.sales, customerLedger.openingBalance),
    payments: eligibleSinceOpening(customerLedger.payments, customerLedger.openingBalance),
  };
  // Account signs (lib/accountSigns.ts): Sale +, Customer Payment − — positive = the customer owes
  // Faraj. A Sale still sits under Debit and a Payment under Credit; only `delta` carries the sign.
  const saleSign = customerSaleAccountSign(), paymentSign = customerPaymentAccountSign();
  const openingRule = openingForStatement(customer.openingBalance, from, to);
  const opening = foldCustomerBalance(
    customer.sales.filter((s) => s.date < from),
    customer.payments.filter((p) => p.date < from),
    openingRule.opening,
  );

  const cdfEntries: Entry[] = [];
  const usdEntries: Entry[] = [];
  const stamp = makeTxnStamper(cdfEntries, usdEntries);

  for (const s of customer.sales) {
    stamp.begin(`sale:${s.id}`);
    if (s.date < from || s.date >= to) continue;
    const ref = s.referenceNumber || `SAL-${s.id.slice(-8).toUpperCase()}`;
    // A sale now carries a genuine dual-currency amount directly (2026-09-13 redesign, same
    // shape as CustomerPayment) — `currency` is only which currency the PRODUCT LINES are priced
    // in (see CustomerSale's own schema comment), never the sale's sole amount. `lineAmount` is
    // that currency's own real amount (server-computed from the lines — see
    // createCustomerSale/resolveCustomerSaleAmounts in app/actions.ts); `otherAmount` is the
    // OTHER currency's genuinely independent amount, if any was entered (mirrors a Payment's own
    // dual amounts — usually 0, but never assumed to be).
    const isLineCdf = s.currency !== "USD";
    const lineAmount = isLineCdf ? s.amountCdf : s.amountUsd;
    const otherAmount = isLineCdf ? s.amountUsd : s.amountCdf;
    const lineArr = isLineCdf ? cdfEntries : usdEntries;
    const otherArr = isLineCdf ? usdEntries : cdfEntries;
    // Cross-converted equivalent of EACH side, via the sale's own stored exchangeRate (never
    // today's) — same shared applyCurrencySettlementDirection "both" formula settleSales
    // (lib/customers.ts) uses, decomposed here into its two additive halves so each can be
    // attributed to the right array without double-counting (never a second formula: the sum of
    // every row pushed below for this sale always equals applyCurrencySettlementDirection's own
    // applied.cdf/applied.usd exactly).
    const lineEquivInOther = s.exchangeRate ? (isLineCdf ? lineAmount / s.exchangeRate : lineAmount * s.exchangeRate) : 0;
    const otherEquivInLine = s.exchangeRate ? (isLineCdf ? otherAmount * s.exchangeRate : otherAmount / s.exchangeRate) : 0;
    const dualCurrency = otherAmount !== 0 || lineEquivInOther !== 0;

    // Shown under "Debit" (goods/services sold) but SUBTRACTS from the balance — see
    // foldCustomerBalance (positive = the customer owes Faraj; a sale increases that receivable),
    // mirroring foldOpeningBalance's own purchase-subtracts convention exactly. Only the
    // line-priced currency's own real amount is split across its own product lines — the other
    // currency's genuine amount (if any) has no per-product detail behind it, same as a
    // SupplierPurchase's own cross-currency equivalent row.
    const entries = splitEntriesByLines(s.lines.map((l) => ({ productName: l.productName, quantity: l.quantity, lineTotal: l.lineTotal, unitValue: l.unitPrice })), lineAmount, {
      date: s.date, reference: ref, description: "Sale", kind: "goods", column: "debit", deltaSign: saleSign,
      exchangeRate: s.exchangeRate, dualCurrency,
    });
    lineArr.push(...entries);
    if (lineEquivInOther !== 0) {
      // 2026-11-02: split into the SAME per-product rows the sale's own currency shows (product, quantity, converted
      // unit price) at the sale's OWN stored rate — the last row absorbing any sub-cent remainder in its delta only, so
      // the rows always sum to lineEquivInOther and the balance cannot move. Split only when the lines genuinely
      // reconcile to the sale's line-currency amount (never invented); otherwise the single combined row, as before.
      const rate = s.exchangeRate as number; // lineEquivInOther !== 0 implies a usable stored rate
      const convert = (v: number) => (isLineCdf ? v / rate : v * rate);
      const nativeReconciles = s.lines.length > 0 && Math.abs(s.lines.reduce((a, l) => a + l.lineTotal, 0) - lineAmount) < 0.01;
      const otherLines = nativeReconciles ? s.lines.map((l) => ({ productName: l.productName, quantity: l.quantity, lineTotal: convert(l.lineTotal), unitValue: convert(l.unitPrice) })) : [];
      otherArr.push(...splitEntriesByLines(otherLines, lineEquivInOther, {
        date: s.date, reference: ref, description: `Sale (equivalent)`, kind: "goods", column: "debit", deltaSign: saleSign, exchangeRate: s.exchangeRate, dualCurrency,
      }, Math.max(0.01, 0.01 * (isLineCdf ? 1 : rate))));
    }
    // A genuinely independent amount in the OTHER currency (rare — most sales are single-currency)
    // — its own real row, plus its own cross-converted contribution folded into the line-currency
    // array, so each array's total for this sale exactly equals applied.cdf/applied.usd.
    if (otherAmount !== 0) {
      otherArr.push({
        date: s.date, reference: ref, description: `Sale (additional amount)`,
        debit: otherAmount, credit: 0, delta: saleSign * otherAmount, kind: "goods", exchangeRate: s.exchangeRate, dualCurrency: true,
      });
      if (otherEquivInLine !== 0) {
        lineArr.push({
          date: s.date, reference: ref, description: `Sale (equivalent)`,
          debit: otherEquivInLine, credit: 0, delta: saleSign * otherEquivInLine, kind: "goods", exchangeRate: s.exchangeRate, dualCurrency: true,
        });
      }
    }
  }

  for (const pay of customer.payments) {
    stamp.begin(`payment:${pay.id}`);
    if (pay.date < from || pay.date >= to) continue;
    const ref = pay.referenceNumber || paymentNumber(pay.seq);
    // Shown under "Credit" and ADDS to the balance — see foldCustomerBalance (a payment reduces
    // what the customer owes, moving the balance toward/through zero regardless of its current
    // sign). Same "both" treatment as buildSupplierStatement's own payment loop.
    //
    // 2026-09-14 "customer statement dual-currency presentation" fix: a row's own description
    // must never let a CONVERTED amount read as if it were literally handed over in that
    // currency. describeCustomerPaymentRow (below) makes that explicit whenever this row's own
    // native amount (pay.amountCdf for the CDF row, pay.amountUsd for the USD row) is zero — the
    // entire credit shown is then wholly a cross-currency EFFECT of what was actually paid in the
    // other currency, never a real amount in this one. Nothing here changes applied.cdf/
    // applied.usd/delta/credit themselves — those stay exactly what they were (the accounting
    // math is untouched); only the description text changes.
    if (pay.usdSettlesCdf && pay.cdfSettlesUsd) {
      const applied = applyCurrencySettlementDirection(pay.amountCdf, pay.amountUsd, "both", pay.exchangeRate);
      const cdfDesc = describeCustomerPaymentRow(pay.method, pay.amountCdf, pay.amountUsd, "USD");
      const usdDesc = describeCustomerPaymentRow(pay.method, pay.amountUsd, pay.amountCdf, "CDF");
      if (applied.cdf !== 0) cdfEntries.push({ date: pay.date, reference: ref, description: cdfDesc, debit: 0, credit: applied.cdf, delta: paymentSign * applied.cdf, kind: "payment", exchangeRate: pay.exchangeRate });
      if (applied.usd !== 0) usdEntries.push({ date: pay.date, reference: ref, description: usdDesc, debit: 0, credit: applied.usd, delta: paymentSign * applied.usd, kind: "payment", exchangeRate: pay.exchangeRate });
    } else if (pay.usdSettlesCdf) {
      const converted = applyCurrencySettlementDirection(pay.amountCdf, pay.amountUsd, "usd_to_cdf", pay.exchangeRate).cdf;
      if (converted !== 0) cdfEntries.push({ date: pay.date, reference: ref, description: describeCustomerPaymentRow(pay.method, pay.amountCdf, pay.amountUsd, "USD"), debit: 0, credit: converted, delta: paymentSign * converted, kind: "payment", exchangeRate: pay.exchangeRate });
    } else if (pay.cdfSettlesUsd) {
      const converted = applyCurrencySettlementDirection(pay.amountCdf, pay.amountUsd, "cdf_to_usd", pay.exchangeRate).usd;
      if (converted !== 0) usdEntries.push({ date: pay.date, reference: ref, description: describeCustomerPaymentRow(pay.method, pay.amountUsd, pay.amountCdf, "CDF"), debit: 0, credit: converted, delta: paymentSign * converted, kind: "payment", exchangeRate: pay.exchangeRate });
    } else {
      if (pay.amountCdf !== 0) cdfEntries.push({ date: pay.date, reference: ref, description: `Payment Received (${pay.method})`, debit: 0, credit: pay.amountCdf, delta: paymentSign * pay.amountCdf, kind: "payment", exchangeRate: null });
      if (pay.amountUsd !== 0) usdEntries.push({ date: pay.date, reference: ref, description: `Payment Received (${pay.method})`, debit: 0, credit: pay.amountUsd, delta: paymentSign * pay.amountUsd, kind: "payment", exchangeRate: null });
    }
  }

  stamp.end();
  return {
    customer: { id: customer.id, name: customer.name, company: customer.company, phone: customer.phone, email: customer.email },
    from, to, generatedAt,
    statements: selectStatements(currency, opening.balanceCdf, opening.balanceUsd, cdfEntries, usdEntries, openingRule.note),
  };
}

export async function getCustomerStatement(input: { customerId: string; from: Date; to: Date; currency?: "CDF" | "USD" }): Promise<CustomerStatement | null> {
  const customer = await prisma.customer.findUnique({ where: { id: input.customerId }, include: CUSTOMER_INCLUDE });
  if (!customer) return null;
  return buildCustomerStatement(customer, input.from, input.to, input.currency, new Date());
}

export type AllCustomersStatement = { from: Date; to: Date; generatedAt: Date; customers: CustomerStatement[] };

// No customer selected = a complete statement for every customer, each its own clearly separated
// section — same buildCustomerStatement as the single-customer path, one batched query instead of
// N round trips.
export async function getAllCustomersStatement(input: { from: Date; to: Date; currency?: "CDF" | "USD" }): Promise<AllCustomersStatement> {
  const customers = await prisma.customer.findMany({ orderBy: { name: "asc" }, include: CUSTOMER_INCLUDE });
  const generatedAt = new Date();
  return { from: input.from, to: input.to, generatedAt, customers: customers.map((c) => buildCustomerStatement(c, input.from, input.to, input.currency, generatedAt)) };
}

export type BranchStatement = {
  branch: { id: string; name: string; manager: string };
  from: Date; to: Date; generatedAt: Date;
  statements: CurrencyStatement[];
};

const BRANCH_INCLUDE = {
  goodsDispatches: { where: { status: "approved" }, orderBy: { date: "asc" as const }, include: { lines: { select: { ...BASE_LINE_SELECT, unitPrice: true } } } },
  payments: { where: { status: "approved" }, orderBy: { date: "asc" as const } },
  // `lines` (2026-09-19 — "make Branch Goods Settlement match Supplier Goods Settlement") —
  // mirrors SUPPLIER_INCLUDE's own goodsSettlements.lines exactly: the goods a settlement covers,
  // with their real Qty/Unit Value, must be VISIBLE on the statement, even though they never
  // drive the balance-affecting amount (that's always the real amountCdf/amountUsd below). Field
  // is `unitCost` here (BranchGoodsSettlementLine's own column name) rather than Supplier's
  // `unitValue`, but the same shape/role otherwise — see the settlement loop below.
  branchGoodsSettlements: { where: { status: "approved" }, orderBy: { date: "asc" as const }, include: { lines: { select: { productName: true, quantity: true, unitCost: true } } } },
  // "Give Cash" (2026-09-21) — cash Faraj handed to the branch; its own statement rows below.
  cashGiven: { where: { status: "approved" }, orderBy: { date: "asc" as const } },
  // Expenses Faraj paid on the branch's behalf (2026-09-27) — only approved rows saved under the
  // branch-balance rule (affectsBranchBalance); the same filter foldBranchGoodsBalance's callers use.
  companyExpenses: { where: { status: "approved", affectsBranchBalance: true }, orderBy: { date: "asc" as const }, include: { category: { select: { name: true } } } },
  // Branch-to-Branch Payments (2026-09-23) — the ONE transfer row appears on BOTH branches'
  // statements (Credit on the FROM side, Debit on the TO side), same reference on each.
  transfersOut: { where: { status: "approved" }, orderBy: { date: "asc" as const }, include: { toBranch: { select: { name: true } } } },
  transfersIn: { where: { status: "approved" }, orderBy: { date: "asc" as const }, include: { fromBranch: { select: { name: true } } } },
  // Supplier / Declarer payments attributed to this branch (2026-11-28) — they reduce what the branch owes (lib/metrics.ts's BRANCH_ATTRIBUTED_WHERE).
  supplierPayments: { where: { status: "approved", affectsBranchBalance: true, kind: "payment" }, orderBy: { date: "asc" as const }, include: { supplier: { select: { name: true } } } },
  declarerPayments: { where: { status: "approved", affectsBranchBalance: true }, orderBy: { date: "asc" as const }, include: { declarer: { select: { name: true } } } },
  // Transport / driver payments and General Expenses paid with this branch's money (2026-12-03) — the same rule.
  transportPayments: { where: { status: "approved", affectsBranchBalance: true }, orderBy: { date: "asc" as const }, include: { transport: { select: { seq: true, transporterName: true } } } },
  driverPayments: { where: { status: "approved", affectsBranchBalance: true }, orderBy: { date: "asc" as const }, include: { driver: { select: { name: true } } } },
  paidExpenses: { where: { status: "approved" }, orderBy: { date: "asc" as const }, include: { category: { select: { name: true } } } },
  goodsOpeningBalance: true,
} as const;
type BranchWithLedger = Prisma.BranchGetPayload<{ include: typeof BRANCH_INCLUDE }>;

// Builds one branch's statement from already-fetched relations — shared by getBranchStatement
// (one branch) and getAllBranchesStatement (every branch, one batched query) so the two paths
// can never compute a branch's ledger differently from each other.
function buildBranchStatement(branchLedger: BranchWithLedger, from: Date, to: Date, currency: "CDF" | "USD" | undefined, generatedAt: Date): BranchStatement {
  // Same eligibility as foldBranchGoodsBalance (see eligibleSinceOpening).
  const branch = {
    ...branchLedger,
    goodsDispatches: eligibleSinceOpening(branchLedger.goodsDispatches, branchLedger.goodsOpeningBalance),
    payments: eligibleSinceOpening(branchLedger.payments, branchLedger.goodsOpeningBalance),
    branchGoodsSettlements: eligibleSinceOpening(branchLedger.branchGoodsSettlements, branchLedger.goodsOpeningBalance),
    cashGiven: eligibleSinceOpening(branchLedger.cashGiven, branchLedger.goodsOpeningBalance),
    companyExpenses: eligibleSinceOpening(branchLedger.companyExpenses, branchLedger.goodsOpeningBalance),
    transfersOut: eligibleSinceOpening(branchLedger.transfersOut, branchLedger.goodsOpeningBalance),
    transfersIn: eligibleSinceOpening(branchLedger.transfersIn, branchLedger.goodsOpeningBalance),
    attributed: eligibleSinceOpening([
      ...branchLedger.supplierPayments.map((p) => ({ ...p, label: `Supplier Payment — ${p.supplier.name}` })),
      ...branchLedger.declarerPayments.map((p) => ({ ...p, label: `Declarer Payment — ${p.declarer.name}` })),
      ...branchLedger.transportPayments.map((p) => ({ id: p.id, seq: p.seq, referenceNumber: p.referenceNumber, ...singleCurrencyAttributed([p])[0], label: `Transport Payment — ${p.transport.transporterName || `Transport ${p.transport.seq}`}` })),
      ...branchLedger.driverPayments.map((p) => ({ id: p.id, seq: p.seq, referenceNumber: p.referenceNumber, ...singleCurrencyAttributed([p])[0], label: `Driver Payment — ${p.driver.name}` })),
      ...branchLedger.paidExpenses.map((e) => ({ id: e.id, seq: e.seq, referenceNumber: "", ...singleCurrencyAttributed([e])[0], label: `General Expense — ${e.category.name}` })),
    ].sort((a, b) => a.date.getTime() - b.date.getTime()), branchLedger.goodsOpeningBalance),
  };
  // Account signs (lib/accountSigns.ts): Goods Dispatched +, Give Cash +, Expense +, Branch
  // Payment −, Goods Settlement −, Transfer out −, Transfer in + — positive = the branch owes
  // Faraj. Column placement (Debit/Credit) is unchanged; only `delta` carries the sign.
  const dispatchSign = branchGoodsDispatchAccountSign(), giveSign = branchGiveCashAccountSign(), settlementSign = branchGoodsSettlementAccountSign(), expenseSign = branchExpenseAccountSign();
  const outSign = branchTransferOutAccountSign(), inSign = branchTransferInAccountSign();
  const openingRule = openingForStatement(branch.goodsOpeningBalance, from, to);
  const opening = foldBranchGoodsBalance(
    branch.goodsDispatches.filter((d) => d.date < from),
    [...branch.payments, ...branchAttributedRows(branch.attributed)].filter((p) => p.date < from),
    openingRule.opening,
    branch.branchGoodsSettlements.filter((s) => s.date < from),
    branch.cashGiven.filter((c) => c.date < from),
    branch.transfersOut.filter((t) => t.date < from),
    branch.transfersIn.filter((t) => t.date < from),
    branch.companyExpenses.filter((e) => e.date < from),
  );

  const cdfEntries: Entry[] = [];
  const usdEntries: Entry[] = [];
  const stamp = makeTxnStamper(cdfEntries, usdEntries);

  for (const d of branch.goodsDispatches) {
    stamp.begin(`dispatch:${d.id}`);
    if (d.date < from || d.date >= to) continue;
    const nativeIsUsd = d.currency === "USD";
    // 2026-09-07: every dispatch now reduces BOTH currencies — its own native amount, PLUS the
    // converted equivalent in the other currency via its own stored exchangeRate (never today's
    // rate) — mirroring a "both"-direction Payment exactly (see foldBranchGoodsBalance's own
    // updated comment). A dispatch only ever carries one real amount, so it's passed through as
    // amountCdf OR amountUsd (whichever matches its own currency) with the other forced to 0;
    // "both" then degrades to native effect + converted equivalent, using applyCurrencySettlementDirection
    // — the exact same shared function, never a second formula.
    const applied = applyCurrencySettlementDirection(nativeIsUsd ? 0 : d.totalValue, nativeIsUsd ? d.totalValue : 0, "both", d.exchangeRate);
    const otherAmount = nativeIsUsd ? applied.cdf : applied.usd;
    // dualCurrency flags BOTH this dispatch's rows (native split lines below AND the equivalent
    // row, when one exists) so lib/statementExportRows.ts's combined cross-currency ledger can
    // recognize this dispatch already has a real row in BOTH currencies and skip synthesizing a
    // second "(converted)" reference row for it — see that file's own primaryDualCurrencyRefs.
    // False when there's no stored rate (otherAmount === 0, no equivalent row pushed at all) —
    // the native rows then behave exactly as before this change, single-currency only.
    const dualCurrency = otherAmount !== 0;
    // Shown under "Debit" (goods sent out) but SUBTRACTS from the balance — see
    // foldBranchGoodsBalance (positive = owed; a dispatch increases the debt). Native currency keeps
    // its full per-product split, unchanged.
    const nativeEntries = splitEntriesByLines(d.lines.map((l) => ({ ...l, unitValue: l.unitPrice })), d.totalValue, {
      date: d.date, reference: branchDispatchNumber(d.seq), description: "Goods Dispatched", kind: "goods", column: "debit", deltaSign: dispatchSign,
      exchangeRate: d.exchangeRate, dualCurrency,
    });
    (nativeIsUsd ? usdEntries : cdfEntries).push(...nativeEntries);
    // Cross-currency equivalent, pushed as REAL rows into the OTHER currency's own entries array so
    // that currency's running balance genuinely reflects this dispatch, exactly like a "both"
    // payment's own second real row. 2026-10-01 "Consistent detailed statements": the equivalent is
    // now split into the SAME per-product rows the native currency shows, so a USD statement and a
    // CDF statement list the same products for one dispatch. Each product line is converted at the
    // dispatch's OWN stored rate with the identical expression applyCurrencySettlementDirection uses
    // (CDF→USD ÷ rate, USD→CDF × rate); the last row absorbs any sub-cent remainder in its delta
    // only, so the rows always sum to otherAmount and the closing balance cannot move. Split only
    // when the native lines genuinely reconcile to the header total (never invented): otherwise it
    // stays the single combined row it always was.
    if (otherAmount !== 0) {
      const rate = d.exchangeRate as number; // otherAmount !== 0 implies a usable stored rate
      const convert = (v: number) => (nativeIsUsd ? v * rate : v / rate);
      const nativeReconciles = d.lines.length > 0 && Math.abs(d.lines.reduce((a, l) => a + l.lineTotal, 0) - d.totalValue) < 0.01;
      const otherLines = nativeReconciles
        ? d.lines.map((l) => ({ productName: l.productName, quantity: l.quantity, lineTotal: convert(l.lineTotal), unitValue: convert(l.unitPrice) }))
        : [];
      const otherEntries = splitEntriesByLines(otherLines, otherAmount, {
        date: d.date, reference: branchDispatchNumber(d.seq), description: `Goods Dispatched (${nativeIsUsd ? "CDF" : "USD"} equivalent)`,
        kind: "goods", column: "debit", deltaSign: dispatchSign, exchangeRate: d.exchangeRate, dualCurrency,
        // Converted lines inherit the native split's cent tolerance, scaled to this currency.
      }, Math.max(0.01, 0.01 * (nativeIsUsd ? rate : 1)));
      (nativeIsUsd ? cdfEntries : usdEntries).push(...otherEntries);
    }
  }
  // Give Cash — a SEPARATE transaction, never described as a payment. Shown under Debit and
  // subtracted from the signed balance exactly like Goods Dispatched (the branch owes more), with
  // the same "both" effect foldBranchGoodsBalance applies: the real amount in its own currency plus
  // its equivalent in the other, at this record's own stored rate.
  for (const g of branch.cashGiven) {
    stamp.begin(`cashGiven:${g.id}`);
    if (g.date < from || g.date >= to) continue;
    const ref = g.referenceNumber || branchCashGivenNumber(g.seq);
    const applied = applyCurrencySettlementDirection(g.amountCdf, g.amountUsd, "both", g.exchangeRate);
    const dualCurrency = applied.cdf !== 0 && applied.usd !== 0;
    if (applied.cdf !== 0) cdfEntries.push({ date: g.date, reference: ref, description: g.amountCdf > 0 ? "Give Cash" : "Give Cash (CDF equivalent)", debit: applied.cdf, credit: 0, delta: giveSign * applied.cdf, kind: "goods", exchangeRate: g.exchangeRate, dualCurrency });
    if (applied.usd !== 0) usdEntries.push({ date: g.date, reference: ref, description: g.amountUsd > 0 ? "Give Cash" : "Give Cash (USD equivalent)", debit: applied.usd, credit: 0, delta: giveSign * applied.usd, kind: "goods", exchangeRate: g.exchangeRate, dualCurrency });
  }
  // Expense Faraj paid on the branch's behalf (2026-09-27) — shown under Debit and ADDED to what the
  // branch owes exactly like Give Cash, with the same "both" effect foldBranchGoodsBalance applies:
  // the one real amount in its own currency plus its equivalent in the other, at this expense's
  // own stored rate. Referenced by the expense's own EXP number so it is traceable to Finance →
  // Expenses; never described as a payment or a dispatch.
  for (const e of branch.companyExpenses) {
    stamp.begin(`expense:${e.id}`);
    if (e.date < from || e.date >= to) continue;
    const ref = companyExpenseNumber(e.seq);
    const nativeIsUsd = e.currency === "USD";
    const applied = applyCurrencySettlementDirection(nativeIsUsd ? 0 : e.amount, nativeIsUsd ? e.amount : 0, "both", e.exchangeRate);
    const dualCurrency = applied.cdf !== 0 && applied.usd !== 0;
    const desc = `Expense — ${e.category.name}`;
    if (applied.cdf !== 0) cdfEntries.push({ date: e.date, reference: ref, description: nativeIsUsd ? `${desc} (CDF equivalent)` : desc, debit: applied.cdf, credit: 0, delta: expenseSign * applied.cdf, kind: "goods", exchangeRate: e.exchangeRate, dualCurrency });
    if (applied.usd !== 0) usdEntries.push({ date: e.date, reference: ref, description: nativeIsUsd ? desc : `${desc} (USD equivalent)`, debit: applied.usd, credit: 0, delta: expenseSign * applied.usd, kind: "goods", exchangeRate: e.exchangeRate, dualCurrency });
  }
  // Branch-to-Branch Payment — ONE transaction referenced by the SAME B2B number on both branches'
  // statements. FROM side: shown under Credit, reduces what this branch owes ("→ other branch");
  // TO side: shown under Debit, increases it ("← other branch"). Same "both" effect
  // foldBranchGoodsBalance applies, at the transfer's own stored rate. Never a payment, never Give Cash.
  for (const t of branch.transfersOut) {
    stamp.begin(`transferOut:${t.id}`);
    if (t.date < from || t.date >= to) continue;
    const ref = t.referenceNumber || branchToBranchNumber(t.seq);
    const applied = applyCurrencySettlementDirection(t.amountCdf, t.amountUsd, "both", t.exchangeRate);
    const dualCurrency = applied.cdf !== 0 && applied.usd !== 0;
    const desc = `Branch-to-Branch Payment → ${t.toBranch.name}`;
    if (applied.cdf !== 0) cdfEntries.push({ date: t.date, reference: ref, description: t.amountCdf > 0 ? desc : `${desc} (CDF equivalent)`, debit: 0, credit: applied.cdf, delta: outSign * applied.cdf, kind: "payment", exchangeRate: t.exchangeRate, dualCurrency });
    if (applied.usd !== 0) usdEntries.push({ date: t.date, reference: ref, description: t.amountUsd > 0 ? desc : `${desc} (USD equivalent)`, debit: 0, credit: applied.usd, delta: outSign * applied.usd, kind: "payment", exchangeRate: t.exchangeRate, dualCurrency });
  }
  for (const t of branch.transfersIn) {
    stamp.begin(`transferIn:${t.id}`);
    if (t.date < from || t.date >= to) continue;
    const ref = t.referenceNumber || branchToBranchNumber(t.seq);
    const applied = applyCurrencySettlementDirection(t.amountCdf, t.amountUsd, "both", t.exchangeRate);
    const dualCurrency = applied.cdf !== 0 && applied.usd !== 0;
    const desc = `Branch-to-Branch Payment ← ${t.fromBranch.name}`;
    if (applied.cdf !== 0) cdfEntries.push({ date: t.date, reference: ref, description: t.amountCdf > 0 ? desc : `${desc} (CDF equivalent)`, debit: applied.cdf, credit: 0, delta: inSign * applied.cdf, kind: "goods", exchangeRate: t.exchangeRate, dualCurrency });
    if (applied.usd !== 0) usdEntries.push({ date: t.date, reference: ref, description: t.amountUsd > 0 ? desc : `${desc} (USD equivalent)`, debit: applied.usd, credit: 0, delta: inSign * applied.usd, kind: "goods", exchangeRate: t.exchangeRate, dualCurrency });
  }
  // A payment Faraj made to a Supplier / Declarer, attributed to this branch: shown under Credit, reduces what the branch owes, at the payment's own stored rate.
  for (const p of branch.attributed) {
    stamp.begin(`attributed:${p.id}`);
    if (p.date < from || p.date >= to) continue;
    const ref = p.referenceNumber || (p.label.startsWith("General Expense") ? companyExpenseNumber(p.seq) : paymentNumber(p.seq));
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, "both", p.exchangeRate);
    const dualCurrency = applied.cdf !== 0 && applied.usd !== 0;
    const sign = branchPaymentAccountSign("branch_to_us");
    if (applied.cdf !== 0) cdfEntries.push({ date: p.date, reference: ref, description: p.amountCdf > 0 ? p.label : `${p.label} (CDF equivalent)`, debit: 0, credit: applied.cdf, delta: sign * applied.cdf, kind: "payment", exchangeRate: p.exchangeRate, dualCurrency });
    if (applied.usd !== 0) usdEntries.push({ date: p.date, reference: ref, description: p.amountUsd > 0 ? p.label : `${p.label} (USD equivalent)`, debit: 0, credit: applied.usd, delta: sign * applied.usd, kind: "payment", exchangeRate: p.exchangeRate, dualCurrency });
  }
  for (const p of branch.payments) {
    stamp.begin(`payment:${p.id}`);
    if (p.date < from || p.date >= to) continue;
    const ref = p.referenceNumber || branchPaymentNumber(p.seq);
    // Same fold the server uses (applyCurrencySettlementDirection) — matching foldBranchGoodsBalance
    // exactly. "both" (2026-09-06, the current payment model) genuinely credits BOTH currencies at
    // once (amountCdf/amountUsd are both real portions of the SAME payment, each also converting
    // into the other) — everything else ("none"/legacy usd_to_cdf/cdf_to_usd) still credits at
    // most one side, exactly as before.
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, p.settlementDirection as SettlementDirection, p.exchangeRate);
    // Mirrors SupplierPayment's own cross-currency description convention above — a settled
    // payment's description names the portion that got converted, instead of looking like a
    // plain same-currency payment.
    const isBoth = p.settlementDirection === "both";
    // A Branch Payment is NEGATIVE — it reduces what the branch owes (shown under Credit). The sign
    // comes from branchPaymentAccountSign (lib/accountSigns.ts), the same helper
    // foldBranchGoodsBalance uses.
    const paymentSign = branchPaymentAccountSign(p.flowDirection);
    // "Reverse" = a historical stored "us_to_branch" row — the only payment that does not carry the
    // normal Branch Payment sign; it is shown under Debit, the side that increases what is owed.
    const isReverse = paymentSign !== branchPaymentAccountSign("branch_to_us");
    const verb = isReverse ? "Payment Received — reduced balance" : "Payment Received";
    // Rate is never repeated in the description text — the ledger's own dedicated Rate column
    // (fed by exchangeRate on each entry below) is the ONE authoritative place it's shown.
    const cdfDesc = (isBoth && p.amountUsd > 0) || (p.settlementDirection === "usd_to_cdf" && p.amountUsd > 0) ? `${verb} (${p.method}, incl. $${p.amountUsd})` : `${verb} (${p.method})`;
    const usdDesc = (isBoth && p.amountCdf > 0) || (p.settlementDirection === "cdf_to_usd" && p.amountCdf > 0) ? `${verb} (${p.method}, incl. ${p.amountCdf} CDF)` : `${verb} (${p.method})`;
    // exchangeRate carried through (null for a plain, non-settling payment — see
    // createBranchPayment) so the Rate/Equivalent ledger columns can show the rate a genuinely-
    // settled payment converted at, purely informational — never fed into applied.cdf/applied.usd
    // above.
    const paymentEntry = (description: string, amount: number, exchangeRate: number | null): Entry => isReverse
      ? { date: p.date, reference: ref, description, debit: amount, credit: 0, delta: paymentSign * amount, kind: "payment", exchangeRate }
      : { date: p.date, reference: ref, description, debit: 0, credit: amount, delta: paymentSign * amount, kind: "payment", exchangeRate };
    // 2026-10-01 "Split every mixed FC/USD received payment": a payment that GENUINELY carries both a
    // real FC component and a real USD component (the stored amountCdf and amountUsd — never the
    // description) at a usable stored rate is shown as TWO adjacent rows, FC component first, with
    // the payment's own date and reference on both. The rows are the two TERMS of the one fold
    // applied.cdf = amountCdf + amountUsd × rate (and applied.usd = amountUsd + amountCdf ÷ rate):
    // each component contributes exactly its own share to the running balance, so their sum is
    // byte-for-byte the single combined row's effect — nothing is added, nothing recounted, no record
    // created. Computed with the SAME expressions applyCurrencySettlementDirection uses, at the
    // payment's OWN stored rate (never today's). FC-only / USD-only payments, and a mixed payment
    // with no stored rate (nothing valid to convert — never invented), keep the single-row shape.
    const mixed = isBoth && p.amountCdf !== 0 && p.amountUsd !== 0 && !!p.exchangeRate && p.exchangeRate > 0;
    if (mixed) {
      const rate = p.exchangeRate as number;
      const lead = isReverse ? "Received payment (reduced balance)" : "Received payment";
      // CDF statement: FC component as entered, then the USD component's FC equivalent (the
      // statement's Equivalent column shows the original USD amount, via the row's own rate).
      cdfEntries.push(paymentEntry(`${lead} — FC component`, p.amountCdf, null));
      cdfEntries.push(paymentEntry(`${lead} — USD component`, p.amountUsd * rate, rate));
      // USD statement: the mirror image, same order (FC component first).
      usdEntries.push(paymentEntry(`${lead} — FC component`, p.amountCdf / rate, rate));
      usdEntries.push(paymentEntry(`${lead} — USD component`, p.amountUsd, rate));
    } else {
      if (applied.cdf !== 0) cdfEntries.push(paymentEntry(cdfDesc, applied.cdf, p.exchangeRate));
      if (applied.usd !== 0) usdEntries.push(paymentEntry(usdDesc, applied.usd, p.exchangeRate));
    }
  }
  // Goods Settlements (2026-09-14, direction corrected 2026-09-18, made byte-for-byte identical
  // to buildSupplierStatement's own settlement loop above on 2026-09-19 — "make Branch Goods
  // Settlement match Supplier Goods Settlement" — never a second/separate formula) — a branch
  // settling what it owes with physical goods instead of cash. Same shared
  // applyCurrencySettlementDirection math foldBranchGoodsBalance itself uses for this feature,
  // and the SAME sign as a forward ("branch_to_us") Payment — shown under Credit, ADDS
  // unconditionally (reduces debt — deriveBranchPaymentFlowDirection's own corrected rule,
  // deliberately reused rather than a second formula — see BranchGoodsSettlement.amountCdf's own
  // schema comment).
  //
  // `kind: "settlement"` (not `"goods"`, corrected 2026-09-19) — matches Supplier's own
  // settlement loop exactly: buildCurrencyStatement's totalSettlements sums `credit` for
  // `"settlement"`-kind rows only, so a Branch Settlement's real credit was previously invisible
  // from every summary total (StatementSummaryCards' "Payments Received" card) the instant it was
  // typed `"goods"` instead — the exact same fix Supplier's own totalSettlements already relies
  // on. Also now carries real per-product Qty/Unit Value (branchGoodsSettlements.lines, optional/
  // informational, never the source of the real credit — same rule as Supplier's own lines),
  // using the identical 0/1/many-lines shape as buildSupplierStatement's settlement loop: 0 lines
  // -> one plain row; exactly 1 line -> the real credit row itself carries the product's Qty/Unit
  // Value; 2+ lines -> one zero-delta informational row per product (real Qty/Unit Value, no
  // balance impact) followed by ONE real credit row per affected currency, so the running balance
  // only ever moves by the real settlement amount, never a fabricated per-product allocation.
  for (const s of branch.branchGoodsSettlements) {
    stamp.begin(`goodsSettlement:${s.id}`);
    if (s.date < from || s.date >= to) continue;
    const ref = branchGoodsSettlementNumber(s.seq);
    // goodsSettlementNativeAmounts: a historical row with only totalValue/currency still counts,
    // exactly as foldBranchGoodsBalance counts it.
    const nativeAmounts = goodsSettlementNativeAmounts(s);
    const applied = applyCurrencySettlementDirection(nativeAmounts.amountCdf, nativeAmounts.amountUsd, "both", s.exchangeRate);
    const dualCurrency = applied.cdf !== 0 && applied.usd !== 0;
    const settlementDesc = "Goods Settlement";
    const pushSettlementRows = (desc: string) => {
      if (applied.cdf !== 0) cdfEntries.push({ date: s.date, reference: ref, description: desc, debit: 0, credit: applied.cdf, delta: settlementSign * applied.cdf, kind: "settlement", exchangeRate: s.exchangeRate, dualCurrency });
      if (applied.usd !== 0) usdEntries.push({ date: s.date, reference: ref, description: desc, debit: 0, credit: applied.usd, delta: settlementSign * applied.usd, kind: "settlement", exchangeRate: s.exchangeRate, dualCurrency });
    };
    if (s.lines.length === 0) {
      pushSettlementRows(settlementDesc);
    } else if (s.lines.length === 1) {
      // One product: real Qty/Unit Value stay on the SAME row as the real credit — no allocation
      // ambiguity when there's only one line. Unit Value is only ever shown in the goods' OWN
      // pricing currency (s.currency), never the other side's array — same rule as Supplier's.
      const l = s.lines[0];
      const desc = `${settlementDesc} — ${l.productName || "—"}`;
      if (applied.cdf !== 0) cdfEntries.push({
        date: s.date, reference: ref, description: desc, debit: 0, credit: applied.cdf, delta: settlementSign * applied.cdf, kind: "settlement", exchangeRate: s.exchangeRate, dualCurrency,
        ...(s.currency === "CDF" ? { productName: l.productName, quantity: l.quantity, unitValue: l.unitCost } : {}),
      });
      if (applied.usd !== 0) usdEntries.push({
        date: s.date, reference: ref, description: desc, debit: 0, credit: applied.usd, delta: settlementSign * applied.usd, kind: "settlement", exchangeRate: s.exchangeRate, dualCurrency,
        ...(s.currency === "USD" ? { productName: l.productName, quantity: l.quantity, unitValue: l.unitCost } : {}),
      });
    } else {
      // Multiple products: the real amountCdf/amountUsd doesn't necessarily reconcile with any
      // per-line split, so each product gets its own zero-delta, zero-credit informational row
      // (real Qty/Unit Value, no balance impact) pushed ONLY into the goods' own pricing
      // currency's array, followed by ONE separate row per affected currency carrying the real
      // credit.
      const goodsEntries = s.currency === "USD" ? usdEntries : cdfEntries;
      for (const l of s.lines) {
        goodsEntries.push({
          date: s.date, reference: ref, description: `${settlementDesc} — ${l.productName || "—"}`, debit: 0, credit: 0, delta: 0, kind: "settlement",
          exchangeRate: s.exchangeRate, dualCurrency, productName: l.productName, quantity: l.quantity, unitValue: l.unitCost,
        });
      }
      pushSettlementRows(settlementDesc);
    }
  }

  stamp.end();
  return {
    branch: { id: branch.id, name: branch.name, manager: branch.manager },
    from, to, generatedAt,
    statements: selectStatements(currency, opening.balanceCdf, opening.balanceUsd, cdfEntries, usdEntries, openingRule.note),
  };
}

export async function getBranchStatement(input: { branchId: string; from: Date; to: Date; currency?: "CDF" | "USD" }): Promise<BranchStatement | null> {
  const branch = await prisma.branch.findUnique({ where: { id: input.branchId }, include: BRANCH_INCLUDE });
  if (!branch) return null;
  return buildBranchStatement(branch, input.from, input.to, input.currency, new Date());
}

export type AllBranchesStatement = { from: Date; to: Date; generatedAt: Date; branches: BranchStatement[] };

// No branch selected = a complete statement for every branch the caller is allowed to see, each
// its own clearly separated section — restrictToIds threads a branch-restricted user's own
// allowed branch IDs straight into this query (mirrors every other branch-scoped query in the
// app, e.g. branchIdWhere), never applied as an after-the-fact filter.
export async function getAllBranchesStatement(input: { from: Date; to: Date; currency?: "CDF" | "USD"; restrictToIds?: string[] }): Promise<AllBranchesStatement> {
  const branches = await prisma.branch.findMany({
    where: { type: "branch", active: true, ...(input.restrictToIds ? { id: { in: input.restrictToIds } } : {}) },
    orderBy: { sortOrder: "asc" },
    include: BRANCH_INCLUDE,
  });
  const generatedAt = new Date();
  return { from: input.from, to: input.to, generatedAt, branches: branches.map((b) => buildBranchStatement(b, input.from, input.to, input.currency, generatedAt)) };
}
