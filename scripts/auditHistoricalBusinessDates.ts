// Read-only diagnostic (2026-09-17 "Verify Saved Database Dates") — surfaces CANDIDATE rows
// whose business date is exactly one calendar day earlier than their own createdAt timestamp's
// CAT calendar date, with createdAt falling inside the 00:00-01:59 CAT window — the exact
// signature the pre-6e52a9a client-side default-date bug (fmtDateInput(new Date()) instead of
// todayInZone(tz)) could have produced if a user submitted a NEW record's form without correcting
// a stale "yesterday" default during that ~2-hour daily window.
//
// IMPORTANT — this is a CANDIDATE finder, not a bug detector. A record matching this pattern is
// NOT necessarily wrong: a legitimate backdated entry ("recording yesterday's invoice, which only
// arrived first thing this morning") produces the identical signature and is normal business
// behavior. Every match needs a HUMAN to look at the actual record before concluding anything.
//
// Read-only. Never writes, never deletes. Point DATABASE_URL at whichever database you want to
// check before running — this script never assumes which one it's connected to, and this
// project's own investigation only ever ran it against the designated local test database
// (faraj_test), never production. Run with: npx tsx scripts/auditHistoricalBusinessDates.ts
import { PrismaClient } from "@prisma/client";
import { DEFAULT_TIMEZONE, civilDateAndHourInZone } from "../lib/timezone";

const prisma = new PrismaClient();

// The confirmed bug window is 00:00-01:59 CAT (Africa/Lubumbashi is UTC+2 — until 02:00, UTC's
// own calendar date hasn't yet rolled into the new day).
const CAT_HOUR_WINDOW_END = 2;

// civilDateAndHourInZone (lib/timezone.ts) — every Intl.DateTimeFormat call in this app lives
// there, never inlined at a call site (see docs/DATE_TIME_ARCHITECTURE.md).
function catDateParts(d: Date, tz: string): { dateStr: string; hour: number } {
  const { y, m, d: day, hour } = civilDateAndHourInZone(d, tz);
  return { dateStr: `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`, hour };
}

// Business dates are always UTC-midnight-anchored (parseBusinessDate/formatBusinessDateInput,
// lib/businessDate.ts) — extracted via UTC getters here for the exact same reason.
function businessDateString(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function dayBefore(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - 1));
  return businessDateString(dt);
}

// Every model in the schema with a real, user-editable business-date field (see this ticket's own
// Model | Field classification table) — deliberately excludes Distribution (audited: no active
// create/update code path anywhere in the app today) and StockMovement/StockReceipt (their `date`
// defaults to an event timestamp, not a user-chosen business date).
const MODELS: { accessor: string; label: string; dateField: string }[] = [
  { accessor: "companyExpense", label: "CompanyExpense", dateField: "date" },
  { accessor: "supplierPurchase", label: "SupplierPurchase", dateField: "date" },
  { accessor: "supplierPayment", label: "SupplierPayment", dateField: "date" },
  { accessor: "branchPayment", label: "BranchPayment", dateField: "date" },
  { accessor: "customerSale", label: "CustomerSale", dateField: "date" },
  { accessor: "customerPayment", label: "CustomerPayment", dateField: "date" },
  { accessor: "dailyReport", label: "DailyReport", dateField: "date" },
  { accessor: "branchGoodsDispatch", label: "BranchGoodsDispatch", dateField: "date" },
  { accessor: "branchGoodsSettlement", label: "BranchGoodsSettlement", dateField: "date" },
  { accessor: "supplierGoodsSettlement", label: "SupplierGoodsSettlement", dateField: "date" },
  { accessor: "declarerPayment", label: "DeclarerPayment", dateField: "date" },
  { accessor: "declarerDispatch", label: "DeclarerDispatch", dateField: "date" },
  { accessor: "declarerOpeningStock", label: "DeclarerOpeningStock", dateField: "date" },
  { accessor: "goodsReceipt", label: "GoodsReceipt", dateField: "date" },
  { accessor: "currencyConversion", label: "CurrencyConversion", dateField: "date" },
];

async function main() {
  const tz = DEFAULT_TIMEZONE; // a historical audit always checks against the documented default the bug affected, never whatever the live setting happens to be today
  const redactedUrl = (process.env.DATABASE_URL ?? "(not set)").replace(/:[^:@]*@/, ":***@");
  console.log(`\nHistorical business-date candidate audit — checking against timezone: ${tz}`);
  console.log(`DATABASE_URL: ${redactedUrl}\n`);

  let totalCandidates = 0;
  for (const model of MODELS) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- dynamic Prisma delegate access, unavoidable for a generic "every model" scan
    const delegate = (prisma as any)[model.accessor];
    const rows: { id: string; createdAt: Date; [key: string]: unknown }[] = await delegate.findMany({
      select: { id: true, createdAt: true, [model.dateField]: true },
    });
    const candidates = rows.filter((r) => {
      const businessDateVal = r[model.dateField] as Date | null;
      if (!businessDateVal) return false;
      const created = catDateParts(r.createdAt, tz);
      if (created.hour >= CAT_HOUR_WINDOW_END) return false;
      return businessDateString(businessDateVal) === dayBefore(created.dateStr);
    });
    if (candidates.length > 0) {
      totalCandidates += candidates.length;
      console.log(`⚠️  ${model.label}: ${candidates.length} candidate(s)`);
      for (const c of candidates) {
        console.log(`    id=${c.id}  createdAt=${c.createdAt.toISOString()}  ${model.dateField}=${(c[model.dateField] as Date).toISOString()}`);
      }
    } else {
      console.log(`✅ ${model.label}: 0 candidates`);
    }
  }

  console.log(`\nTotal candidates across all models: ${totalCandidates}`);
  console.log(totalCandidates > 0
    ? "Each candidate needs a HUMAN to check the actual record before concluding anything is wrong — a legitimate backdated entry produces this identical signature. This script only surfaces candidates for review; it never modifies data."
    : "No rows in this database match the bug's signature.");
}

main().finally(() => prisma.$disconnect());
