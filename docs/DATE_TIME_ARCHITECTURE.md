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
Business dates are now written via `parseBusinessDate()` (below), anchored at exact UTC midnight
via `Date.UTC()` — fully deterministic, no ambient timezone involved at any step, in any
environment, ever.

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
- Written from a `"YYYY-MM-DD"` form input via `parseBusinessDate(input.date)` (`lib/format.ts`)
  — anchored at exact UTC midnight via `Date.UTC()`. **Never** `new Date(input.date +
  "T00:00:00")` — see this document's own 2026-09-16 update above for why that's unsafe.
  For a range filter's inclusive upper bound, use `endOfBusinessDate(toStr)`.
- Displayed with `fmtDate()` / `fmtDateInput()` (`lib/format.ts`) — `fmtDateInput` reads a Date
  object back via **UTC** getters (`getUTCFullYear`/`getUTCMonth`/`getUTCDate`), the exact
  complement to `parseBusinessDate`'s UTC-anchored write, so the round trip is deterministic
  regardless of which process/timezone happens to run either half.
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
  // business date — see parseBusinessDate/endOfBusinessDate (lib/format.ts) for that.
```

Every one of these is a **pure function around `Intl.DateTimeFormat` with an explicit
`timeZone`**. `getConfiguredTimezone()` is the only one that touches the database; the rest are
plain, side-effect-free formatters safe to import from a Server *or* Client Component (confirmed
working today in `LiveClock.tsx`, a client component — tree-shaking drops the unused
`getSettings`/Prisma import automatically).

**Do not create a second date/time utility file** (`lib/dateTime.ts`, `lib/dateUtils.ts`,
`lib/timeUtils.ts`, `components/utils/date.ts`, or anything similar). If a new formatting shape is
needed, add a function to `lib/timezone.ts` — see `formatLocalWeekday`/`formatLocalLongDate` for
the pattern (added specifically so `Workspace.tsx` never had to construct its own
`Intl.DateTimeFormat` again).

`lib/format.ts` still owns `fmtDate()`/`fmtDateInput()` — the business-date-safe formatters. That
split is deliberate: `lib/format.ts` = business dates and plain number/currency formatting (no
timezone concept at all); `lib/timezone.ts` = every genuine instant. Neither file should grow the
other's responsibility.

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
```

**Known remaining gap (2026-09-16, not yet fixed):** `Task.reminderDate`/`dueDate` combined with
their own free-text `reminderTime`/`dueTime` fields are constructed via
`` new Date(`${dateStr}T${timeStr}:00`) `` in a few places (`app/actions.ts`'s
createTask/updateTask, `components/tasksGoals/CreateTaskWizard.tsx`'s offset preview) — a genuine
DATE+TIME instant (Category C, neither a pure Business Date nor a system-generated timestamp),
which should be interpreted in the configured company timezone rather than ambient process/browser
time, the same class of bug as the one this document exists to prevent, just for a combined
date+time value instead of a pure calendar date. No canonical "parse a date+time string in a given
IANA zone into a UTC instant" helper exists yet in `lib/timezone.ts` — needs its own follow-up.

**Legitimate exceptions** (never flagged, never "fixed"): `.toISOString()` for API/JSON transport
or logging (e.g. `lib/aiContext.ts` serializing a date for the AI's own context), and an
explicitly `timeZone: "UTC"`-pinned internal aggregation key that intentionally groups by UTC
calendar boundaries for internal self-consistency (`lib/aiAnalytics.ts`'s trend-bucket labels —
see that file's own comment for why re-parsing the bucket key must stay UTC-consistent, not
CAT-consistent). Both are documented inline; don't "fix" either without understanding why they're
UTC on purpose.

## Enforcement

- **ESLint** (`eslint.config.mjs`) restricts: importing `fmtTime` from `lib/format`, calling
  `.toLocaleDateString()`/`.toLocaleTimeString()` directly, calling `.toISOString().split(...)`,
  and constructing `new Intl.DateTimeFormat(...)` anywhere outside `lib/timezone.ts` itself.
- **`scripts/dateTimeAudit.ts`** — a repeatable, read-only scanner (`npm run audit:datetime`)
  that lists every remaining risky pattern in the repo with file/line/reason/recommended fix, for
  cases ESLint can't safely auto-flag (e.g. `.toLocaleString()` alone, which is also legitimate
  `Number.prototype.toLocaleString()` everywhere else in this codebase).
- **Automated tests** (`tests/dateTime.test.ts`, `tests/dateTimeRegression.test.ts`, run via
  `npm test`) cover business-date preservation, event-timestamp timezone conversion, the two
  staying independent for the same record, and a per-module regression sweep confirming the
  specific files this audit fixed haven't regressed back to an unsafe pattern.

## Do not

- Do not convert a business date through a timezone "to be safe" — that's the bug, not the fix.
- Do not invent a second timezone utility file.
- Do not hardcode `Africa/Lubumbashi` or any other zone string inside a component — always go
  through `getConfiguredTimezone()`.
- Do not format the same timestamp twice (once on the server, once again on the client) — pass
  the already-resolved `tz` down and format once.
- Do not "fix" a business date to match a timestamp, or vice versa, just to make two screens
  visually agree. If they're reading different fields, they're *supposed* to look different.
