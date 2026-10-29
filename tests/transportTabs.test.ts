// Regression tests for the Transport page tabs (2026-09-22 two-tab redesign; 2026-09-25 redesign to
// the Payments page's segmented switch — Drivers List (default) | Transport Transactions |
// Transport Payments): ONE content area, never stacked tables, never a second query, never a
// duplicated record or total.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { nextTabIndex } from "../components/suppliers/PaymentsTypeSwitch";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).replace(/^\s*\/\/.*$/gm, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

describe("the tab strip — the Payments page's segmented switch, Drivers List as the default (2026-09-25 redesign)", () => {
  const ws = read("components/suppliers/TransportWorkspace.tsx");
  const sw = read("components/suppliers/PaymentsTypeSwitch.tsx");

  test("exactly the same PaymentsTypeSwitch the Payments page uses; exactly two tabs — Drivers List (default) then Transport Transactions; each with an icon", () => {
    assert.match(ws, /import PaymentsTypeSwitch from "\.\/PaymentsTypeSwitch";/);
    assert.match(ws, /<PaymentsTypeSwitch\n\s+idPrefix="transport" label="Transport views" variant="brand" unmountInactive/);
    const drivers = ws.indexOf('key: "drivers", label: "Drivers List"'), tx = ws.indexOf('key: "transactions", label: "Transport Transactions"');
    assert.ok(drivers > 0 && tx > drivers, "Drivers List first (the default), then Transport Transactions");
    assert.equal((ws.match(/key: "/g) ?? []).length, 2, "exactly two tabs");
    assert.match(ws, /icon: <Icon name="user" size=\{16\} \/>/); assert.match(ws, /icon: <Icon name="truck" size=\{16\} \/>/);
    assert.match(sw, /const \[tab, setTab\] = useState\(tabs\[0\]\?\.key\);/, "the first tab is the default");
    assert.match(read("app/(app)/suppliers/payments/page.tsx"), /<PaymentsTypeSwitch/, "the Payments page uses the same component");
  });

  test("ARIA tab pattern (inherited from PaymentsTypeSwitch): tablist, tab with aria-selected/aria-controls/roving tabindex, tabpanel labelled by its tab; every tab is type=button", () => {
    assert.match(sw, /role="tablist" aria-label=\{label\}/);
    assert.match(sw, /type="button" role="tab"/);
    assert.match(sw, /aria-selected=\{tab === t\.key\} aria-controls=\{`\$\{idPrefix\}-panel-\$\{t\.key\}`\}/);
    assert.match(sw, /tabIndex=\{tab === t\.key \? 0 : -1\}/);
    assert.match(sw, /role="tabpanel" id=\{`\$\{idPrefix\}-panel-\$\{t\.key\}`\} aria-labelledby=\{`\$\{idPrefix\}-tab-\$\{t\.key\}`\}/);
  });

  test("active tab = brand fill via the `.on` class on the .seg-brand variant; keyboard uses the SAME nextTabIndex rule the Supplier/Branch tab strips use", () => {
    assert.match(sw, /className=\{variant === "brand" \? "seg seg-brand" : "seg"\}/);
    assert.match(sw, /className=\{tab === t\.key \? "on" : ""\}/);
    assert.match(sw, /const next = nextTabIndex\(index, tabs\.length, e\.key\);/);
    assert.equal(nextTabIndex(0, 2, "ArrowRight"), 1); assert.equal(nextTabIndex(1, 2, "ArrowRight"), 0); assert.equal(nextTabIndex(0, 2, "ArrowLeft"), 1);
    const css = read("app/globals.css");
    assert.match(css, /\.seg\.seg-brand button\.on\{background:var\(--brand\);color:#fff;box-shadow:none\}/);
    assert.match(css, /\.seg\.seg-brand button\{[^}]*transition:background \.18s ease,color \.18s ease\}/, "smooth, subtle transition");
    assert.match(css, /\.seg\.seg-brand\{[^}]*overflow-x:auto/, "responsive: the strip scrolls sideways on a phone instead of overflowing the page");
    assert.match(css, /\.seg button\.on\{background:var\(--surface\);color:var\(--text\);box-shadow:var\(--shadow\)\}/, "the default .seg (Payments page) is untouched");
  });

  test("CONDITIONAL rendering: only the active panel exists (unmountInactive) — the two panels are never stacked; each is rendered exactly once", () => {
    assert.match(sw, /\(unmountInactive && tab !== t\.key\) \? null :/);
    assert.equal((ws.match(/<DriversListPanel /g) ?? []).length, 1);
    assert.equal((ws.match(/<SavedTransportPaymentsPanel /g) ?? []).length, 1, "2026-10-01: the Transactions tab is the ONE saved-payment table");
    assert.doesNotMatch(ws, /<TransportPayableTable /, "2026-10-01: the Transport Obligations list is no longer on this page");
    assert.doesNotMatch(ws, /<TransportPaymentsPanel|import TransportPaymentsPanel|<TransportByDriver|import TransportByDriver/, "exactly two tabs — no separate Transport Payments tab, no Transport by Driver section");
    assert.equal((ws.match(/key: "/g) ?? []).length, 2, "still exactly two tabs; the saved-payment lists live INSIDE Transport Transactions (2026-10-01)");
    assert.ok(!fs.existsSync(path.join(__dirname, "../components/suppliers/TransportPaymentsPanel.tsx")), "the payments panel is gone, not merely unmounted");
    const obligations = code("components/suppliers/TransportPayableTable.tsx");
    assert.doesNotMatch(obligations, /TransportPaymentsPanel|TransportPaymentHistorySection|flattenTransportPaymentHistory|TransportByDriver|foldTransportByDriver/, "the Transactions tab embeds neither a payments list nor a drivers list");
    assert.match(obligations, /<h3 style=\{\{ fontSize: 17, fontWeight: 700, margin: 0 \}\}>Transport Obligations<\/h3>/);
    assert.match(obligations, /Separate from the payments above/);
    assert.match(obligations, /placeholder="Search driver, dispatch, transport…"/);
    assert.match(code("components/suppliers/SavedTransportPaymentsPanel.tsx"), /<PayTransportButton drivers=\{drivers\} rows=\{rows\} otherPayments=\{otherPayments\} tz=\{tz\} \/>/, "+ Pay Transport at the top right of the saved-payments header (2026-10-01: moved from the obligations list)");
    assert.match(obligations, /<th>Dispatch \/ Transport<\/th>/); assert.match(obligations, /<th>Source Status<\/th>/);
    assert.doesNotMatch(obligations, /<th>Approval<\/th>/, "renamed 2026-09-26: Transport has no approval lifecycle of its own — never label the source dispatch's status as if it were Transport's");
    assert.match(obligations, /\{transportRoom\(r\) > 0 && \(\n\s+<RecordTransportPaymentForm /, "a fully paid obligation stays in the ledger; only its Pay button goes");
  });
});

describe("Drivers List tab — every Managed Driver, Outstanding folded per driver/currency from the SAME rows", () => {
  const panel = code("components/suppliers/DriversListPanel.tsx");
  test("header + subtitle, search, + Add Driver (existing DriverForm, inventory:edit), columns Driver · Driver No. · Outstanding · Status · Actions (View → /inventory/drivers/[id], Edit → existing DriverForm), display-only pagination", () => {
    assert.match(panel, /<h3 style=\{\{ fontSize: 17, fontWeight: 700, margin: 0 \}\}>Drivers List<\/h3>/);
    assert.doesNotMatch(panel, /Manage drivers and their transport balances/, "2026-10-19 UI text cleanup: the heading alone");
    assert.match(panel, /placeholder="Search driver, driver no…"/);
    assert.match(panel, /\{canManageDrivers && <DriverForm \/>\}/, "+ Add Driver is the existing form, permission-gated");
    assert.match(panel, /<thead><tr>\{h\("Driver", "name"\)\}\{h\("Driver No\.", "driverNo"\)\}\{h\("Outstanding", "outstanding", "num"\)\}\{h\("Status", "status"\)\}<th>Actions<\/th><\/tr><\/thead>/);
    assert.match(panel, /<Link href=\{`\/inventory\/drivers\/\$\{r\.id\}`\} className="btn"><Icon name="eye" className="ico" size=\{14\} \/>View<\/Link>/);
    assert.match(panel, /\{canManageDrivers && <DriverForm driver=\{r\} trigger=/);
    // 2026-09-26: opening balance is now per-driver, but it is EDITED in the Driver Edit form and
    // only RESULTS in this table's Outstanding — never its own column, currency selector, export
    // or jobs column here.
    assert.match(panel, /applyDriverOpeningBalance\(/, "Outstanding already includes the driver's own opening balance");
    assert.doesNotMatch(panel, /<th>Opening Balance<\/th>|All Currencies|ExportToolbar|Jobs/, "kept simple: no separate opening-balance column, no currency selector, no export, no jobs column");
    assert.match(panel, /Showing \{win\.from\} to \{win\.to\} of \{sorted\.length\} driver/);
    assert.doesNotMatch(panel, /prisma|getTransportPayable|getDrivers|fetch\(/, "renders only what the page hands it — no query of its own");
    assert.match(panel, /foldTransportByDriver\(/, "the canonical per-driver fold");
    assert.doesNotMatch(panel, /Math\.abs\(/);
  });
  test("page.tsx: one driver query (getDrivers(), no transport read) beside the ONE getTransportPayableRows — no second transport query; Add/Edit Driver gated on inventory:edit", () => {
    const page = read("app/(app)/suppliers/transport/page.tsx");
    assert.match(page, /getDrivers\(\),/); assert.doesNotMatch(page, /withTransport/);
    assert.equal((page.match(/getTransportPayableRows\(\)/g) ?? []).length, 1);
    assert.match(page, /hasPermission\(user\.id, "inventory", "edit"\),/);
    assert.match(page, /<TransportWorkspace rows=\{rows\} drivers=\{drivers\} otherPayments=\{otherPayments\} openingBalances=\{openingBalances\} sources=\{sources\} canCreate=\{canCreate\} canEdit=\{canEdit\} canApprove=\{canApprove\} canDelete=\{canDelete\} canExport=\{canExport\} canManageDrivers=\{canManageDrivers\} tz=\{tz\} \/>/);
  });
});

describe("Pay Transport — page-level and row-level open the SAME payment workflow", () => {
  test("+ Pay Transport: driver → Current Outstanding (per currency) → obligation → amount, through the SAME createTransportPayment + transportPaymentAmountError; Record Payment is the green button", () => {
    const btn = code("components/suppliers/PayTransportButton.tsx");
    assert.match(btn, /import \{ createTransportPayment, createDriverPayment \} from "@\/app\/actions";/);
    assert.match(btn, /createTransportPayment\(\{ transportId: obligation!\.id, amount: amountNum, currency, date, method,/);
    assert.match(btn, /transportPaymentAmountError\(amountNum, transportRoom\(obligation!\)\)/);
    assert.match(btn, /foldTransportByDriver\(rows\)/, "Current Outstanding is the canonical per-driver fold");
    assert.match(btn, /<label className="field-label">Driver \*<\/label>/); assert.match(btn, /Current Outstanding/); assert.match(btn, /Amount to Pay \*/); assert.match(btn, /Record Payment/);
    assert.match(btn, /obligation\?\.currency === "USD" \? "USD" : "CDF"\) as "CDF" \| "USD"/, "a dispatch obligation's currency is its own, never a free choice (only an \"Other\" payment, which has no obligation, lets the user pick CDF/USD — 2026-10-29)");
    assert.doesNotMatch(btn, /prisma|transportPayment\.create|Math\.abs\(/);
    const row = code("components/suppliers/RecordTransportPaymentForm.tsx");
    assert.match(row, /createTransportPayment\(\{ transportId, amount: amountNum, currency, date, method,/, "row-level Pay Transport: the same action");
  });
});

describe("ONE source of truth across the two tabs", () => {
  test("both panels are handed the SAME `rows`; a transaction's payments are its own linked payments (View → TransportDetailModal, server-gated) — no second record", () => {
    const ws = read("components/suppliers/TransportWorkspace.tsx");
    assert.match(ws, /<DriversListPanel drivers=\{drivers\} rows=\{rows\}/); assert.match(ws, /<SavedTransportPaymentsPanel rows=\{rows\} drivers=\{drivers\}/);
    const modal = code("components/suppliers/TransportDetailModal.tsx");
    assert.match(modal, /getTransportDetailAction\(transportId\)/);
    assert.match(modal, /PAYMENTS \(\{detail\.payments\.length\}\)/);
    assert.match(modal, /deleteTransportPayment\(deleting\.id, password\)/, "deleting a payment: the same password-gated action, from the transaction's own detail");
    assert.match(modal, /\{canDelete && <td>/);
    assert.match(modal, /<span className="rl">Source Status<\/span>/, "renamed 2026-09-26: the source's real status, or an explicit 'no approval step' — never labelled as Transport's own approval");
    assert.doesNotMatch(modal, /prisma|fetch\(/, "renders only what the action returns");
  });

  test("Pay Transport names the obligation (TR-…), shows Original Cost / Already Paid / Outstanding, and the page re-reads the one row set afterwards", () => {
    const form = read("components/suppliers/RecordTransportPaymentForm.tsx");
    assert.match(form, /<span className="rl">Transport obligation<\/span><span className="rv" style=\{\{ fontFamily: "var\(--mono\)" \}\}>\{transportNumber\(transportSeq\)\}<\/span>/);
    assert.match(form, /Transport cost/); assert.match(form, /Already paid/); assert.match(form, /Remaining outstanding/);
    assert.match(form, /router\.refresh\(\)/, "after a payment the page re-reads the one row set, so Drivers List and Transactions both update");
  });
});

describe("+ Record Transport on the page — a second entry point, never a second creation path", () => {
  test("calls the exact same createTransport action with exactly one of purchaseId/dispatchId; the picker reads getTransportSourceOptions (non-voided purchases + dispatches)", () => {
    const btn = code("components/suppliers/RecordTransportButton.tsx");
    assert.match(btn, /import \{ createTransport \} from "@\/app\/actions";/);
    assert.match(btn, /purchaseId: kind === "purchase" \? sourceId : undefined, dispatchId: kind === "dispatch" \? sourceId : undefined,/);
    assert.doesNotMatch(btn, /prisma|transport\.create/);
    const lib = code("lib/transport.ts");
    const start = lib.indexOf("export async function getTransportSourceOptions(");
    const fn = lib.slice(start, lib.indexOf("\n}\n", start));
    assert.match(fn, /where: \{ voidedAt: null \}/, "a voided purchase can never receive a new Transport");
    assert.match(fn, /prisma\.declarerDispatch\.findMany/);
    const page = read("app/(app)/suppliers/transport/page.tsx");
    assert.match(page, /getTransportSourceOptions\(\)/);
    assert.match(read("components/suppliers/TransportPayableTable.tsx"), /\{canCreate && <div[^>]*><RecordTransportButton sources=\{sources\} tz=\{tz\} \/><\/div>\}/, "gated by suppliers:create, like the per-row truck icon");
    assert.match(read("components/suppliers/SavedTransportPaymentsPanel.tsx"), /\{canCreate && <PayTransportButton drivers=\{drivers\} rows=\{rows\} otherPayments=\{otherPayments\} tz=\{tz\} \/>\}/, "Pay Transport moved to the saved-payments header, same gate");
  });
});
