// Permanent, repeatable date/time codebase scanner (2026-09-16 "Permanent Date/Time Protection").
// Read-only — never modifies a file. Run with: npm run audit:datetime
//
// Reports every occurrence of a pattern that's dangerous for a genuine event-timestamp DISPLAY
// (see docs/DATE_TIME_ARCHITECTURE.md), classified as FILE / LINE / PATTERN / REASON /
// RECOMMENDED FIX. This does NOT auto-fix anything — a human still decides whether a given hit is
// a real bug or a reviewed, documented exception (this script prints known exceptions separately,
// it doesn't hide them).
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const SCAN_DIRS = ["app", "components", "lib", "scripts"];
const SKIP_DIR_NAMES = new Set(["node_modules", ".next", ".git"]);

// Files/patterns this audit already reviewed and deliberately does NOT flag as a bug — see
// docs/DATE_TIME_ARCHITECTURE.md's own "Patterns that are always wrong... Legitimate exceptions"
// section and eslint.config.mjs's matching `ignores` blocks. Kept here too so the scanner's own
// report explains itself instead of silently agreeing with the lint config.
const KNOWN_EXCEPTIONS: Record<string, string> = {
  "lib/timezone.ts": "The one official timezone utility — every Intl.DateTimeFormat call in the app is supposed to live here.",
  "lib/format.ts": "fmtTime()'s own deprecated-but-kept implementation body (zero production callers — see the regression test); and todayInZone()'s own Intl.DateTimeFormat construction (2026-09-16 'Trace One Wrong Date Against Audit Log') — the one client-bundle-safe place a second construction site is genuinely necessary, since lib/timezone.ts transitively imports Prisma and cannot be imported into client components at all. See that function's own comment.",
  "lib/businessDate.ts": "THE canonical business-date utility itself — parseBusinessDate's own UTC-anchored construction (Date.UTC(), UTC getters) is the safe replacement every other file is supposed to call instead of inlining its own.",
  "lib/aiAnalytics.ts": "Trend-bucket keys/labels are deliberately pinned to UTC so the grouping key and its label always agree — see that file's own comment.",
  "lib/metrics.ts": "Report-period/chart-axis labels tied to this file's own deliberately server-local startOfToday() (Daily Reports/branch metrics were explicitly scoped out of the CAT-timezone fix in an earlier ticket).",
  "lib/reports.ts": "Same reason as lib/metrics.ts — period labels, not event-timestamp displays.",
  "lib/todaySummary.ts": "Same reason — a period label built from resolveDateRange's own server-local 'today'.",
  "lib/aiPeriod.ts": "Same reason — period labels for the FarajAI period-parsing helpers.",
  "app/(app)/finance/page.tsx": "Chart weekday tick labels / month-comparison header, tied to the same server-local period convention.",
  "components/tasksGoals/CreateTaskWizard.tsx": "A live, client-side, non-authoritative PREVIEW of a suggested reminder date/time offset — whatever the user actually submits is re-parsed authoritatively server-side via parseZonedDateTime (see createTask/updateTask, app/actions.ts). Documented, tracked follow-up in docs/DATE_TIME_ARCHITECTURE.md, not yet fixed — threading the company tz into this component's own preview math is lower priority than the two now-fixed authoritative write sites.",
};

type Hit = { file: string; line: number; pattern: string; snippet: string; reason: string; fix: string };

function walk(dir: string, out: string[] = []): string[] {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return out;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (SKIP_DIR_NAMES.has(entry.name) || entry.name.startsWith(".")) continue;
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(rel, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(rel);
  }
  return out;
}

function isKnownException(file: string): string | null {
  for (const [known, reason] of Object.entries(KNOWN_EXCEPTIONS)) {
    if (file === known || file.replace(/\\/g, "/") === known) return reason;
  }
  return null;
}

const PATTERNS: { name: string; re: RegExp; reason: string; fix: string }[] = [
  {
    name: "fmtTime(",
    re: /\bfmtTime\(/,
    reason: "Deprecated — resolves in whichever process's own default timezone (UTC on Render server-side, or the viewer's device clock client-side), never the configured business timezone.",
    fix: "Use formatLocalTime()/formatLocalDateTime() from lib/timezone.ts.",
  },
  {
    name: ".toLocaleDateString(",
    re: /\.toLocaleDateString\(/,
    reason: "Date-only locale formatting with no explicit timeZone — resolves in the executing process's own timezone.",
    fix: "Event timestamp: formatLocalDate()/formatLocalDateTime() (lib/timezone.ts). Business date: fmtDate()/fmtDateInput() (lib/format.ts).",
  },
  {
    name: ".toLocaleTimeString(",
    re: /\.toLocaleTimeString\(/,
    reason: "Time-only locale formatting with no explicit timeZone — resolves in the executing process's own timezone.",
    fix: "Use formatLocalTime()/formatLocalDateTime() from lib/timezone.ts.",
  },
  {
    name: ".toISOString().<extract>(",
    re: /\.toISOString\(\)\s*\.\s*(slice|split|substring)\(/,
    reason: "Extracting a date-only piece from a full ISO string parses/reformats through UTC — can shift the calendar day for a business date.",
    fix: "Business date 'today' string: fmtDateInput(). Business-timezone filename stamp: formatLocalDateStamp() (lib/timezone.ts).",
  },
  {
    name: "new Intl.DateTimeFormat(",
    re: /new\s+Intl\.DateTimeFormat/,
    reason: "Every Intl.DateTimeFormat construction should live in exactly one place — lib/timezone.ts — so the timezone behavior is centrally auditable.",
    fix: "Add a new exported function to lib/timezone.ts instead of inlining one here.",
  },
  // 2026-09-16 "Permanent Date/Time Architecture — Zero Recurrence" — the actual root cause of
  // the production business-date bug this whole document/scanner exists because of. A bare
  // "YYYY-MM-DD" string alone parses as UTC MIDNIGHT (spec-guaranteed), but appending a
  // zone-less "T00:00:00"/"T23:59:59" time suffix switches parsing to AMBIENT PROCESS-LOCAL time
  // — the exact same input can silently resolve to a different stored instant depending on which
  // timezone happens to be running the process. Deliberately does NOT match a trailing "Z" (e.g.
  // "T00:00:00Z") — that form IS UTC-safe (see lib/aiAnalytics.ts's own reviewed exception) and
  // must never be flagged.
  {
    name: 'new Date(x + "T00:00:00"/"T23:59:59") [ambient-timezone bug]',
    re: /new\s+Date\(\s*[^)]*?\+\s*["'`]T\d{2}:\d{2}:\d{2}["'`]/,
    reason: "A zone-less \"T00:00:00\"/\"T23:59:59\" suffix appended to a business-date string parses as the server's AMBIENT PROCESS-LOCAL time, not UTC — the exact bug that shifted business dates in production.",
    fix: "Business date: parseBusinessDate()/endOfBusinessDate() (lib/businessDate.ts). System-timestamp range filter by a date-picker: startOfDayInZone()/endOfDayInZone() (lib/timezone.ts).",
  },
  // Same root cause, template-literal form combining a date string with a time string (a
  // DATE+TIME field, e.g. Task.reminderDate + its own free-text reminderTime) —
  // `` new Date(`${dateStr}T${timeStr}:00`) `` or `` new Date(`${dateStr}T00:00:00`) ``, both
  // still ambient-process-local with no zone suffix.
  {
    name: "new Date(`...T...`) [ambient-timezone bug, date+time template literal]",
    // Requires "T" immediately followed by either two digits + ":" (a literal time, e.g. "T00:")
    // or "${" (an interpolated time, e.g. "T${timeStr}:") — the ISO date-time separator
    // convention specifically, not just any letter "T" appearing somewhere in an unrelated
    // template literal (a product/report name, etc.).
    re: /new\s+Date\(\s*`[^`]*T(?:\d{2}:|\$\{)[^`]*`\s*\)/,
    reason: "A template-literal date+time string with no explicit UTC/offset suffix parses as the server's AMBIENT PROCESS-LOCAL time, not the company's configured timezone.",
    fix: "Use parseZonedDateTime(dateStr, timeStr, tz) (lib/timezone.ts) with tz = await getConfiguredTimezone().",
  },
];

// `.toLocaleString()` alone is deliberately NOT in PATTERNS above (same reasoning as
// eslint.config.mjs): also legitimate Number.prototype.toLocaleString formatting, used
// extensively in this codebase for thousands-separator amounts. Reported separately, as a
// REVIEW item with a heuristic hint, never as a hard violation.
const BARE_TOLOCALESTRING = /\.toLocaleString\(/;
const NUMBER_HINT = /\b(amount|cdf|usd|balance|total|value|rate|price|qty|quantity|count|sum)\w*\.toLocaleString\(/i;

// Best-effort "is this line real code or just a comment mentioning the pattern" check — not a
// real parser, but good enough for an audit tool a human reviews: strips a trailing `//...`
// comment, and drops the whole line if it's part of an (already-open) block comment or starts
// with `/*`/`*` (the common jsdoc-style continuation). A `//` inside a string literal is a rare
// enough false-negative to accept here, since every hit is human-reviewed, never auto-fixed.
function stripComments(lineText: string, inBlockComment: { open: boolean }): string {
  let line = lineText;
  const blockStart = line.indexOf("/*");
  const blockEnd = line.indexOf("*/");
  if (inBlockComment.open) {
    if (blockEnd === -1) return "";
    line = line.slice(blockEnd + 2);
    inBlockComment.open = false;
  }
  if (blockStart !== -1 && (blockEnd === -1 || blockEnd < blockStart)) {
    inBlockComment.open = true;
    line = line.slice(0, blockStart);
  }
  const trimmed = line.trimStart();
  if (trimmed.startsWith("//") || trimmed.startsWith("*")) return "";
  const lineCommentIdx = line.indexOf("//");
  return lineCommentIdx !== -1 ? line.slice(0, lineCommentIdx) : line;
}

function scanFile(rel: string): { hits: Hit[]; reviewItems: Hit[] } {
  const abs = path.join(ROOT, rel);
  const rawLines = fs.readFileSync(abs, "utf8").split("\n");
  const hits: Hit[] = [];
  const reviewItems: Hit[] = [];
  const blockState = { open: false };

  rawLines.forEach((rawLine, i) => {
    const lineText = stripComments(rawLine, blockState);
    if (!lineText) return;
    for (const p of PATTERNS) {
      if (p.re.test(lineText)) {
        hits.push({ file: rel, line: i + 1, pattern: p.name, snippet: rawLine.trim().slice(0, 160), reason: p.reason, fix: p.fix });
      }
    }
    if (BARE_TOLOCALESTRING.test(lineText) && !NUMBER_HINT.test(lineText)) {
      reviewItems.push({
        file: rel, line: i + 1, pattern: ".toLocaleString() [ambiguous]",
        snippet: rawLine.trim().slice(0, 160),
        reason: "Could be Date.prototype.toLocaleString (unsafe, no explicit timezone) or Number.prototype.toLocaleString (fine). No obvious amount/count variable name nearby — verify manually.",
        fix: "If the receiver is a Date: use formatLocalDate()/formatLocalDateTime() from lib/timezone.ts. If it's a Number: no change needed.",
      });
    }
  });
  return { hits, reviewItems };
}

const SELF = path.join("scripts", "dateTimeAudit.ts");

function main() {
  const files = SCAN_DIRS.flatMap((d) => walk(d)).filter((f) => f !== SELF);
  const realHits: Hit[] = [];
  const exceptionHits: Hit[] = [];
  const reviewItems: Hit[] = [];
  const timestampDisplayLocations: string[] = [];
  const businessDateDisplayLocations: string[] = [];

  for (const rel of files) {
    const exceptionReason = isKnownException(rel.replace(/\\/g, "/"));
    const { hits, reviewItems: fileReview } = scanFile(rel);
    for (const h of hits) {
      if (exceptionReason) exceptionHits.push({ ...h, reason: `[REVIEWED EXCEPTION] ${exceptionReason}` });
      else realHits.push(h);
    }
    reviewItems.push(...fileReview);

    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    if (/formatLocalDate|formatLocalTime|formatLocalDateTime|formatLocalDateStamp/.test(src)) timestampDisplayLocations.push(rel);
    if (/\bfmtDate\(|\bfmtDateInput\(/.test(src)) businessDateDisplayLocations.push(rel);
  }

  const line = "=".repeat(78);
  console.log(line);
  console.log("FARAJ OS — DATE/TIME CODEBASE AUDIT (scripts/dateTimeAudit.ts)");
  console.log(line);

  if (realHits.length === 0) {
    console.log("\n✅ UNSAFE PATTERNS: none found.\n");
  } else {
    console.log(`\n❌ UNSAFE PATTERNS FOUND: ${realHits.length}\n`);
    for (const h of realHits) {
      console.log(`FILE:              ${h.file}`);
      console.log(`LINE:              ${h.line}`);
      console.log(`PATTERN:           ${h.pattern}`);
      console.log(`CODE:              ${h.snippet}`);
      console.log(`REASON:            ${h.reason}`);
      console.log(`RECOMMENDED FIX:   ${h.fix}`);
      console.log("-".repeat(78));
    }
  }

  if (reviewItems.length > 0) {
    console.log(`\n🔎 REVIEW (ambiguous .toLocaleString(), verify manually): ${reviewItems.length}\n`);
    for (const h of reviewItems) {
      console.log(`FILE:  ${h.file}:${h.line}   CODE: ${h.snippet}`);
    }
  }

  if (exceptionHits.length > 0) {
    console.log(`\nℹ️  REVIEWED, DOCUMENTED EXCEPTIONS (not counted as unsafe): ${exceptionHits.length}\n`);
    const byFile = new Map<string, number>();
    for (const h of exceptionHits) byFile.set(h.file, (byFile.get(h.file) ?? 0) + 1);
    for (const [file, count] of byFile) console.log(`  ${file} — ${count} occurrence(s) — see docs/DATE_TIME_ARCHITECTURE.md`);
  }

  console.log(`\n${line}`);
  console.log("SUMMARY");
  console.log(line);
  console.log(`Total event-timestamp display locations (import lib/timezone.ts):  ${timestampDisplayLocations.length}`);
  console.log(`Total business-date display locations (fmtDate/fmtDateInput):      ${businessDateDisplayLocations.length}`);
  console.log(`Unsafe event-timestamp / general pattern locations:                ${realHits.length}`);
  console.log(`Reviewed documented exceptions (excluded from the count above):    ${exceptionHits.length}`);
  console.log(`Ambiguous .toLocaleString() locations needing manual review:       ${reviewItems.length}`);
  console.log(line);

  if (realHits.length > 0) process.exitCode = 1;
}

main();
