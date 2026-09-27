// Expense form limits (2026-09-27 "Expense Settlement") — shared by the client form and the server
// validation (app/actions.ts) so the two can never disagree. Pure constants, no server-only import,
// and NOT in app/actions.ts: a "use server" module may only export async functions.
export const EXPENSE_NOTES_MAX = 500;
// General Expense's optional free-text description (an Expense Settlement has none — its category is the description).
export const EXPENSE_DESCRIPTION_MAX = 200;
