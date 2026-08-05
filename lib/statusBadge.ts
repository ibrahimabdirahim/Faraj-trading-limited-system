// The 5 tones app/globals.css's `.status` class supports (see the `.status.<tone>` rules).
export type StatusTone = "approved" | "pending" | "locked" | "missing" | "blocked";

// Best-effort mapping from a raw domain status string to one of the 5 tones — covers the
// generic draft/pending/approved/rejected/cancelled/active/inactive vocabulary reused across
// most models (DailyReport, GoodsReceipt, SupplierPayment, CurrencyConversion, CompanyExpense,
// Product, Supplier, ExpenseCategory, etc.). A table with genuinely different status semantics
// (e.g. Distribution's "submitted"/"approved" both reading as tone "pending" until the batch is
// fully "completed") should pass its own `Record<string, StatusTone>` instead of relying on this.
export function statusTone(status: string): StatusTone {
  switch (status.toLowerCase()) {
    case "approved":
    case "completed":
    case "active":
    case "success":
      return "approved";
    case "locked":
      return "locked";
    case "pending":
    case "submitted":
    case "draft":
      return "pending";
    case "rejected":
    case "cancelled":
    case "canceled":
    case "blocked":
    case "failed":
    case "inactive":
      return "blocked";
    default:
      return "missing";
  }
}
