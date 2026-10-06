// 2026-10-02 "Complete Branch Manager mobile UI, workflow & integration redesign".
// The phone mockup: navy header ("Faraj OS / Branch Manager", avatar), fixed four-item bottom nav,
// Dashboard = title · branch · business date · welcome → four solid action tiles (2-col on a phone)
// → Current Balance CDF / USD as two cards; Branch Expenses with a search field and a card list on
// a phone; Expense Categories with "New Category" only behind the real permission; Branch Reports
// with Full/Summary → CDF/USD → dates → Generate and a sideways-scrolling (never column-hiding)
// ledger. Everything below is either a source/CSS pin of that layout or a real-database check of
// the one new query (expense search), scoped to the manager's own branch.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { roleDefaultMap } from "../lib/permissionTypes";
import { getBranchExpenseRecords } from "../lib/branchExpenseRecords";
import { parseBusinessDate } from "../lib/businessDate";
import { BRANCH_MANAGER_ACTIONS } from "../components/branch-manager/BranchQuickActions";

const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const code = (f: string) => read(f).split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
const css = () => read("app/globals.css");
// The ≤640px block of the Branch Manager rules, then the redesign section appended after it.
const m640 = () => { const c = css(); return c.slice(c.indexOf("@media (max-width:640px){\n  .bm-desktop-only")); };
const redesign = () => { const c = css(); return c.slice(c.indexOf("Branch Manager mobile UI redesign (2026-10-02)")); };

describe("1. shell — navy Branch Manager header, four-item bottom nav, route loading state", () => {
  test("Topbar paints navy and shows 'Faraj OS / <role>' only for the branch_manager role, from the server-rendered session", () => {
    const tb = read("components/layout/Topbar.tsx");
    assert.match(tb, /const branchManager = roleKey === "branch_manager";/);
    assert.match(tb, /<header className=\{branchManager \? "topbar topbar-bm" : "topbar"\}>/);
    assert.match(tb, /<span className="topbar-brand-sub">\{branchManager \? role : companyName\}<\/span>/);
    assert.match(read("app/(app)/layout.tsx"), /<Topbar userName=\{user\.name\} role=\{user\.roleRef\.name\} roleKey=\{user\.roleRef\?\.key\}/, "the role comes from the session user, never the client");
    const r = redesign();
    assert.match(r, /\.topbar-bm\{--bm-navy:#0F2540;--bm-navy-2:#15304F;background:var\(--bm-navy\)/);
    assert.match(css(), /\.sidebar-bm\{--bm-navy:#0F2540;--bm-navy-2:#15304F/, "header and drawer share the same navy");
    assert.match(r, /\.topbar-bm \.search-results,\.topbar-bm \.notif-panel,\.topbar-bm \.fai-modal,\.topbar-bm \.overlay\{color:var\(--text\)\}/, "pop-ups inside the header keep readable text");
    assert.doesNotMatch(tb, /topbar-bm.*(admin|general_admin)/, "no other role gets the navy header");
  });
  test("bottom nav: exactly Dashboard / Expense / Report / My Branch for the Branch Manager — the 'More' tab is Admin-only; Settings/Logout stay in the hamburger drawer", () => {
    const mbn = read("components/layout/MobileBottomNav.tsx");
    assert.match(mbn, /\{roleKey !== "branch_manager" && <label htmlFor="mobile-nav" className="mbn-item" aria-label="More">/);
    assert.match(mbn, /const items = roleKey === "branch_manager" \? BRANCH_MANAGER_ITEMS : ITEMS;/);
    assert.match(read("components/layout/Topbar.tsx"), /<label htmlFor="mobile-nav" className="mobile-nav-btn"/, "the hamburger still opens the drawer with Settings / Logout");
    const c = css();
    assert.match(c, /\.app:has\(\.content input:focus, \.content textarea:focus, \.content select:focus\) \.mobile-bottom-nav\{display:none\}/, "the nav steps away from a focused field");
    assert.match(c, /padding:12px 12px calc\(var\(--mobile-bottomnav-h\) \+ env\(safe-area-inset-bottom\) \+ 16px\)/, "content is padded above the fixed nav — nothing ends up behind it");
    assert.match(c, /\.modal-ws \.modal-foot \.btn\{min-height:44px\}/, "workspace form footers (Save / Make Payment) keep 44px targets");
  });
  test("every /branch-manager/* route shows a skeleton while its page resolves permissions and the branch", () => {
    const l = read("app/(app)/branch-manager/loading.tsx");
    assert.match(l, /export default function Loading\(\)/); assert.match(l, /className="bm-page" aria-busy="true"/); assert.match(l, /bm-qa-grid/);
  });
});

describe("2. dashboard — header, action tiles, balance cards, remaining KPIs", () => {
  const page = () => read("app/(app)/branch-manager/dashboard/page.tsx");
  test("header: title, server-resolved branch name, business date in the configured timezone, welcome line", () => {
    const p = page();
    assert.match(p, /<h1 className="bm-head-title">Dashboard<\/h1>/);
    assert.match(p, /<div className="bm-head-branch"><Icon name="building" size=\{14\} \/> \{data\.branch\.name\}/);
    assert.match(p, /\{formatLocalDateLabel\(tz\)\}/); assert.match(p, /Business Date · <LiveClock tz=\{tz\} \/>/);
    assert.match(p, /\{getGreeting\(tz\)\}, \{firstName\(userName\)\}/);
    assert.match(p, /getConfiguredTimezone\(\)/, "the configured business timezone, not the server's");
    assert.doesNotMatch(p, /BranchHero/, "the decorative hero left the dashboard (My Branch keeps it)");
    assert.doesNotMatch(p, /bm-greet/);
  });
  test("order on the page: actions → balance cards → KPI row → activity/performance → transactions; still 6 error boundaries", () => {
    const p = page();
    const at = (s: string) => { const i = p.indexOf(s); assert.ok(i > 0, s); return i; };
    assert.ok(at("<BranchQuickActions") < at("<BranchBalanceCards") && at("<BranchBalanceCards") < at("<BranchKpiRow") && at("<BranchKpiRow") < at("<LatestActivityPanel") && at("<LatestActivityPanel") < at("<BranchRecentTransactions"));
    assert.equal((p.match(/<WidgetErrorBoundary>/g) ?? []).length, 6);
    assert.match(p, /className="bm-balance-row">\{\[0, 1\]\.map/, "skeleton mirrors the two balance cards");
  });
  test("four action tiles — icon, title, one-line description — each a ?new=1 link into the existing workflow; 4 across on desktop, 2 across on a phone, one colour per workflow", () => {
    assert.deepEqual(BRANCH_MANAGER_ACTIONS.map((a) => [a.label, a.href, a.icon, a.tone]), [
      ["Receive Goods", "/branch-manager/receive-goods?new=1", "box", "info"],
      ["Make Payment", "/branch-manager/payments?new=1", "coins", "good"],
      ["Goods Settlement", "/branch-manager/goods-settlement?new=1", "check", "warn"],
      ["Branch Expense", "/branch-manager/expense?new=1", "file", "purple"],
    ]);
    for (const a of BRANCH_MANAGER_ACTIONS) assert.ok(a.sub.length > 0 && a.sub.length <= 40, `${a.label} has a short description`);
    const qa = code("components/branch-manager/BranchQuickActions.tsx");
    assert.match(qa, /<nav className="bm-qa-grid" aria-label="Branch actions">/);
    assert.match(qa, /<span className="bm-qa-ico"><Icon name=\{t\.icon\}/); assert.match(qa, /<span className="bm-qa-title">\{t\.label\}<\/span>/); assert.match(qa, /<span className="bm-qa-sub">\{t\.sub\}/);
    assert.match(qa, /filter\(\(t\) => !t\.needsCreate \|\| branchCreate\)/, "tiles behind branches:create stay hidden without it (presentation only — the actions re-check)");
    const c = css();
    assert.match(c, /\.bm-qa-grid\{display:grid;grid-template-columns:repeat\(4,1fr\);gap:12px\}/);
    assert.match(m640(), /\.bm-qa-grid\{grid-template-columns:1fr 1fr;gap:10px\}/);
    assert.doesNotMatch(c.slice(c.indexOf("@media (max-width:360px)")), /\.bm-qa-grid\{grid-template-columns:1fr\}/, "still two across on the narrowest phones");
    for (const tone of ["info", "good", "warn", "purple"]) assert.match(c, new RegExp(`\\.bm-qa\\.tone-${tone}\\{background:linear-gradient`), tone);
    assert.match(c, /\.bm-qa\{[^}]*min-width:0/, "tiles shrink inside the grid instead of overflowing the page");
    assert.match(c, /\.bm-qa:active,\.bm-chip:active,\.mini-btn:active\{transform:scale\(\.97\)/, "pressed feedback on touch");
  });
  test("balance cards: CDF and USD as two separate cards from the loader's canonical kpis — signed as stored, no Math.abs, no second query", () => {
    const b = code("components/branch-manager/BranchBalanceCards.tsx");
    assert.match(b, /<BalanceCard currency="CDF" value=\{kpis\.data\.balanceCdf\} \/>/); assert.match(b, /<BalanceCard currency="USD" value=\{kpis\.data\.balanceUsd\} \/>/);
    assert.match(b, /Current Balance \(\{currency\}\)/); assert.match(b, /\{money\(value, currency\)\}/);
    assert.doesNotMatch(b, /Math\.abs|prisma|fetch\(|"use client"/);
    assert.match(b, /if \(!kpis\.ok\) return <div className="bm-balance-row"><WidgetError \/><\/div>;/, "a failed section shows the retry notice, never a fabricated 0");
    assert.match(b, /if \(n > 0\) return "Branch owes Head Office";[\s\S]*if \(n < 0\) return "Head Office owes branch";/, "sign meaning follows lib/accountSigns.ts (branch positive = owes Faraj)");
    assert.match(read("lib/accountSigns.ts"), /CUSTOMER and BRANCH — POSITIVE = the entity OWES Faraj/);
    assert.match(read("app/(app)/branch-manager/my-branch/page.tsx"), /<BranchBalanceCards kpis=\{data\.kpis\} \/>/, "My Branch shows the same two cards");
    const r = redesign();
    assert.match(r, /\.bm-balance-row\{display:grid;grid-template-columns:1fr 1fr;gap:12px\}/);
    assert.match(r, /\.bm-balance\.is-neg \.bm-balance-val\{color:var\(--crit\)\}/, "a negative balance reads red — the sign is shown, not stripped");
    assert.match(r, /@media \(max-width:360px\)\{\.bm-balance-row\{grid-template-columns:1fr\}\}/);
    assert.match(r, /\.bm-balance-val\{[^}]*overflow-wrap:anywhere/, "a large CDF figure wraps instead of overflowing the card");
    assert.match(read("lib/branchManagerDashboard.ts"), /balanceCdf: b\?\.balanceCdf \?\? 0, balanceUsd: b\?\.balanceUsd \?\? 0/, "loader untouched — still the canonical goods-balance fold");
  });
});

describe("3. Branch Expenses — search, filters, mobile list; Categories gated on the real permission", () => {
  test("the Expense page has New Expense, an Expense Category button, a search field and the Date | Expense Category | Amount table (cards on a phone)", () => {
    const p = read("app/(app)/branch-manager/expense/page.tsx");
    assert.match(p, /<BranchExpenseForm categories=/); assert.match(p, /href="\/branch-manager\/expense\/categories" className="btn">.*Manage Categories/);
    assert.match(p, /<input type="search" name="q" className="field" placeholder="Search expenses…" defaultValue=\{q\} \/>/);
    assert.match(p, /const q = \(sp\.q \?\? ""\)\.trim\(\)\.slice\(0, 100\);/);
    assert.match(p, /getBranchExpenseRecords\(branch\.id, \{ from: from \|\| undefined, to: to \|\| undefined, q: q \|\| undefined, categoryId: categoryId \|\| undefined \}\)/, "always the server-resolved branch; q/from/to/categoryId are the only URL inputs");
    assert.match(p, /<form method="get" className="card bm-filters bm-expense-filters" role="search">/, "a plain GET form — the filter is the URL");
    const t = read("components/branch-manager/BranchExpenseTable.tsx");
    assert.match(t, /<th>Date<\/th><th>Expense Category<\/th><th className="num">Amount<\/th><th>Description<\/th><th className="num">Actions<\/th>/);
    assert.match(t, /className="card table-wrap bm-desktop-only"/); assert.match(t, /<div className="bm-exp-cards">/);
    for (const f of ["bm-exp-card-cat", "bm-exp-card-date", "bm-exp-card-amt"]) assert.match(t, new RegExp(f), `${f}: every card carries all three fields`);
    assert.match(t, /title="No expenses match"/); assert.match(t, /title="No branch expenses recorded"/);
    assert.match(css(), /\.bm-exp-cards\{display:none\}/); assert.match(m640(), /\.bm-exp-cards\{display:flex;flex-direction:column;gap:8px\}/);
    assert.match(m640(), /\.bm-expense-filters \.bm-filters-actions \.btn\{flex:1;justify-content:center;min-height:44px\}/);
  });
  test("getBranchExpenseRecords: q is a case-insensitive match on category name or notes only — never on amounts", () => {
    const lib = code("lib/branchExpenseRecords.ts");
    assert.match(lib, /OR: \[\{ categoryName: \{ contains: q, mode: "insensitive" \} \}, \{ notes: \{ contains: q, mode: "insensitive" \} \}\]/);
    assert.match(lib, /const q = range\?\.q\?\.trim\(\)\.slice\(0, 100\) \?\? "";/);
    assert.doesNotMatch(lib, /amount: \{ (contains|equals)/);
  });
  test("Expense Categories (2026-10-02): the branch's OWN list — manager component behind branches:create, never the company-wide ExpenseCategory list or its form", () => {
    const p = read("app/(app)/branch-manager/expense/categories/page.tsx");
    assert.match(p, /getBranchExpenseCategories\(branch\.id, \{ includeArchived: true \}\)/); assert.match(p, /hasPermission\(user\.id, "branches", "create"\)/);
    assert.match(p, /<BranchCategoryManager categories=\{categories\} canManage=\{canManage\} \/>/);
    assert.doesNotMatch(code("app/(app)/branch-manager/expense/categories/page.tsx"), /NewCategoryForm|getExpenseCategories|expenseCategory|finance\/expenses/);
    const bm = roleDefaultMap("branch_manager")["expense-management"];
    assert.equal(bm?.view, true); assert.equal(!!bm?.create, false); assert.equal(!!bm?.edit, false);
    const pt = read("lib/permissionTypes.ts"); const block = pt.slice(pt.indexOf("branch_manager: {"), pt.indexOf("accountant: {"));
    assert.match(block, /"expense-management": \["view"\],/, "no permission was broadened"); assert.match(block, /"branches": \["view", "create"\],/);
  });
});

describe("4. Branch Reports — Full/Summary, CDF/USD, dates, Generate; the ledger scrolls, never hides a column", () => {
  test("the page wraps the existing StatementWorkspace (locked to the branch) in .bm-stmt and re-orders its own controls by CSS only", () => {
    const p = code("app/(app)/branch-manager/reports/page.tsx");
    assert.match(p, /<div className="bm-stmt">\s*<StatementWorkspace/); assert.match(p, /initialKind="branch" initialEntityId=\{branch\.id\} autoGenerate lockEntity/);
    assert.match(p, /<nav className="bm-chips" aria-label="Branch history"/);
    const ws = read("components/reports/StatementWorkspace.tsx");
    for (const f of ["view", "currency", "date"]) assert.match(ws, new RegExp(`<div className="statement-field" data-field="${f}">`), f);
    assert.match(ws, /className="btn btn-primary statement-generate" disabled=\{loading\} onClick=\{generate\}/);
    assert.match(ws, /STATEMENT_VIEWS\.map/); assert.match(ws, /\(\["CDF", "USD"\] as const\)\.map/);
    const r = redesign();
    assert.match(r, /\.bm-stmt \.statement-field\[data-field="view"\]\{order:1\}/); assert.match(r, /\.bm-stmt \.statement-field\[data-field="currency"\]\{order:2\}/);
    assert.match(r, /\.bm-stmt \.statement-field\[data-field="date"\]\{order:3\}/); assert.match(r, /\.bm-stmt \.statement-generate\{order:5\}/);
    assert.match(r, /\.statement-generate\{align-self:flex-start\}/, "Admin keeps the button where it was");
    assert.match(r, /\.bm-stmt \.statement-generate\{align-self:stretch;justify-content:center;min-height:44px\}/);
  });
  test("the statement table keeps every financial column: fixed column floor + its own sideways scroll; no CSS hides a ledger th/td", () => {
    const c = css();
    assert.match(c, /table\.statement-ledger-table\{table-layout:fixed;min-width:1260px\}/);
    assert.match(c, /^\.table-wrap\{overflow-x:auto\}/m);
    assert.match(read("components/reports/StatementLedger.tsx"), /<div className="table-wrap">\s*<table className="statement-ledger-table">/);
    assert.doesNotMatch(c, /statement-ledger-table (th|td)[^{]*\{[^}]*display:none/);
    assert.match(redesign(), /\.bm-stmt \.statement-doc \.table-wrap\{padding:0 10px\}/);
  });
});

describe("5. UX states and double-submit guards on every Branch Manager form", () => {
  test("each form disables its submit while saving, shows validation/server errors, and the pages carry empty / permission / no-branch states", () => {
    for (const f of ["components/branch-manager/BranchExpenseForm.tsx", "components/branches/accounts/RecordBranchPaymentForm.tsx", "components/branches/accounts/RecordBranchGoodsSettlementForm.tsx", "components/branches/accounts/RecordBranchDispatchForm.tsx"]) {
      assert.match(read(f), /disabled=\{saving(?: \|\| !!stockIssue)?\}/, `${f} blocks a second submit`);
    }
    assert.match(read("components/branch-manager/BranchExpenseForm.tsx"), /\{error && <p role="alert"/);
    for (const p of ["expense", "expense/categories", "payments", "goods-settlement", "receive-goods", "reports"]) {
      const src = read(`app/(app)/branch-manager/${p}/page.tsx`);
      assert.match(src, /if \(!allowed\) return <AccessDenied/, `${p}: permission state`); assert.match(src, /if \(!branch\) return <NoBranchAssigned \/>;/, `${p}: no-branch state`);
    }
  });
});

// ---- real database: the expense search is scoped to the caller's branch ------------------------
let dbAvailable = false, expenseTable = false, skipReason = "database not reachable";
// Letters only (no digits): the "amounts are not searched" check below searches for "50", which
// must never be able to match the fixture tag inside a category name by coincidence.
const tag = `[test] bmmr ${`${Date.now()}${Math.floor(Math.random() * 1e6)}`.replace(/\d/g, (d) => String.fromCharCode(97 + Number(d)))}`;
let fx: { mine: string; other: string; cats: string[] } | null = null;
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  expenseTable = (await prisma.$queryRaw<{ c: string }[]>`SELECT table_name AS c FROM information_schema.tables WHERE table_name = 'BranchExpenseRecord'`).length === 1;
  if (!expenseTable) { skipReason = "BranchExpenseRecord table not applied locally"; return; }
  const mine = await prisma.branch.create({ data: { name: `${tag} mine`, type: "branch" } });
  const other = await prisma.branch.create({ data: { name: `${tag} other`, type: "branch" } });
  const fuel = await prisma.branchExpenseCategory.create({ data: { branchId: mine.id, name: `${tag} Fuel`, nameKey: `${tag} fuel`.toLowerCase() } });
  const salary = await prisma.branchExpenseCategory.create({ data: { branchId: mine.id, name: `${tag} Salary`, nameKey: `${tag} salary`.toLowerCase() } });
  const otherFuel = await prisma.branchExpenseCategory.create({ data: { branchId: other.id, name: `${tag} Fuel`, nameKey: `${tag} fuel`.toLowerCase() } });
  await prisma.branchExpenseRecord.createMany({ data: [
    { branchId: mine.id, date: parseBusinessDate("2026-09-10"), branchCategoryId: fuel.id, categoryName: fuel.name, amount: 50, currency: "USD", notes: "Generator diesel" },
    { branchId: mine.id, date: parseBusinessDate("2026-09-12"), branchCategoryId: salary.id, categoryName: salary.name, amount: 120000, currency: "CDF", notes: "" },
    { branchId: other.id, date: parseBusinessDate("2026-09-11"), branchCategoryId: otherFuel.id, categoryName: otherFuel.name, amount: 80, currency: "USD", notes: "diesel for the other branch" },
  ] });
  fx = { mine: mine.id, other: other.id, cats: [fuel.id, salary.id, otherFuel.id] };
});
after(async () => {
  if (fx) {
    await prisma.branchExpenseRecord.deleteMany({ where: { branchId: { in: [fx.mine, fx.other] } } });
    await prisma.branchExpenseCategory.deleteMany({ where: { id: { in: fx.cats } } });
    await prisma.branch.deleteMany({ where: { id: { in: [fx.mine, fx.other] } } });
  }
  await prisma.$disconnect();
});
describe("6. expense search (real database)", () => {
  test("q matches the category name or the notes, case-insensitively, within the given branch only; no q = every record of that branch", async (t) => {
    if (!dbAvailable || !expenseTable || !fx) return t.skip(skipReason);
    const names = async (q?: string, range?: { from?: string; to?: string }) => (await getBranchExpenseRecords(fx!.mine, { ...range, q })).map((r) => [r.categoryName.replace(`${tag} `, ""), r.amount]);
    assert.deepEqual(await names(), [["Salary", 120000], ["Fuel", 50]], "newest first, own branch only");
    assert.deepEqual(await names("FUEL"), [["Fuel", 50]], "category name, case-insensitive");
    assert.deepEqual(await names("diesel"), [["Fuel", 50]], "notes — and never the other branch's 'diesel' row");
    assert.deepEqual(await names("50"), [], "amounts are not searched");
    assert.deepEqual(await names("   "), [["Salary", 120000], ["Fuel", 50]], "blank search = no filter");
    assert.deepEqual(await names("fuel", { from: "2026-09-11", to: "2026-09-30" }), [], "search composes with the date range");
    assert.deepEqual((await getBranchExpenseRecords(fx.other, { q: "diesel" })).map((r) => r.amount), [80]);
  });
});
