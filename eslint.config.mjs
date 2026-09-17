import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// ---- Date/Time protection (2026-09-16, "Permanent Date/Time Protection") ----
// See docs/DATE_TIME_ARCHITECTURE.md for the full policy this enforces. Short version: a real
// event timestamp (createdAt/approvedAt/generatedAt/...) must always be displayed through
// lib/timezone.ts's formatLocalDate/formatLocalTime/formatLocalDateTime, resolved in the
// configured business timezone — never through the executing process's own default timezone
// (bare toLocaleDateString/toLocaleTimeString/toLocaleString/Intl.DateTimeFormat), and a business
// date (BranchGoodsDispatch.date, reportDate, etc.) must never be pushed through a UTC
// conversion (toISOString().slice/.split) just to reformat it.
//
// Deliberately NOT restricting bare `.toLocaleString()` — that method also exists on Number
// (heavily used throughout this codebase for thousands-separator formatting, e.g. lib/format.ts's
// own fmt(), app/actions.ts's audit-log detail strings) and a property-name-only ESLint selector
// can't tell a Date receiver from a Number receiver without full type information. The
// timestamp-specific methods (toLocaleDateString/toLocaleTimeString, Date-only) and the
// toISOString-chaining pattern below are both precise with zero false positives, so those are the
// two rules an ESLint error can safely own; `.toLocaleString()` alone and any other Date-vs-Number
// ambiguity is instead the codebase scanner's job (npm run audit:datetime, scripts/dateTimeAudit.ts).
const DATE_TIME_RULES = {
  "no-restricted-imports": ["error", {
    paths: [
      {
        name: "@/lib/format", importNames: ["fmtTime"],
        message: "fmtTime() is permanently deprecated (implicit-timezone bug — see its own @deprecated comment). Use formatLocalTime()/formatLocalDate()/formatLocalDateTime() from lib/timezone.ts instead. See docs/DATE_TIME_ARCHITECTURE.md.",
      },
      {
        name: "./format", importNames: ["fmtTime"],
        message: "fmtTime() is permanently deprecated (implicit-timezone bug — see its own @deprecated comment). Use formatLocalTime()/formatLocalDate()/formatLocalDateTime() from lib/timezone.ts instead. See docs/DATE_TIME_ARCHITECTURE.md.",
      },
    ],
  }],
  "no-restricted-syntax": [
    "error",
    {
      selector: "CallExpression[callee.property.name='toLocaleDateString']",
      message: "Do not call .toLocaleDateString() directly on a Date for display — it resolves in whatever timezone the executing process happens to use. Use formatLocalDate()/formatLocalDateTime() from lib/timezone.ts for a real event timestamp, or fmtDate()/fmtDateInput() from lib/format.ts for a business date. See docs/DATE_TIME_ARCHITECTURE.md.",
    },
    {
      selector: "CallExpression[callee.property.name='toLocaleTimeString']",
      message: "Do not call .toLocaleTimeString() directly on a Date for display — use formatLocalTime()/formatLocalDateTime() from lib/timezone.ts. See docs/DATE_TIME_ARCHITECTURE.md.",
    },
    {
      selector: "CallExpression[callee.object.callee.property.name='toISOString']",
      message: "Do not extract a date piece by chaining onto .toISOString() (e.g. .slice(0,10), .split(\"T\")[0]) — that parses/reformats through UTC and can shift the calendar day for a business date. Use fmtDateInput() (lib/format.ts) for a business date, or formatLocalDateStamp()/formatLocalDate() (lib/timezone.ts) for a business-timezone 'today'. A bare `.toISOString()` with nothing chained onto it (API transport, logging) is fine and not flagged.",
    },
    {
      selector: "NewExpression[callee.object.name='Intl'][callee.property.name='DateTimeFormat']",
      message: "Do not construct `new Intl.DateTimeFormat(...)` directly — every Intl.DateTimeFormat call must live inside lib/timezone.ts, the one official timezone utility (see docs/DATE_TIME_ARCHITECTURE.md). Add a new exported function there instead of inlining one here.",
    },
    // 2026-09-16 "Permanent Date/Time Architecture — Zero Recurrence" — the actual root cause of
    // the production business-date bug: `new Date(x + "T00:00:00")` / `"T23:59:59"`. A bare
    // "YYYY-MM-DD" string alone parses as UTC midnight (spec-guaranteed); appending a zone-less
    // time suffix switches parsing to the server's AMBIENT PROCESS-LOCAL time instead — the same
    // input can silently resolve to a different stored instant depending on which timezone
    // happens to be running the process. This selector only matches the exact-8-character literal
    // ("T00:00:00"/"T23:59:59" with nothing else, no trailing "Z") so a deliberately UTC-suffixed
    // literal like "T00:00:00Z" (lib/aiAnalytics.ts's own reviewed exception) never trips it. The
    // template-literal form (`` new Date(`${d}T${t}:00`) ``) isn't reliably expressible as a single
    // ESLint AST selector without real false-positive risk — that variant is instead covered by
    // scripts/dateTimeAudit.ts (npm run audit:datetime), which is regex-based and already proven
    // (via a deliberate probe) to catch it correctly.
    {
      selector: "NewExpression[callee.name='Date'] > BinaryExpression[operator='+'] > Literal[value=/^T\\d{2}:\\d{2}:\\d{2}$/]",
      message: "A zone-less \"T00:00:00\"/\"T23:59:59\" suffix appended to a date string parses as the server's AMBIENT PROCESS-LOCAL time, not UTC — this shifted business dates in production. Business date: parseBusinessDate()/endOfBusinessDate() (lib/businessDate.ts). System-timestamp range filter by a date-picker: startOfDayInZone()/endOfDayInZone() (lib/timezone.ts). See docs/DATE_TIME_ARCHITECTURE.md.",
    },
  ],
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),

  // Date/time protection — applies everywhere except lib/timezone.ts (the one file allowed to
  // construct Intl.DateTimeFormat, since that's its entire job) and lib/format.ts (fmtTime's own
  // deprecated-but-kept implementation body still calls toLocaleTimeString once, by necessity).
  {
    files: ["**/*.{ts,tsx}"],
    ignores: ["lib/timezone.ts", "lib/format.ts"],
    rules: DATE_TIME_RULES,
  },
  // lib/format.ts still gets the fmtTime-import restriction — toLocaleDateString/
  // toLocaleTimeString/toISOString-chaining are exempted, for fmtTime's own body. As of
  // 2026-09-16 ("Trace One Wrong Date Against Audit Log") it also needs one genuine, reviewed
  // Intl.DateTimeFormat construction site of its own — todayInZone() — because lib/timezone.ts
  // (the one official timezone utility, per the message below) cannot be imported into CLIENT
  // components at all: it transitively imports getSettings (lib/settings.ts) -> Prisma Client
  // (lib/db.ts), which is Node-only and cannot be bundled for the browser. lib/format.ts is the
  // one file every affected client form already safely imports, so todayInZone() lives there,
  // reusing the exact same Intl.DateTimeFormat technique lib/timezone.ts's own
  // civilDateInZone/formatLocalDateStamp use server-side — never a second, diverging
  // implementation of "what day is it in this timezone."
  {
    files: ["lib/format.ts"],
    rules: {
      "no-restricted-imports": DATE_TIME_RULES["no-restricted-imports"],
    },
  },
  // lib/aiAnalytics.ts — reviewed, deliberate exception: its trend-bucket keys/labels are
  // intentionally pinned to UTC (not the business timezone) so the grouping key and its
  // re-parsed label always agree with each other — see that file's own comment. Converting these
  // to the business timezone would introduce a NEW inconsistency (key and label disagreeing),
  // not fix one. Every other date/time protection rule still applies to this file.
  {
    files: ["lib/aiAnalytics.ts"],
    rules: {
      "no-restricted-imports": DATE_TIME_RULES["no-restricted-imports"],
      "no-restricted-syntax": [
        "error",
        { selector: "NewExpression[callee.object.name='Intl'][callee.property.name='DateTimeFormat']", message: DATE_TIME_RULES["no-restricted-syntax"][3].message },
      ],
    },
  },
  // Report-period / chart-axis LABEL generators — pre-existing, reviewed uses of
  // toLocaleDateString tied to lib/metrics.ts's own deliberately server-local startOfToday()
  // (Daily Reports/branch metrics were explicitly scoped OUT of the CAT-timezone fix in an
  // earlier ticket; see that function's own comment). These are period labels ("September 2026",
  // a chart's weekday tick), not event-timestamp displays — changing only the label without also
  // changing the underlying server-local range math they describe would make the label and the
  // actual filtered data disagree, a new bug. Left alone deliberately; every other date/time rule
  // (Intl.DateTimeFormat, toISOString-chaining, fmtTime) still applies to these files.
  {
    files: ["lib/metrics.ts", "lib/reports.ts", "lib/todaySummary.ts", "lib/aiPeriod.ts", "app/(app)/finance/page.tsx"],
    rules: {
      "no-restricted-imports": DATE_TIME_RULES["no-restricted-imports"],
      "no-restricted-syntax": [
        "error",
        { selector: "CallExpression[callee.object.callee.property.name='toISOString']", message: DATE_TIME_RULES["no-restricted-syntax"][2].message },
        { selector: "NewExpression[callee.object.name='Intl'][callee.property.name='DateTimeFormat']", message: DATE_TIME_RULES["no-restricted-syntax"][3].message },
      ],
    },
  },
]);

export default eslintConfig;
