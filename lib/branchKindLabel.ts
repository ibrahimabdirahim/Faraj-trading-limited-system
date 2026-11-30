// Display name of a branch transaction kind. The "Branch Payment" VALUE (filters, URLs, ledger logic, database model) is unchanged; users see "Cash Collection" (2026-11-28 rename). Client-safe.
export const branchKindLabel = (kind: string): string => (kind === "Branch Payment" ? "Cash Collection" : kind);
