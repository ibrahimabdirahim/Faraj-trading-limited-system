// Expense category names (2026-09-27 "Add Category from the New Expense form") — the ONE place the
// name rules live, shared by createExpenseCategory (app/actions.ts, server-enforced) and the New
// Expense form's inline Add Category dialog (client-side pre-check for a faster message). Pure: no
// DB, no server-only import, and not in app/actions.ts (a "use server" module may only export async
// functions).
export const EXPENSE_CATEGORY_NAME_MAX = 60;

// Trimmed, with every run of whitespace collapsed to one space — "  Office   rent " -> "Office rent".
export function normalizeCategoryName(raw: string): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim();
}

// The key two names are compared by: normalized AND case-insensitive — "office RENT" === "Office rent".
export function categoryNameKey(raw: string): string {
  return normalizeCategoryName(raw).toLowerCase();
}

export function categoryNameError(raw: string): string | null {
  const name = normalizeCategoryName(raw);
  if (!name) return "Category name is required.";
  if (name.length > EXPENSE_CATEGORY_NAME_MAX) return `Category name can't be longer than ${EXPENSE_CATEGORY_NAME_MAX} characters.`;
  return null;
}

// The existing category (if any) a new name would duplicate, ignoring case and extra whitespace.
export function findDuplicateCategory<T extends { name: string }>(existing: T[], raw: string): T | null {
  const key = categoryNameKey(raw);
  return existing.find((c) => categoryNameKey(c.name) === key) ?? null;
}
