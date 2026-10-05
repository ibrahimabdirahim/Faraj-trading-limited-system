# Faraj OS Date & Time Architecture

**Status: permanent policy.** This document exists so a date/time bug like the one found in the
2026-09-16 Date/Time Consistency Audit never has a reason to happen again. Read this before
adding any new date field, any new date/time display, or any new report/export.

**2026-09-16 "Live Date/Time Verification And Fix" update:** that first audit fixed every genuine
Event Timestamp display and left Business Dates alone, reasoning that `new Date(input.date +
"T00:00:00")` (local midnight) round-tripped safely through `fmtDateInput`'s own local getters
"as long as read and write happen in the same process." That assumption turned out to be false in
practice — a bare `"...T00:00:00"` string parses as *ambient process-local* time per the
ECMAScript spec (unlike a bare `"YYYY-MM-DD"` alone, which is always UTC), so the exact same
input could be stored as a different real instant depending on which server/container/timezone
happened to write it, and a mismatch between the write-time ambient and the read-time ambient
silently shifted the displayed calendar day by one — a real, confirmed production bug (see the
history behind `app/(app)/branches/accounts/payments/page.tsx`'s own `fmtDateInput` comment).
Business dates are now written via `parseBusinessDate()`, anchored at exact UTC midnight via
`Date.UTC()` — fully deterministic, no ambient timezone involved at any step, in any environment,
ever.

**2026-09-16 "Permanent Date/Time Architecture — Zero Recurrence" update:** that fix patched every
known call site but left the actual implementation living inside `lib/format.ts`, alongside money/
number formatting, with no dedicated enforcement for the exact bug pattern that caused it. This
pass:
- Moved the canonical implementation to its own dedicated file, **`lib/businessDate.ts`**
  (`lib/format.ts` now just re-exports `fmtDate`/`fmtDateInput` as aliases, for the 100+ existing
  call sites — see that file's own comment).
- Added `isValidBusinessDate()` and `compareBusinessDates()` alongside `parseBusinessDate()`/
  `endOfBusinessDate()`.
- Added `parseZonedDateTime()` (`lib/timezone.ts`) for the one related-but-different bug this
  audit turned up: a genuine DATE+TIME field (`Task.reminderDate` + its own free-text
  `reminderTime`) built the exact same unsafe way, just combining a date and a time instead of a
  pure calendar date — see "Category C" below.
- Taught `scripts/dateTimeAudit.ts` to detect the actual bug pattern itself (`new Date(x +
  "T00:00:00")` and the template-literal equivalent) — the earlier audit could only catch
  `toLocaleDateString`/`toLocaleTimeString`/`toISOString`-chaining/bare `Intl.DateTimeFormat`,
  never this pattern, which is why it didn't catch the original bug.
- Added a matching `no-restricted-syntax` ESLint rule for the string-concatenation form (the
  template-literal form isn't reliably expressible as a single false-positive-free ESLint
  selector — the audit script owns that variant).
- Added a GitHub Actions CI workflow (`.github/workflows/ci.yml`) — the audit failing now fails
  the build, in two ambient container timezones (UTC and America/New_York), not just a local run
  someone might skip.

## THE PERMANENT RULE

> Business dates are calendar dates, not timestamps. They must never be parsed, stored, compared,
> or displayed using ambient timezone-dependent logic.
>
> System timestamps represent real instants and must be formatted using the explicit configured
> company timezone.

## Business timezone

```
Africa/Lubumbashi (CAT, UTC+2)
```

This is the default (`DEFAULT_TIMEZONE` in `lib/timezone.ts`). It is configurable per-company via
**Settings → Company & Currencies** (`companyTimezone`), and every genuine event timestamp in the
app must resolve through that configured value — never a hardcoded zone, never the server's own
clock, never the viewer's browser.

## The one rule that matters

> **BUSINESS DATE ≠ EVENT TIMESTAMP.**
> They are two different kinds of data. Confusing them is what caused the original bug.

### Category A — Business Date

A calendar day the user *selected* or that describes *when a transaction is considered to have
happened*, independent of when anyone touched a keyboard.

Examples already in the schema: `BranchGoodsDispatch.date`, `SupplierPurchase.date`,
`CompanyExpense.date`, `DailyReport.date`, `arrivalDate`, `reportDate`, `effectiveDate`.

- Stored as a `DateTime` column, but the **time-of-day is never meaningful** — only the calendar
  day is real data.
- Written from a `"YYYY-MM-DD"` form input via `parseBusinessDate(input.date)`
  (`lib/businessDate.ts`, THE canonical file — see below) — anchored at exact UTC midnight via
  `Date.UTC()`. **Never** `new Date(input.date + "T00:00:00")` — see this document's own
  2026-09-16 updates above for why that's unsafe, and never any other inline construction —
  individual pages/actions must not implement their own date parsing. For a range filter's
  inclusive upper bound, use `endOfBusinessDate(toStr)`.
- Validated with `isValidBusinessDate(s)`; compared with `compareBusinessDates(a, b)` (accepts
  either "YYYY-MM-DD" strings or Dates, mixed freely).
- Displayed with `fmtDate()` / `fmtDateInput()` (`lib/format.ts`, thin aliases of
  `formatBusinessDate()`/`formatBusinessDateInput()` in `lib/businessDate.ts`) — the *Input*
  variant reads a Date object back via **UTC** getters (`getUTCFullYear`/`getUTCMonth`/
  `getUTCDate`), the exact complement to `parseBusinessDate`'s UTC-anchored write, so the round
  trip is deterministic regardless of which process/timezone happens to run either half.
- **Never** converted through `getConfiguredTimezone()`, `formatLocalDate()`, or any
  `Intl.DateTimeFormat` timezone logic. There is no "instant" to convert — converting a business
  date through a timezone is a category error, not a fix.
- A business date can legitimately differ from when the record was created or approved. A goods
  dispatch dated **13 Sep 2026** that wasn't approved until **15 Sep 2026** is not a bug — it's
  two different, correctly-recorded facts.

### Category B — System Event Timestamp

The real moment something happened, always stored as a genuine UTC instant.

Examples: `createdAt`, `updatedAt`, `approvedAt`, `submittedAt`, `rejectedAt`, `cancelledAt`,
`generatedAt`, `AuditLog.createdAt`, a client-side `ranAt`/`new Date()` captured at the moment a
button was clicked.

- Represents a real point in time — genuinely convertible between timezones.
- **Must always** be displayed through `lib/timezone.ts`: `formatLocalDate()`,
  `formatLocalTime()`, or `formatLocalDateTime()`, using `getConfiguredTimezone()`.
- Never displayed via the server process's own default timezone (UTC on Render) or a viewer's
  browser timezone — both are wrong for a business run out of the DRC.

### Category C — Date + Time (a scheduled moment, neither pure calendar date nor system-generated)

Rare, but real: a field where a user picks *both* a calendar date and a specific time-of-day for
something to happen later (not "when did this happen," but "when should this happen"). The only
example today: `Task.reminderDate`/`Task.dueDate`, each paired with its own free-text
`reminderTime`/`dueTime` ("HH:MM") field.

- This is **not** a Business Date (the time-of-day genuinely matters) and **not** a System
  Timestamp (nothing generated it automatically at the moment of an event) — it needs its own
  handling, never silently treated as either of the other two.
- Written via `parseZonedDateTime(dateStr, timeStr, tz)` (`lib/timezone.ts`), with
  `tz = await getConfiguredTimezone()` — resolves the wall-clock date+time **in the company's own
  configured timezone**, producing a real, deterministic UTC instant. **Never**
  `` new Date(`${dateStr}T${timeStr}:00`) `` (ambient process-local time — the same bug class as
  Category A's, just for a combined value).
- `Task.dueDate` itself (with no time component used in the comparison) is still a plain Business
  Date for filtering purposes — see `lib/tasks.ts`'s own `parseBusinessDate`/`endOfBusinessDate`
  use for `filters.from`/`filters.to`.

### Worked example

```
Goods Dispatch Date (business date):   13 Sep 2026
Approval Event (system timestamp):     15 Sep 2026, 3:44 PM CAT
```

Both are correct, at the same time, for the same record. **Never force them to match.** If a
screen shows a business date and an audit trail shows a different-looking timestamp for the
"same" record, that is expected — check *which field* each screen is actually reading before
assuming either one is wrong.

## The one official timezone utility

```
lib/timezone.ts
```

```ts
getConfiguredTimezone(): Promise<string>       // reads Settings → Company & Currencies
formatLocalDate(date, tz): string              // "21 Aug 2026"
formatLocalTime(date, tz, opts?): string       // "9:26 AM" / "9:26 AM CAT"
formatLocalDateTime(date, tz, opts?): string   // compact relative-ish form (Audit Log's own)
formatLocalDateLabel(tz): string               // "Friday, 21 August 2026"
formatLocalWeekday(tz) / formatLocalLongDate(tz)  // the same, split across two lines
startOfTodayInZone(tz): Date                   // "today" as a real UTC instant, in tz
startOfDayInZone(dateStr, tz) / endOfDayInZone(dateStr, tz): Date
  // a GIVEN "YYYY-MM-DD" day's start/end as real UTC instants, in tz — for range-filtering a
  // SYSTEM TIMESTAMP field (generatedAt, createdAt, ...) by a date-picker's from/to. NOT for a
  // business date — see parseBusinessDate/endOfBusinessDate (lib/businessDate.ts) for that.
parseZonedDateTime(dateStr, timeStr, tz): Date
  // "YYYY-MM-DD" + "HH:MM" wall-clock in tz -> real UTC instant, for a Category C date+time field
  // (Task.reminderDate/dueDate + their own reminderTime/dueTime).
```

## THE canonical business-date utility

```
lib/businessDate.ts
```

```ts
parseBusinessDate(s): Date            // "YYYY-MM-DD" -> UTC-midnight-anchored Date. Throws on
                                       // anything malformed or not a real calendar date.
endOfBusinessDate(s): Date            // same day, 23:59:59.999 UTC — inclusive range upper bound.
isValidBusinessDate(s): boolean       // true/false wrapper around parseBusinessDate.
compareBusinessDates(a, b): -1|0|1    // string or Date, mixed freely — sort()-comparator shape.
formatBusinessDate(d): string         // "13 Sep 2026" — re-exported from lib/format.ts as fmtDate.
formatBusinessDateInput(d): string    // "2026-09-13" — re-exported from lib/format.ts as fmtDateInput.
splitDateOnly(s): {y,m,d} | null      // the shared, zero-Date-construction string parser.
```

Every business-date parse/validate/compare/format in the app must go through one of these — never
a page or server action's own inline `new Date(...)` arithmetic. `lib/format.ts` re-exports
`fmtDate`/`fmtDateInput` as aliases purely for the 100+ existing call sites already using those
names — new code should prefer importing directly from `lib/businessDate.ts`.

Every one of these is a **pure function around `Intl.DateTimeFormat` with an explicit
`timeZone`**. `getConfiguredTimezone()` is the only one that touches the database; the rest are
plain, side-effect-free formatters safe to import from a Server *or* Client Component (confirmed
working today in `LiveClock.tsx`, a client component — tree-shaking drops the unused
`getSettings`/Prisma import automatically).

**Do not create a second date/time utility file** — there are now exactly two, and their split is
deliberate: `lib/businessDate.ts` (Category A — calendar dates, no timezone concept at all) and
`lib/timezone.ts` (Category B — event timestamps, and Category C — date+time). Do not add a third
(`lib/dateTime.ts`, `lib/dateUtils.ts`, `lib/timeUtils.ts`, `components/utils/date.ts`, or anything
similar), and do not grow either file into the other's responsibility. If a new event-timestamp
formatting shape is needed, add a function to `lib/timezone.ts` — see
`formatLocalWeekday`/`formatLocalLongDate` for the pattern. If a new business-date operation is
needed, add it to `lib/businessDate.ts`.

`lib/format.ts` keeps `fmtDate()`/`fmtDateInput()` as aliases of `lib/businessDate.ts`'s
`formatBusinessDate()`/`formatBusinessDateInput()`, purely so the 100+ existing call sites using
those names don't all need touching — see that file's own comment. It otherwise only holds plain
number/currency formatting (`fmt`, `money`, `fmtQty`, ...), which has no timezone concept at all
either.

### `fmtTime()` is permanently deprecated

`lib/format.ts` still exports `fmtTime()` for backward-compatible typing only. It has **zero
production callers** (verified by the codebase-wide scan below) and is marked `@deprecated` with
an explanation. It used `toLocaleTimeString()` with no explicit timezone — resolving in whichever
process happened to run it (UTC on the Render server, or an individual viewer's own device
clock), which is exactly the bug class this document exists to prevent. **Do not call it. Do not
delete it either** — a stray reference should fail an ESLint check loudly, not silently start
working again with the wrong behavior.

## Layering — never format twice

```
Database (real UTC instant, or a plain calendar date)
   ↓
Prisma (returns a JS Date)
   ↓
Server Action / API Route / Server Component
   ↓  ← ONE formatting decision happens here (or is deferred to the client with a plain prop)
Client Component (renders the already-decided string, or calls the SAME lib/timezone.ts
   function with the SAME `tz` value passed down from the server)
   ↓
Report / PDF / Excel / CSV / Print
   ↓  ← uses the SAME field, the SAME lib/timezone.ts function, the SAME `tz`
```

A timestamp is converted to the business timezone **exactly once**. If a Server Component reads
`getConfiguredTimezone()` and passes `tz` down as a prop, every downstream Client Component must
reuse that same `tz` value with `formatLocalDate`/`formatLocalTime` — never re-derive its own
timezone, never re-parse an already-formatted string. This is why every screen this audit fixed
threads a plain `tz: string` prop from a server-fetched `getConfiguredTimezone()` down to whichever
component actually renders the timestamp, exactly once per render tree.

**Report exports are not a separate formatting path.** PDF (`app/api/reports/[type]/pdf/route.ts`),
Excel (`.../excel/route.ts`), CSV, Print (`app/print/[type]/page.tsx`), and the in-app preview
(`ReportPreview.tsx`/`ReportDocument.tsx`) all read the identical `table.generatedAt` field and
call `formatLocalDate`/`formatLocalTime` with the identical `getConfiguredTimezone()` result. If a
screen shows `15 Sep 2026, 3:44 PM CAT`, the PDF and Print output must show exactly that too — not
a UTC-shifted or double-converted variant.

## Deciding which category a new field is

Ask, in order:

1. **Does the time-of-day matter?** If the field only ever needs a calendar day (a date picker
   fed it), it's a **Business Date**. If it's set by `new Date()` at the moment code executed,
   it's an **Event Timestamp**.
2. **Was it typed by a user, or generated by the system the instant something happened?** User
   input (even defaulting to "today") → Business Date. `@default(now())`, an approval action's
   own `new Date()`, an audit log row → Event Timestamp.
3. **If genuinely ambiguous**, write a one-line comment next to the field explaining the decision
   — see `BranchGoodsDispatch.date`'s own schema comment for the style to match.

New field naming (schema changes only — **do not rename existing fields for this**):
- Business dates: `dispatchDate`, `arrivalDate`, `reportDate`, `businessDate`, `effectiveDate`.
- Event timestamps: `createdAt`, `updatedAt`, `approvedAt`, `submittedAt`, `completedAt`,
  `cancelledAt`.
- Avoid a bare `date` on a *new* field unless a comment right next to it says which category it
  is — the existing `date` fields (`BranchGoodsDispatch.date` etc.) are grandfathered and already
  documented in their own schema comments.

## Patterns that are always wrong for a displayed value

```ts
// A real Date, formatted with no explicit timezone — resolves in whatever process runs it.
someDate.toLocaleString()
someDate.toLocaleDateString()
someDate.toLocaleTimeString()
new Intl.DateTimeFormat(...).format(someDate)   // outside lib/timezone.ts

// A business date pushed through UTC conversion — shifts the calendar day for some viewers.
new Date(businessDateString).toISOString()
someDate.toISOString().split("T")[0]

// A "YYYY-MM-DD" string with a bare, zone-less time suffix appended — parses as AMBIENT PROCESS
// LOCAL time per the ECMAScript spec (unlike a bare date-only string, which is always UTC), so
// the exact same input can silently resolve to a different stored instant depending on which
// timezone happened to be running the process at that moment. This was the actual root cause of
// the 2026-09-16 "Live Date/Time Verification" production bug.
new Date(businessDateString + "T00:00:00")
new Date(`${businessDateString}T${timeString}:00`)   // same issue, for a date+time combination
```

Correct replacements:

```ts
formatLocalDate(record.createdAt, tz)         // event timestamp, date only
formatLocalTime(record.createdAt, tz, { withZone: true })   // event timestamp, time only
formatLocalDateTime(record.createdAt, tz)     // event timestamp, compact combined form
fmtDate(record.dispatchDate)                  // business date — no tz involved at all
parseBusinessDate(input.date)                 // "YYYY-MM-DD" string -> storable Date, UTC-anchored
parseZonedDateTime(dateStr, timeStr, tz)       // date+time -> UTC instant, IN the company timezone
```

**Known remaining gap (2026-09-16):** `app/actions.ts`'s `createTask`/`updateTask` (the
authoritative, persisted write path) now correctly use `parseZonedDateTime` for
`Task.reminderDate`. `components/tasksGoals/CreateTaskWizard.tsx`'s `computeReminderFromOffset`
still uses `` new Date(`${dueDate}T${dueTime}:00`) `` client-side — this is a **live preview only**
(a suggested reminder date/time shown before submit, offset from the due date/time by a preset
like "1 hour before"), never persisted directly; whatever the user actually submits is re-parsed
authoritatively through the now-fixed server action regardless. Threading the company timezone
into this component's own preview math is a documented, lower-priority follow-up — see this file
listed in `scripts/dateTimeAudit.ts`'s own `KNOWN_EXCEPTIONS`.

**Fixed 2026-09-16 ("Universal Date & Period Understanding"):** `lib/aiPeriod.ts` (Faraj AI's
natural-language period resolver) constructs every working `Date` via LOCAL getters
(`startOfToday()`, `new Date(y,m,d)`, `addDays()`, `startOfWeek()` — all `lib/metrics.ts`, the
deliberate "server-local, matches every other branch/report query's own 'today'" convention this
file's own header comment documents), but was then formatting those same Dates through
`fmtDateInput`/`formatBusinessDateInput` — which reads UTC getters, correct only for a Date that's
already UTC-anchored. Feeding a local-midnight Date into a UTC-getter formatter silently returns
the WRONG calendar day whenever the ambient process timezone is east of UTC — which includes
`Africa/Lubumbashi` itself (UTC+2, the company's own configured timezone) and `Africa/Nairobi`/
`Asia/Dubai` further east. Confirmed live: `resolvePeriodPhrase("what happened on 2026-09-01")`
returned `customFrom: "2026-08-31"` under `TZ=Africa/Nairobi`. Fixed by adding a local-getter-based
`localIso()` helper used exclusively within `lib/aiPeriod.ts`, replacing every `fmtDateInput(...)`
call in that one file — never touching `fmtDateInput`/`formatBusinessDateInput` themselves (both
remain correct for their actual, UTC-anchored callers elsewhere in the app). Verified deterministic
under `UTC`/`Africa/Nairobi`/`Africa/Lubumbashi`/`America/New_York`/`Asia/Dubai` —
`tests/aiDateUniversal.test.ts`.

**Legitimate exceptions** (never flagged, never "fixed"): `.toISOString()` for API/JSON transport
or logging (e.g. `lib/aiContext.ts` serializing a date for the AI's own context), and an
explicitly `timeZone: "UTC"`-pinned internal aggregation key that intentionally groups by UTC
calendar boundaries for internal self-consistency (`lib/aiAnalytics.ts`'s trend-bucket labels —
see that file's own comment for why re-parsing the bucket key must stay UTC-consistent, not
CAT-consistent). Both are documented inline; don't "fix" either without understanding why they're
UTC on purpose.

## An instant read as a business date (added 2026-10-05)

The opposite mistake to the original bug: a real timestamp handled with business-date tools.
`fmtDate` / `fmtDateInput` read **UTC getters** — right for a UTC-midnight Category A value, wrong
for a Category B instant, where they show the previous day for anything that happened
00:00–01:59 CAT. Use, from `lib/timezone.ts`:

| Need | Use |
|---|---|
| The calendar day an instant falls on, as `YYYY-MM-DD` (date-input value, grouping, export) | `businessDateOfInstant(x, tz)` |
| Its wall-clock `HH:MM` | `civilTimeInZone(x, tz)` |
| Display | `formatLocalDate(x, tz)` / `formatLocalDateTime(x, tz)` |
| Filter a `*At` column by picked days | `startOfDayInZone(from, tz)` … `endOfDayInZone(to, tz)` |
| A column that holds both conventions (`StockMovement.date`) | `storedDateToBusinessDate(d, tz)` |
| The same moment N months later (repeating reminder) | `addMonthsInZone(d, n, tz)` |

Never a process-local getter or setter (`getMonth`, `getHours`, `setMonth`, …) — on Render that is
UTC, in a browser it is the viewer's device.

`scripts/dateTimeAudit.ts` flags: a business-date formatter on `new Date()` or on a `*At` /
`reminderDate` field, `parseBusinessDate` bounds on a `*At` filter, any process-local calendar
getter, calendar setters, and `date: new Date()`. A deliberate exception is marked on its own line
with `// datetime-audit: reviewed — <why>`.

## Enforcement — three layers, so this cannot silently come back

**Level 1 — Code.** One canonical file per category (`lib/businessDate.ts`, `lib/timezone.ts`) —
see above.

**Level 2 — Tests.** `tests/dateTime.test.ts` (run via `npm test`) covers business-date
preservation across `TZ=UTC/Africa/Nairobi/Africa/Lubumbashi/America/New_York/Asia/Dubai`, leap
years (2028-02-29) vs. a deliberately-invalid non-leap-year date (2026-02-29), year/month
boundaries, `isValidBusinessDate`/`compareBusinessDates`, `parseZonedDateTime`'s own
company-timezone determinism, event-timestamp conversion, the two staying independent for the same
record, and — proven, not assumed — a "written under one ambient timezone, read under a
different one" scenario. `tests/dateTimeRegression.test.ts` is a per-module regression sweep
confirming the ~18 specific files the original audit fixed haven't regressed back to an unsafe
pattern. Both new helper functions and the ESLint rule below were verified by temporarily
reverting the fix and confirming they catch it (see the commit history) — never assume a
regression test works without watching it fail first.

**Level 3 — Automated audit / CI.**
- **`scripts/dateTimeAudit.ts`** (`npm run audit:datetime`) — a repeatable, read-only scanner
  covering, among the patterns from the original audit: `new Date(x + "T00:00:00"/"T23:59:59")`
  (the exact root cause of this production bug) and the template-literal date+time equivalent
  (`` new Date(`${d}T${t}:00`) ``) — **exits non-zero** if any unsafe pattern is found, distinct
  from a reviewed/documented `KNOWN_EXCEPTIONS` entry.
- **ESLint** (`eslint.config.mjs`) — a `no-restricted-syntax` rule catches the string-concatenation
  form of the same bug at edit time (in-IDE, before a commit even happens), alongside the
  pre-existing `fmtTime` import restriction, `.toLocaleDateString()`/`.toLocaleTimeString()`
  restriction, `.toISOString().split(...)` restriction, and `Intl.DateTimeFormat` restriction.
- **CI** (`.github/workflows/ci.yml`) — runs `tsc`, `lint`, `test`, `audit:datetime`, and `build`
  on every push/PR to `main`, in TWO ambient container timezones (`UTC` and `America/New_York`).
  A newly introduced unsafe pattern fails the pipeline — it cannot reach `main` unreviewed.

## Do not

- Do not convert a business date through a timezone "to be safe" — that's the bug, not the fix.
- Do not invent a second business-date or timezone utility file, and do not implement per-page/
  per-action date parsing — always go through `lib/businessDate.ts` (Category A) or
  `lib/timezone.ts` (Categories B and C).
- Do not construct a business date via `new Date(str + "T00:00:00")`, a template literal, or any
  other ambient-timezone-dependent method — always `parseBusinessDate()`.
- Do not read a business date back via `getFullYear()`/`getMonth()`/`getDate()` — always
  `fmtDateInput()`/`formatBusinessDateInput()` (UTC getters).
- Do not hardcode `Africa/Lubumbashi` or any other zone string inside a component — always go
  through `getConfiguredTimezone()`.
- Do not format the same timestamp twice (once on the server, once again on the client) — pass
  the already-resolved `tz` down and format once.
- Do not "fix" a business date to match a timestamp, or vice versa, just to make two screens
  visually agree. If they're reading different fields, they're *supposed* to look different.
- Do not "solve" a business-date bug by setting `TZ=Africa/Lubumbashi` (or any other value) on
  Render, or by relying on any server/container/developer-machine ambient timezone whatsoever —
  the whole point of this architecture is that a business date is correct in every environment
  without any of them needing to agree on a timezone. Setting an operational `TZ` on Render is
  fine for other reasons (readable server logs, etc.) but must never be load-bearing for
  correctness here.
