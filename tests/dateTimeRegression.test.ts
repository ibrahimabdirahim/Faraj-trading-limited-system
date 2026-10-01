// Permanent regression coverage for the modules the 2026-09-16 Date/Time Consistency Audit and
// the follow-up "Permanent Date/Time Protection" ticket fixed (see docs/DATE_TIME_ARCHITECTURE.md).
// These are static source-file assertions, not runtime/browser tests — there's no test-runner
// integration with a live Next.js server in this environment, so the protection here is a
// regression trip-wire: if a banned pattern is reintroduced into one of these specific files, this
// test fails immediately, in CI, before it ever reaches a real screen. Each module is checked for
// BOTH halves of the policy: (a) it contains none of the banned unsafe patterns, and (b) where it
// genuinely displays a system event timestamp, it actually imports the correct lib/timezone.ts
// function to do it.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

function read(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

// The exact patterns docs/DATE_TIME_ARCHITECTURE.md and eslint.config.mjs both ban for a genuine
// event-timestamp DISPLAY. Deliberately not checking for `.toLocaleString(` alone here (same
// reasoning as the ESLint config: also legitimate Number.prototype.toLocaleString formatting,
// can't distinguish by source text alone without a type checker).
function assertNoUnsafePatterns(relPath: string) {
  const src = read(relPath);
  assert.ok(!/\bfmtTime\(/.test(src), `${relPath}: must not call the deprecated fmtTime()`);
  assert.ok(!/\.toLocaleDateString\(/.test(src), `${relPath}: must not call .toLocaleDateString() directly`);
  assert.ok(!/\.toLocaleTimeString\(/.test(src), `${relPath}: must not call .toLocaleTimeString() directly`);
  assert.ok(!/\.toISOString\(\)\s*\.\s*(slice|split|substring)\(/.test(src), `${relPath}: must not extract a date piece by chaining onto .toISOString()`);
  assert.ok(!/new\s+Intl\.DateTimeFormat/.test(src), `${relPath}: must not construct Intl.DateTimeFormat directly — that belongs only in lib/timezone.ts`);
}

function assertUsesTimezoneUtility(relPath: string) {
  const src = read(relPath);
  assert.ok(
    /from ["']@?\/?(\.\.?\/)*lib\/timezone["']/.test(src),
    `${relPath}: displays a real event timestamp, so it must import from lib/timezone.ts`,
  );
}

describe("Module regression — Audit Log", () => {
  test("AuditLogTable uses lib/timezone.ts and no unsafe pattern", () => {
    assertNoUnsafePatterns("components/audit/AuditLogTable.tsx");
    assertUsesTimezoneUtility("components/audit/AuditLogTable.tsx");
  });
});

describe("Module regression — Goods Dispatched (list + detail)", () => {
  // The specific screen the original bug report was about. `date` here is
  // BranchGoodsDispatch.date, a business date — correctly read via fmtDateInput, never
  // timezone-converted. This module must stay free of every unsafe pattern (it never needs
  // lib/timezone.ts at all, since it shows no event timestamp today).
  test("the dispatch list page reads the business date safely", () => {
    const src = read("app/(app)/branches/accounts/dispatch/page.tsx");
    assert.ok(src.includes("fmtDateInput(d.date)"), "must map BranchGoodsDispatch.date through fmtDateInput, not an instant formatter");
    assertNoUnsafePatterns("app/(app)/branches/accounts/dispatch/page.tsx");
  });
  test("the dispatch table and detail modal carry no unsafe pattern", () => {
    assertNoUnsafePatterns("components/branches/accounts/BranchDispatchesTable.tsx");
    assertNoUnsafePatterns("components/branches/accounts/BranchDispatchDetailModal.tsx");
  });
});

describe("Module regression — Payments (Branch / Supplier / Customer / Declarer) and Purchases", () => {
  const files = [
    "components/branches/accounts/BranchPaymentDetailModal.tsx",
    "components/suppliers/SupplierPaymentDetailModal.tsx",
    "components/customers/CustomerPaymentDetailModal.tsx",
    "components/suppliers/DeclarerPaymentDetailModal.tsx",
    "components/suppliers/PurchasesTable.tsx",
  ];
  for (const f of files) {
    test(`${f} carries no unsafe date/time pattern`, () => assertNoUnsafePatterns(f));
  }
});

describe("Module regression — Expenses", () => {
  test("expense detail page uses lib/timezone.ts for Created/Approved, no unsafe pattern", () => {
    assertNoUnsafePatterns("app/(app)/finance/expenses/[id]/page.tsx");
    assertUsesTimezoneUtility("app/(app)/finance/expenses/[id]/page.tsx");
  });
  test("expense categories table uses lib/timezone.ts for Created, no unsafe pattern", () => {
    assertNoUnsafePatterns("components/expenses/CategoriesTable.tsx");
    assertUsesTimezoneUtility("components/expenses/CategoriesTable.tsx");
  });
});

describe("Module regression — Daily Reports", () => {
  test("the daily reports list page carries no unsafe pattern", () => {
    assertNoUnsafePatterns("app/(app)/reports-daily/page.tsx");
  });
});

describe("Module regression — Cash Flow", () => {
  test("Dashboard Cash Flow panel and Reports Center Cash Flow panel carry no unsafe pattern", () => {
    assertNoUnsafePatterns("components/dashboard/DashboardCashFlowPanel.tsx");
    assertNoUnsafePatterns("components/reports/CashFlowPanel.tsx");
  });
});

describe("Module regression — General Report", () => {
  test("ManagementDashboard (Faraj General Report) renders no date of its own (2026-10-01 simplification) and has no unsafe pattern; the generated date stays on the Reports page via lib/timezone.ts", () => {
    assertNoUnsafePatterns("components/reports/ManagementDashboard.tsx");
    const src = fs.readFileSync(path.join(__dirname, "../components/reports/ManagementDashboard.tsx"), "utf8");
    assert.doesNotMatch(src, /generatedAt\b(?!: Date)|new Date\(|toLocale|fmtDate\(/, "the card itself formats no instant at all");
    assertUsesTimezoneUtility("app/(app)/reports/page.tsx");
  });
});

describe("Module regression — Statements", () => {
  test("StatementHeader/StatementLedger use lib/timezone.ts for Generated, no unsafe pattern", () => {
    for (const f of ["components/reports/StatementHeader.tsx", "components/reports/StatementLedger.tsx"]) {
      assertNoUnsafePatterns(f);
    }
    assertUsesTimezoneUtility("components/reports/StatementHeader.tsx");
  });
});

describe("Module regression — Recent Activity", () => {
  test("RecentActivityPanel uses lib/timezone.ts, no unsafe pattern", () => {
    assertNoUnsafePatterns("components/dashboard/RecentActivityPanel.tsx");
    assertUsesTimezoneUtility("components/dashboard/RecentActivityPanel.tsx");
  });
});

describe("Module regression — Dashboard", () => {
  test("the Dashboard page and Workspace fallback carry no unsafe pattern", () => {
    assertNoUnsafePatterns("app/(app)/dashboard/page.tsx");
    assertNoUnsafePatterns("components/workspace/Workspace.tsx");
    assertUsesTimezoneUtility("components/workspace/Workspace.tsx");
  });
});

describe("Module regression — PDF / Excel / CSV / Print exports", () => {
  const files = [
    "app/api/reports/[type]/pdf/route.ts",
    "app/api/reports/[type]/excel/route.ts",
    "app/api/reports/[type]/csv/route.ts",
    "app/print/[type]/page.tsx",
    "app/print/expense/[id]/page.tsx",
    "app/print/declarer-dispatch/[id]/page.tsx",
    "components/reports/ReportDocument.tsx",
    "components/reports/ReportPreview.tsx",
  ];
  for (const f of files) {
    test(`${f} carries no unsafe pattern`, () => assertNoUnsafePatterns(f));
  }
  test("the PDF/Excel/Print/Preview document renderers all use lib/timezone.ts for Generated", () => {
    for (const f of ["app/api/reports/[type]/pdf/route.ts", "app/api/reports/[type]/excel/route.ts", "components/reports/ReportDocument.tsx", "components/reports/ReportPreview.tsx"]) {
      assertUsesTimezoneUtility(f);
    }
  });
});

describe("fmtTime — zero production callers (permanent deprecation)", () => {
  test("no file outside lib/format.ts's own deprecated implementation calls fmtTime(", () => {
    function walk(dir: string, out: string[] = []): string[] {
      for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name.startsWith(".") || entry.name === ".next") continue;
        const rel = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(rel, out);
        else if (/\.(ts|tsx)$/.test(entry.name)) out.push(rel);
      }
      return out;
    }
    const offenders: string[] = [];
    for (const dir of ["app", "components", "lib"]) {
      for (const rel of walk(dir)) {
        if (rel === path.join("lib", "format.ts")) continue; // fmtTime's own deprecated body
        const src = read(rel);
        if (/\bfmtTime\(/.test(src)) offenders.push(rel);
      }
    }
    assert.deepEqual(offenders, [], `Found fmtTime() callers outside lib/format.ts: ${offenders.join(", ")}`);
  });
});
