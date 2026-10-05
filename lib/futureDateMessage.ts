// The wording of the FUTURE TRANSACTION DATE POLICY error — in its own dependency-free module so
// both sides can use it: lib/futureDatePolicy.ts (server) builds the message, and the forms
// (client) recognise it to show it beside the date field. No date logic lives here.
export const FUTURE_DATE_ERROR_PREFIX = "Transaction date cannot be in the future.";

export function futureDateErrorMessage(businessDateLabel: string): string {
  return `${FUTURE_DATE_ERROR_PREFIX} Current business date is ${businessDateLabel}.`;
}

export function isFutureDateError(error: string | null | undefined): error is string {
  return typeof error === "string" && error.startsWith(FUTURE_DATE_ERROR_PREFIX);
}
