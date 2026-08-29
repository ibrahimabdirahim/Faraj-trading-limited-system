// Presentation-only layer for the Reports Center's categorized nav — maps each ALREADY-DEFINED
// report (see REPORTS in ./reports, the single source of truth for title/subtitle/slug) to a
// display category, an icon, and an accent color. Adding a report type or changing its
// title/subtitle happens in lib/reports.ts; this file only says where it's grouped and what
// color it wears in the nav. Never redefines report metadata.

export type ReportCategoryKey = "financial" | "operations" | "supplier" | "management";

export const REPORT_CATEGORIES: { key: ReportCategoryKey; label: string }[] = [
  { key: "financial", label: "Financial Reports" },
  { key: "operations", label: "Operations Reports" },
  { key: "supplier", label: "Supplier Reports" },
  { key: "management", label: "Management Reports" },
];

// The 7-color category-identity system (see app/globals.css's --chart-1..8 comment) — for
// CONCEPTS (which metric/category is this), never for entity identity (which branch is this —
// that's Branch.color, see components/dashboard/BranchCashChart.tsx and friends). Every value
// here is one of the 8 validated categorical slots; slot 5 (magenta) is reserved, unused.
export const REPORT_ACCENTS = {
  cash: "var(--chart-6)", // green — cash / positive financial metrics
  revenue: "var(--chart-1)", // blue — revenue / inventory
  profit: "var(--chart-7)", // purple — profit / analytics
  ops: "var(--chart-2)", // orange — branch comparison / operations
  expense: "var(--chart-8)", // red — expenses / supplier balances
  performance: "var(--chart-3)", // cyan — currency / performance
  warning: "var(--chart-4)", // yellow — warnings / outstanding balances
} as const;
export type ReportAccentKey = keyof typeof REPORT_ACCENTS;

// A report card can belong to more than one category section (e.g. the Payment report is both
// "General Payments" under Financial and "Supplier Payments" under Supplier — same underlying
// slug, shown in both places rather than duplicated as two report types).
export type ReportCategoryEntry = { slug: string; categories: ReportCategoryKey[]; icon: string; accent: ReportAccentKey };

export const REPORT_CATEGORY_ENTRIES: ReportCategoryEntry[] = [
  // Financial
  { slug: "cash", categories: ["financial"], icon: "coins", accent: "cash" },
  { slug: "expense", categories: ["financial"], icon: "trendDown", accent: "expense" },
  { slug: "profit-monthly", categories: ["financial"], icon: "trendUp", accent: "profit" },
  { slug: "branch", categories: ["financial"], icon: "bars", accent: "ops" },
  { slug: "payment", categories: ["financial", "supplier"], icon: "transfer", accent: "expense" },
  // Operations
  { slug: "inventory", categories: ["operations"], icon: "inventory", accent: "revenue" },
  { slug: "distribution", categories: ["operations"], icon: "truck", accent: "ops" },
  { slug: "goods-received", categories: ["operations"], icon: "box", accent: "revenue" },
  { slug: "daily", categories: ["operations"], icon: "report", accent: "cash" },
  { slug: "branch-settlement", categories: ["operations"], icon: "truck", accent: "ops" },
  // Supplier
  { slug: "outstanding-balance", categories: ["supplier"], icon: "alert", accent: "warning" },
  { slug: "purchase", categories: ["supplier"], icon: "file", accent: "revenue" },
  { slug: "declaration", categories: ["supplier"], icon: "file", accent: "warning" },
];

const entryBySlug = new Map(REPORT_CATEGORY_ENTRIES.map((e) => [e.slug, e]));

export function reportCategoryEntry(slug: string): ReportCategoryEntry | null {
  return entryBySlug.get(slug) ?? null;
}

// Every slug the Reports Center's category grid names — everything else in REPORTS (weekly,
// monthly, annual, custom, finance, profit, profit-branch, profit-annual, company-expense)
// stays reachable via the "All Reports" fallback list, not deleted, just not category-featured.
export function categorizedSlugs(): Set<string> {
  return new Set(REPORT_CATEGORY_ENTRIES.map((e) => e.slug));
}
