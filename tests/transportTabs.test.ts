// Regression tests for the Transport page two-tab redesign (2026-09-22): ONE content area switched
// by two card-style tabs — Transport Obligations (default) | Transport Payments — never two stacked
// tables, never a second query, never a duplicated record or total.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { nextTabIndex } from "../components/suppliers/PaymentsTypeSwitch";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).replace(/^\s*\/\/.*$/gm, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

describe("the tab strip — a real, keyboard-accessible switcher with Transport Obligations as the default", () => {
  const ws = read("components/suppliers/TransportWorkspace.tsx");

  test("Obligations is the default; exactly two tabs, in order, each with an icon, title and subtitle", () => {
    assert.match(ws, /useState<TabKey>\("obligations"\)/);
    const obligations = ws.indexOf('key: "obligations", label: "Transport Obligations"'), payments = ws.indexOf('key: "payments", label: "Transport Payments"');
    assert.ok(obligations > 0 && payments > obligations, "Obligations first, Payments second");
    assert.match(ws, /sub: "Transport costs that create amounts owed to transporters", icon: "truck"/);
    assert.match(ws, /sub: "Payments made against existing transport obligations", icon: "coins"/);
  });

  test("ARIA tab pattern: tablist, tab with aria-selected/aria-controls/roving tabindex, tabpanel labelled by its tab; every tab is type=button", () => {
    assert.match(ws, /role="tablist" aria-label="Transport views"/);
    assert.match(ws, /type="button" role="tab"/);
    assert.match(ws, /aria-selected=\{tab === t\.key\} aria-controls=\{`transport-panel-\$\{t\.key\}`\}/);
    assert.match(ws, /tabIndex=\{tab === t\.key \? 0 : -1\}/);
    assert.match(ws, /role="tabpanel" id=\{`transport-panel-\$\{tab\}`\} aria-labelledby=\{`transport-tab-\$\{tab\}`\}/);
  });

  test("active tab = brand fill via the `.on` class; keyboard uses the SAME nextTabIndex rule the Supplier/Branch tab strips use", () => {
    assert.match(ws, /className=\{`transport-tab\$\{tab === t\.key \? " on" : ""\}`\}/);
    assert.match(ws, /import \{ nextTabIndex \} from "\.\/PaymentsTypeSwitch";/);
    assert.match(ws, /const next = nextTabIndex\(index, TABS\.length, e\.key\);/);
    assert.equal(nextTabIndex(0, 2, "ArrowRight"), 1); assert.equal(nextTabIndex(1, 2, "ArrowRight"), 0); assert.equal(nextTabIndex(0, 2, "ArrowLeft"), 1);
    const css = read("app/globals.css");
    assert.match(css, /\.transport-tab\.on\{background:var\(--brand\);color:#fff\}/);
    assert.match(css, /\.transport-tab\{[^}]*transition:background \.18s ease,color \.18s ease\}/, "smooth, subtle transition");
    assert.match(css, /@media \(max-width:640px\)\{\.transport-tabs\{grid-template-columns:1fr\}/, "responsive: stacks on a phone");
  });

  test("CONDITIONAL rendering: only the active panel exists — the Obligations table disappears completely when Payments is active, and the two are never stacked", () => {
    assert.match(ws, /\{tab === "obligations"\n\s+\? <TransportPayableTable rows=\{rows\} openingBalances=\{openingBalances\} sources=\{sources\} canCreate=\{canCreate\} canDelete=\{canDelete\} canExport=\{canExport\} tz=\{tz\} \/>\n\s+: <TransportPaymentsPanel rows=\{rows\} canDelete=\{canDelete\} canExport=\{canExport\} \/>\}/);
    assert.doesNotMatch(ws, /hidden=\{/, "not CSS-hidden");
    assert.equal((ws.match(/<TransportPayableTable /g) ?? []).length, 1);
    assert.equal((ws.match(/<TransportPaymentsPanel /g) ?? []).length, 1);
    const obligations = code("components/suppliers/TransportPayableTable.tsx");
    assert.doesNotMatch(obligations, /TransportPaymentsPanel|TransportPaymentHistorySection|flattenTransportPaymentHistory/, "the Obligations tab no longer embeds the payments list beneath itself");
  });
});

describe("ONE source of truth across the two tabs", () => {
  test("both panels are handed the SAME `rows`; the Payments tab is those obligations' own linked payments flattened — no query of its own, no second record", () => {
    const payments = code("components/suppliers/TransportPaymentsPanel.tsx");
    assert.match(payments, /const payments = useMemo\(\(\) => flattenTransportPaymentHistory\(rows\), \[rows\]\);/);
    assert.doesNotMatch(payments, /prisma|getTransportPayable|fetch\(/, "renders only what it was given");
    assert.match(payments, /transportNumber\(p\.transportSeq\)/, "each payment names the exact obligation it belongs to (TR-…)");
    assert.match(payments, /p\.originalAmount/); assert.match(payments, /p\.outstandingAfter/);
  });

  test("the Payments tab's own summary is Total Payments (per currency) + Payment Count over the filtered list — never a re-sum of obligations", () => {
    const payments = code("components/suppliers/TransportPaymentsPanel.tsx");
    assert.match(payments, /Total Payments/); assert.match(payments, /Payment Count/);
    assert.match(payments, /m\.set\(c, \(m\.get\(c\) \?\? 0\) \+ p\.amount\)/);
    assert.doesNotMatch(payments, /foldTransportTotals|openingBalance/, "the opening balance never appears on the Payments tab (it is not a payment)");
  });

  test("Pay Transport names the obligation (TR-…), shows Original Cost / Already Paid / Outstanding, and a payment then shows up on the Payments tab through the same rows", () => {
    const form = read("components/suppliers/RecordTransportPaymentForm.tsx");
    assert.match(form, /<span className="rl">Transport obligation<\/span><span className="rv" style=\{\{ fontFamily: "var\(--mono\)" \}\}>\{transportNumber\(transportSeq\)\}<\/span>/);
    assert.match(form, /Transport cost/); assert.match(form, /Already paid/); assert.match(form, /Remaining outstanding/);
    assert.match(form, /router\.refresh\(\)/, "after a payment the page re-reads the one row set, so the new payment is on the Payments tab immediately");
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
    assert.match(read("components/suppliers/TransportPayableTable.tsx"), /\{canCreate && <RecordTransportButton sources=\{sources\} tz=\{tz\} \/>\}/, "gated by suppliers:create, like the per-row truck icon");
  });
});
