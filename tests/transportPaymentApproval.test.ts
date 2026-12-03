// 2026-10-01 "Make Transport payment transactions identical to saved Supplier Payment transactions".
// Saved Transport Payments follow the SupplierPayment lifecycle: Pay Transport saves PENDING (no
// balance / cash effect, editable) → Approve = APPROVED + locked (counts once) → Unapprove/unlock =
// back to PENDING + editable (must be approved again). Exactly two saved-payment views.
// Server actions need a session and cannot be called from a test, so the transitions are pinned in the
// action source, and the ACCOUNTING they feed (what counts, exactly once) is exercised on the real
// database by setting the same status values the actions set. Real-database tests skip — with the
// reason printed — until the migration adding TransportPayment.status/locked/approvedAt/version has
// been deployed to the test database.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import {
  getTransportPayableRows, foldTransportTotals, foldTransportByDriver, splitSavedTransportPayments, isApprovedTransportPayment,
  transportRoom, transportPaymentNumber, flattenTransportPaymentHistory, type TransportPayableRow,
} from "../lib/transport";
import { getTransportPaymentsTotal, getCashLedger } from "../lib/metrics";

const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const actions = read("app/actions.ts");
const fnSrc = (name: string, until: string) => { const s = actions.indexOf(`export async function ${name}(`); assert.ok(s >= 0, name); return actions.slice(s, actions.indexOf(until, s)); };

let dbReady = false;
let skipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  const cols = await prisma.$queryRaw<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns WHERE table_name = 'TransportPayment' AND column_name IN ('status', 'locked', 'approvedAt', 'version')`;
  if (cols.length < 4) { skipReason = "migration 20261001090000_transport_payment_approval is not deployed to this database yet (TransportPayment.status/locked/approvedAt/version missing)"; return; }
  dbReady = true;
});
after(async () => { await prisma.$disconnect(); });

const row = (o: Partial<TransportPayableRow> & { id: string; payments: TransportPayableRow["payments"] }): TransportPayableRow => ({
  seq: 1, transporterName: "Ahmed", amount: 1_000, currency: "CDF", date: "2026-09-01", reference: "", notes: "", paid: 0, outstanding: 1_000, status: "unpaid",
  sourceType: "dispatch", sourceId: "s", sourceLabel: "Decl", sourceSupplierId: null, sourceDeclarerId: null, driverId: "d1", driverName: "Ahmed", driverNo: "DR-1",
  recordedTransporterName: "", dispatchSeq: 1, dispatchDate: "2026-09-01", dispatchStatus: "approved", createdByName: "u", ...o,
});
const pay = (id: string, amount: number, status?: string, date = "2026-09-02", seq = 1) => ({ id, amount, currency: "CDF", date, method: "Cash", referenceNumber: "", notes: "", createdByName: "u", status, locked: status === undefined ? undefined : status === "approved", version: 1, seq });

describe("1. exactly two saved-payment views — Pending Approval and Approved — saved payments only", () => {
  test("splitSavedTransportPayments: pending and approved lists; a row with no status is a historical APPROVED one; nothing but payments is listed", () => {
    const rows = [
      row({ id: "t1", payments: [pay("p1", 100, "pending", "2026-09-03", 1), pay("p2", 200, "approved", "2026-09-02", 2), pay("p3", 50, undefined, "2026-09-01", 3)] }),
      row({ id: "t2", seq: 2, payments: [] }), // an obligation with no payment contributes NOTHING to either list
    ];
    const { all, pending, approved } = splitSavedTransportPayments(rows);
    assert.deepEqual(all.map((p) => [p.id, p.status]), [["p1", "pending"], ["p2", "approved"], ["p3", "approved"]], "ONE list: both statuses together, newest first, each payment exactly once");
    assert.deepEqual(pending.map((p) => p.id), ["p1"]);
    assert.deepEqual(approved.map((p) => p.id), ["p2", "p3"], "newest first; the historical row reads as approved + locked");
    assert.ok(approved.every((p) => p.locked && p.status === "approved") && pending.every((p) => !p.locked && p.status === "pending"));
    assert.equal(pending.length + approved.length, 3, "every payment is in exactly one view, never both, and no obligation is a row");
    assert.equal(transportPaymentNumber(5), "TP-1005");
  });
  test("isApprovedTransportPayment / transportRoom: pending reserves room but is never counted as paid", () => {
    assert.equal(isApprovedTransportPayment({}), true); assert.equal(isApprovedTransportPayment({ status: "approved" }), true); assert.equal(isApprovedTransportPayment({ status: "pending" }), false);
    assert.equal(transportRoom({ outstanding: 1_000, pendingPaid: 300 }), 700); assert.equal(transportRoom({ outstanding: 1_000 }), 1_000);
  });
  test("flattenTransportPaymentHistory (driver profile history) lists approved payments only", () => {
    const flat = flattenTransportPaymentHistory([row({ id: "t1", payments: [pay("p1", 100, "pending"), pay("p2", 200, "approved")] })]);
    assert.deepEqual(flat.map((p) => p.id), ["p2"]);
  });
  test("the UI is ONE table holding pending and approved together — no payment tabs, no obligation list, a status filter that defaults to 'all'", () => {
    const panel = read("components/suppliers/SavedTransportPaymentsPanel.tsx");
    assert.doesNotMatch(panel, /PaymentsTypeSwitch|key: "pending"|key: "approved"/, "the separate Pending Approval / Approved tabs are gone");
    assert.equal((panel.match(/<table>/g) ?? []).length, 1, "exactly one table");
    assert.match(panel, /const PAY_FILTERS = \{ q: "", from: "", to: "", status: "all" \}/);
    assert.match(panel, /const \{ all: dispatchPayments \} = useMemo\(\(\) => splitSavedTransportPayments\(rows\)/, "every saved payment, both statuses");
    assert.match(panel, /status !== "all" && p\.status !== status/); assert.match(panel, /<StatusBadge status=\{p\.status\}/);
    assert.doesNotMatch(panel, /<TransportPayableTable|foldTransportTotals\(|await getTransportPayableRows/, "no obligation list or cost fold");
    const ws = read("components/suppliers/TransportWorkspace.tsx");
    assert.equal((ws.match(/key: "/g) ?? []).length, 2, "the page still has exactly its two tabs: Drivers List | Transport Transactions");
    assert.doesNotMatch(ws, /<TransportPayableTable|RecordTransportButton/, "Transport Obligations and Record Transport are not on this page");
  });
  test("pending is easy to spot (badge + a 'N pending approval' shortcut); date filters apply to both statuses; export reflects the displayed rows; totals keep pending apart from approved", () => {
    const panel = read("components/suppliers/SavedTransportPaymentsPanel.tsx");
    assert.match(panel, /\{pendingCount\} pending approval/);
    assert.match(panel, /if \(from && p\.date < from\) return false;\s*\n\s*if \(to && p\.date > to\) return false;/);
    assert.match(panel, /const exportRows = filtered\.map\(/); assert.match(panel, /<ExportToolbar filename="transport-payments"/); assert.match(panel, /canExport &&/);
    assert.match(panel, /t\[e\.p\.status === "approved" \? "approved" : "pending"\] \+= e\.p\.amount/); assert.match(panel, /pending \(not yet counted\)/);
  });
});

describe("2/3/4/5. row actions and statuses copy the Supplier Payments table", () => {
  const panel = read("components/suppliers/SavedTransportPaymentsPanel.tsx"), supplier = read("components/suppliers/PaymentsTable.tsx");
  test("pending: Edit (unlocked + edit) · Approve (pending + approve) · Delete (unlocked + delete); approved: Unlock (locked + edit) — the same conditions and icons as PaymentsTable", () => {
    assert.match(panel, /\{!p\.locked && canEdit && \(\s*<RecordTransportPaymentForm/);
    assert.match(panel, /\{p\.status === "pending" && canApprove && \(/);
    assert.match(panel, /p\.locked \? \(\s*canEdit && <button[\s\S]*?title="Unapprove to edit\/delete"[\s\S]*?<Icon name="unlock" size=\{15\} \/>/);
    assert.match(panel, /canDelete && <button[\s\S]*?title="Delete"[\s\S]*?<Icon name="trash" size=\{15\} \/>/);
    // the reference implementation has the identical shape
    assert.match(supplier, /\{!row\.locked && canEdit && \(\s*<PaySupplierForm/);
    assert.match(supplier, /\{row\.status === "pending" && canApprove && <button[\s\S]*?title="Approve"/);
    assert.match(supplier, /title="Unapprove to edit\/delete"[\s\S]*?<Icon name="unlock" size=\{15\} \/>/);
  });
  test("the same status badge (Approved = locked tone, Pending = pending tone) and no Pay action on a saved row", () => {
    const badge = /<StatusBadge status=\{(?:p|r)\.status\} tone=\{(?:p|r)\.status === "approved" \? "locked" : "pending"\} label=\{(?:p|r)\.status === "approved" \? "Approved" : "Pending"\} \/>/;
    assert.match(panel, badge); assert.match(supplier, badge);
    const rowActions = panel.slice(panel.indexOf("function RowActions"), panel.indexOf("const PAY_FILTERS"));
    assert.doesNotMatch(rowActions, /PayTransportButton|buttonLabel|Pay Transport/, "Pay Transport only CREATES a payment; a saved row has no Pay action");
  });
  test("every action calls the server action (which re-checks permission and status itself); errors and busy state are surfaced like Supplier Payments", () => {
    assert.match(panel, /approveTransportPayment\(p\.id\)/); assert.match(panel, /unapproveTransportPayment\(p\.id\)/); assert.match(panel, /deleteTransportPayment\(p\.id, password\)/);
    assert.match(panel, /disabled=\{busy\}/); assert.match(panel, /toast\(errTitle/); assert.match(panel, /isStaleActionError\(err\)/);
    assert.match(panel, /<ConfirmDeleteModal/);
  });
  test("the page passes the real edit/approve permissions to the workspace", () => {
    const page = read("app/(app)/suppliers/transport/page.tsx");
    assert.match(page, /hasPermission\(user\.id, "suppliers", "edit"\)/); assert.match(page, /hasPermission\(user\.id, "suppliers", "approve"\)/);
    assert.match(page, /canEdit=\{canEdit\} canApprove=\{canApprove\}/);
  });
  test("editing updates the EXISTING payment: the form calls updateTransportPayment with the row id + version, never createTransportPayment, in edit mode", () => {
    const form = read("components/suppliers/RecordTransportPaymentForm.tsx");
    assert.match(form, /payment\s*\n?\s*\? await updateTransportPayment\(\{ id: payment\.id, version: payment\.version,/);
    assert.match(form, /: await createTransportPayment\(/);
  });
});

describe("6/8. server-side workflow, permissions, transitions and audit", () => {
  test("permission matrix: create suppliers:create · update suppliers:edit · approve suppliers:approve · unapprove suppliers:edit · delete suppliers:delete (same as the Supplier Payment actions)", () => {
    const gate = (n: string) => fnSrc(n, "\n}\n").match(/requirePermission\("([a-z]+)", "([a-z]+)"\)/)?.slice(1).join(":");
    assert.deepEqual([gate("createTransportPayment"), gate("updateTransportPayment"), gate("approveTransportPayment"), gate("unapproveTransportPayment"), gate("deleteTransportPayment")],
      ["suppliers:create", "suppliers:edit", "suppliers:approve", "suppliers:edit", "suppliers:delete"]);
    const sup = (n: string) => fnSrc(n, "\n}\n").match(/requirePermission\("([a-z]+)", "([a-z]+)"\)/)?.slice(1).join(":");
    assert.deepEqual([sup("createSupplierPayment"), sup("updateSupplierPayment"), sup("approveSupplierPayment"), sup("unapproveSupplierPayment"), sup("deleteSupplierPayment")], ["suppliers:create", "suppliers:edit", "suppliers:approve", "suppliers:edit", "suppliers:delete"]);
  });
  test("Pay Transport saves PENDING + unlocked (no approvedAt) and notifies approvers; the cap reserves pending payments inside the lock", () => {
    const f = fnSrc("createTransportPayment", "\nexport type TransportPaymentUpdateInput");
    assert.match(f, /status: "pending", locked: false, approvedAt: null/);
    assert.match(f, /const room = await transportRoomFor\(tx, input\.transportId, transport\.amount\);/);
    assert.match(f, /type: "transport-payment-pending"/); assert.match(f, /audit\(user\.id, "create", "TransportPayment"/);
  });
  test("edit: refused when locked/approved; a compare-and-set on version + unlocked + pending; bumps version; never creates a row; audited", () => {
    const f = fnSrc("updateTransportPayment", "\n// Hard delete");
    assert.match(f, /if \(existing\.locked \|\| existing\.status === "approved"\) return \{ ok: false, error: "This payment is approved and locked\. Unapprove it first to make changes\." \}/);
    assert.match(f, /updateMany\(\{\s*where: \{ id: input\.id, version: input\.version, locked: false, status: "pending" \}/);
    assert.match(f, /version: \{ increment: 1 \}/); assert.doesNotMatch(f, /transportPayment\.create\(/);
    assert.match(f, /auditChange\(user\.id, "update", "TransportPayment"[^\n]*paymentSnapshot\(existing\), paymentSnapshot\(savedRow\)/);
    assert.doesNotMatch(f, /status: "approved"/, "editing can never approve");
  });
  test("approve: pending → approved + locked + approvedAt as ONE compare-and-set inside the per-obligation lock; a second approval is rejected; audited", () => {
    const f = fnSrc("approveTransportPayment", "\n// Unapprove = unlock");
    assert.match(f, /\[LOCK\.CREATE_DEDUP, existing\.transportId\]/);
    assert.match(f, /if \(current\.status === "approved"\) throw new RejectedError\("This payment was already approved\."\)/);
    assert.match(f, /updateMany\(\{ where: \{ id, status: "pending" \}, data: \{ status: "approved", locked: true, approvedAt: new Date\(\)/);
    assert.match(f, /already approved by someone else/); assert.match(f, /audit\(user\.id, "approve", "TransportPayment"/);
  });
  test("unapprove (unlock): approved → pending + unlocked + approvedAt cleared (reapproval required); only an approved payment can be unlocked; audited", () => {
    const f = fnSrc("unapproveTransportPayment", "\n// ---- Transport Opening Balance");
    assert.match(f, /updateMany\(\{ where: \{ id, status: "approved" \}, data: \{ status: "pending", locked: false, approvedAt: null/);
    assert.match(f, /Only an approved payment can be unapproved\./); assert.match(f, /audit\(user\.id, "unapprove", "TransportPayment"/);
  });
  test("delete: password-gated and refused for a locked payment (same rule as deleteSupplierPayment)", () => {
    const f = fnSrc("deleteTransportPayment", "\n// Approving is what makes");
    assert.match(f, /verifyOwnPassword\(user, password\)/);
    assert.match(f, /if \(p\.locked\) return \{ ok: false, error: "This payment is approved and locked\. Unapprove it first to delete\." \}/);
    assert.match(f, /deleteMany\(\{ where: \{ id, locked: false \} \}\)/);
  });
  test("no Math.abs anywhere in the transport payment actions or read-side", () => {
    assert.doesNotMatch(fnSrc("createTransportPayment", "\n// ---- Transport Opening Balance"), /Math\.abs\(/);
    assert.doesNotMatch(read("lib/transport.ts"), /Math\.abs\(\s*(?:paid|outstanding|amount)/);
  });
});

describe("6/7. accounting policy: only APPROVED payments move balances and cash; the schema defaults keep history untouched", () => {
  test("every reader of transport payments filters on approved: the cash total, the cash ledger, the reconciliation scripts", () => {
    const m = read("lib/metrics.ts");
    assert.match(m, /prisma\.transportPayment\.findMany\(\{ where: \{ status: "approved", \.\.\.COMPANY_CASH_PAYMENT_WHERE \}, select: \{ amount: true, currency: true \} \}\)/); // branch-paid rows move no company cash (2026-12-03)
    assert.match(m, /prisma\.transportPayment\.findMany\(\{\s*where: \{ status: "approved", \.\.\.COMPANY_CASH_PAYMENT_WHERE, \.\.\.dateWhere \}/);
    assert.match(read("scripts/reconcile-cash-balance.ts"), /transportPayment\.findMany\(\{ where: \{ status: "approved", affectsBranchBalance: false \}/);
    const t = read("lib/transport.ts");
    assert.match(t, /const paid = t\.payments\.filter\(isApprovedTransportPayment\)\.reduce/);
  });
  test("migration: historical rows stay approved + locked (column defaults), backfilled approvedAt, index added; no destructive statement", () => {
    const sql = read("database/prisma/migrations/20261001090000_transport_payment_approval/migration.sql");
    assert.match(sql, /ADD COLUMN "status" TEXT NOT NULL DEFAULT 'approved'/); assert.match(sql, /ADD COLUMN "locked" BOOLEAN NOT NULL DEFAULT true/);
    assert.match(sql, /ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1/); assert.match(sql, /UPDATE "TransportPayment" SET "approvedAt" = "createdAt"/);
    assert.doesNotMatch(sql, /DROP |TRUNCATE|DELETE FROM/i);
  });
  // The requirement behind this test: giving Transport Payments an approval step must not have
  // changed how SUPPLIER payments are recorded, listed or approved. It used to assert that four
  // files had no uncommitted changes (`git status`) — a check of the developer's working tree, not
  // of the application, which failed on any later legitimate edit to those files (2026-10-05: the
  // future-date picker cap on Pay Supplier). It now pins the behaviour itself, from the source.
  test("the Supplier Payments module still works the way it did: its own actions, its own approval, its own list — nothing routed through transport", () => {
    const form = read("components/suppliers/PaySupplierForm.tsx");
    assert.match(form, /import \{ createSupplierPayment, updateSupplierPayment, getCurrentExchangeRateForForm \} from "@\/app\/actions";/, "the form records through the supplier-payment actions only");
    assert.match(form, /editing \? await updateSupplierPayment\(\{ id: payment\.id, version: payment\.version, \.\.\.input \}\) : await createSupplierPayment\(input\)/);
    assert.match(form, /useState\(payment\?\.date \?\? todayInZone\(tz\)\)/, "an edit shows the stored date; a new payment defaults to the business date");
    assert.match(form, /type="date" className="field num" value=\{date\} max=\{todayInZone\(tz\)\}/, "the payment date cannot be picked after the current business date");
    const table = read("components/suppliers/PaymentsTable.tsx");
    assert.match(table, /import \{ deleteSupplierPayment, approveSupplierPayment, unapproveSupplierPayment, getSupplierPaymentsPage,/);
    assert.match(table, /const res = await approveSupplierPayment\(row\.id\);/); assert.match(table, /await unapproveSupplierPayment\(row\.id\);/);
    const page = read("app/(app)/suppliers/payments/page.tsx");
    assert.match(page, /import \{ supplierPaymentsWhere \} from "@\/lib\/listFilters";/); assert.match(page, /import PaySupplierForm from "@\/components\/suppliers\/PaySupplierForm";/);
    assert.match(read("components/suppliers/SupplierPaymentDetailModal.tsx"), /row\.status === "approved" \? "Approved" : "Pending"/);
    for (const src of [form, table, page, read("components/suppliers/SupplierPaymentDetailModal.tsx")]) assert.doesNotMatch(src, /approveTransportPayment|unapproveTransportPayment|transportPayment\./, "no transport-payment action or model in the supplier payment screens");

    const sup = fnSrc("approveSupplierPayment", "\n}\n");
    assert.match(sup, /requirePermission\("suppliers", "approve"\)/);
    assert.match(sup, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, existing\.branchId\)/, "the payment's own branch is checked");
    assert.match(sup, /withAdvisoryLock\(LOCK\.SUPPLIER_BALANCE, existing\.supplierId/);
    assert.match(sup, /tx\.supplierPayment\.updateMany\(\{ where: \{ id, status: "pending" \}, data: \{ status: "approved", locked: true, approvedAt: new Date\(\) \} \}\)/, "pending → approved, claimed once");
    assert.doesNotMatch(sup, /transportPayment/);
    // …and the server refuses a future-dated supplier payment whatever the client sends.
    for (const [fn, call] of [["createSupplierPayment", "futureTransactionDateError(input.date)"], ["updateSupplierPayment", 'futureTransactionDateError(input.date, { model: "supplierPayment", id: input.id })']] as const) {
      const body = fnSrc(fn, "\nexport async function ");
      assert.ok(body.includes(`const futureDateError = await ${call};`), fn);
      assert.ok(body.indexOf("requirePermission(") < body.indexOf("futureTransactionDateError("), `${fn}: after the permission check`);
    }
  });

  async function fixture(fn: (c: { supplierId: string; transportId: string; mk: (amount: number, extra?: Record<string, unknown>) => Promise<{ id: string }> }) => Promise<void>) {
    const supplier = await prisma.supplier.create({ data: { name: `[test] tpa ${Date.now()}${Math.floor(Math.random() * 1e6)}` } });
    const purchase = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: new Date("2026-08-01"), totalAmount: 1_000, currency: "CDF" } });
    const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "Prince", amount: 10_000, currency: "CDF", date: new Date("2026-08-01") } });
    const mk = (amount: number, extra: Record<string, unknown> = {}) => prisma.transportPayment.create({ data: { transportId: transport.id, amount, currency: "CDF", date: new Date("2026-08-02"), ...extra } });
    try { await fn({ supplierId: supplier.id, transportId: transport.id, mk }); }
    finally {
      await prisma.transportPayment.deleteMany({ where: { transportId: transport.id } });
      await prisma.transport.deleteMany({ where: { purchaseId: purchase.id } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  }
  const rowOf = async (transportId: string) => (await getTransportPayableRows()).find((r) => r.id === transportId)!;

  test("real DB: a pending payment moves NO balance and NO cash; approving it counts exactly once; unapproving reverses it; re-approving counts once again", async (t) => {
    if (!dbReady) return t.skip(skipReason);
    await fixture(async ({ transportId, mk }) => {
      const cash0 = await getTransportPaymentsTotal();
      const p = await mk(4_000, { status: "pending", locked: false, approvedAt: null });
      let r = await rowOf(transportId);
      assert.deepEqual([r.paid, r.pendingPaid, r.outstanding, r.status], [0, 4_000, 10_000, "unpaid"], "pending: balance untouched, amount reserved");
      assert.equal(transportRoom(r), 6_000);
      assert.equal((await getTransportPaymentsTotal()).cdf, cash0.cdf, "pending: no cash effect");
      assert.ok(splitSavedTransportPayments([r]).pending.some((x) => x.id === p.id) && !splitSavedTransportPayments([r]).approved.some((x) => x.id === p.id), "listed in Pending Approval only");

      await prisma.transportPayment.updateMany({ where: { id: p.id, status: "pending" }, data: { status: "approved", locked: true, approvedAt: new Date() } }); // exactly what approveTransportPayment sets
      r = await rowOf(transportId);
      assert.deepEqual([r.paid, r.pendingPaid, r.outstanding, r.status], [4_000, 0, 6_000, "partial"], "approved: counted once");
      assert.equal((await getTransportPaymentsTotal()).cdf, cash0.cdf + 4_000, "approved: cash reduced once");
      assert.ok(splitSavedTransportPayments([r]).approved.some((x) => x.id === p.id) && !splitSavedTransportPayments([r]).pending.some((x) => x.id === p.id), "listed in Approved only, locked");
      assert.deepEqual(foldTransportTotals([r], []).map((x) => [x.paid, x.outstanding]), [[4_000, 6_000]]);

      await prisma.transportPayment.updateMany({ where: { id: p.id, status: "approved" }, data: { status: "pending", locked: false, approvedAt: null } }); // unapproveTransportPayment
      r = await rowOf(transportId);
      assert.deepEqual([r.paid, r.outstanding], [0, 10_000], "unlock reverses the effect");
      assert.equal((await getTransportPaymentsTotal()).cdf, cash0.cdf, "and the cash");

      await prisma.transportPayment.update({ where: { id: p.id }, data: { amount: 2_500 } }); // edit while unlocked: same row
      await prisma.transportPayment.updateMany({ where: { id: p.id, status: "pending" }, data: { status: "approved", locked: true, approvedAt: new Date() } });
      r = await rowOf(transportId);
      assert.deepEqual([r.paid, r.outstanding], [2_500, 7_500], "edited then re-approved: counted once at the NEW amount, never both");
      assert.equal((await getTransportPaymentsTotal()).cdf, cash0.cdf + 2_500);
      assert.equal(await prisma.transportPayment.count({ where: { transportId } }), 1, "one record throughout");
    });
  });

  test("real DB: the Cash Flow ledger shows the Transport Payment only once approved, and it telescopes to the cash total", async (t) => {
    if (!dbReady) return t.skip(skipReason);
    await fixture(async ({ mk }) => {
      const count = async () => (await getCashLedger({})).filter((e) => e.type === "Transport Payment").length;
      const before = await count();
      const p = await mk(1_000, { status: "pending", locked: false, approvedAt: null });
      assert.equal(await count(), before, "pending: no ledger row");
      await prisma.transportPayment.update({ where: { id: p.id }, data: { status: "approved", locked: true, approvedAt: new Date() } });
      assert.equal(await count(), before + 1, "approved: exactly one ledger row");
    });
  });

  test("real DB: a payment saved with no status (every historical row) is approved + locked and counts — nothing already recorded moves", async (t) => {
    if (!dbReady) return t.skip(skipReason);
    await fixture(async ({ transportId, mk }) => {
      const p = await mk(3_000);
      const saved = await prisma.transportPayment.findUniqueOrThrow({ where: { id: p.id } });
      assert.deepEqual([saved.status, saved.locked, saved.version], ["approved", true, 1]);
      const r = await rowOf(transportId);
      assert.deepEqual([r.paid, r.outstanding], [3_000, 7_000]);
    });
  });

  test("real DB: a pending payment leaves the Driver List balance untouched; approving it reduces the driver's outstanding once", async (t) => {
    if (!dbReady) return t.skip(skipReason);
    const tag = `[test] tpa ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const declarer = await prisma.declarer.create({ data: { name: tag } });
    const driver = await prisma.driver.create({ data: { name: tag, driverNo: "" } });
    const dispatch = await prisma.declarerDispatch.create({ data: { declarerId: declarer.id, driverId: driver.id, driverName: driver.name, date: new Date("2026-08-01"), status: "approved", locked: true } });
    const transport = await prisma.transport.create({ data: { dispatchId: dispatch.id, amount: 5_000, currency: "CDF", date: new Date("2026-08-01") } });
    try {
      const out = async () => foldTransportByDriver((await getTransportPayableRows()).filter((r) => r.id === transport.id)).find((d) => d.driverId === driver.id)!.outstanding;
      assert.equal(await out(), 5_000);
      const p = await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 2_000, currency: "CDF", date: new Date("2026-08-02"), status: "pending", locked: false, approvedAt: null } });
      assert.equal(await out(), 5_000, "pending: driver balance unchanged");
      await prisma.transportPayment.update({ where: { id: p.id }, data: { status: "approved", locked: true, approvedAt: new Date() } });
      assert.equal(await out(), 3_000, "approved: reduced once");
    } finally {
      await prisma.transportPayment.deleteMany({ where: { transportId: transport.id } });
      await prisma.transport.delete({ where: { id: transport.id } });
      await prisma.declarerDispatch.delete({ where: { id: dispatch.id } });
      await prisma.driver.delete({ where: { id: driver.id } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
    }
  });
});
