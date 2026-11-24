// TRANSPORT — editing a Transport's NAME and REFERENCE (2026-11-23). PURE (no database): the server action, the form and the tests share these rules.
//   TR-number (Transport.seq)  — system-generated, NEVER editable.
//   Transporter name           — the recorded free-text name. Editable ONLY where it is what the screens actually show and nothing re-writes it:
//                                 · not for a Transport that belongs to a dispatch with a driver (the driver's name is shown; changing the recorded text would change nothing visible), and
//                                 · not for a per-line-allocated Transport (lineAllocated): saving its source purchase/dispatch re-syncs that name from the source form (lib/lineTransport.ts), so an edit here would be silently reverted.
//   Reference                  — the optional free-text reference; always editable (nothing re-writes it).
// Amount, currency, date, payments, driver, purchase / dispatch link and every balance are NOT part of this edit.
export const TRANSPORT_TEXT_MAX = 120;

export function transportNameEditable(t: { lineAllocated: boolean; driverName: string | null | undefined }): boolean {
  return !t.lineAllocated && !(t.driverName ?? "").trim();
}

export type TransportTextResult = { ok: true; value: string } | { ok: false; error: string };
export function normalizeTransportText(raw: unknown, label: string): TransportTextResult {
  if (typeof raw !== "string") return { ok: false, error: `${label} must be text.` };
  const value = raw.trim().replace(/\s+/g, " ");
  if (/[\u0000-\u001f\u007f]/.test(value)) return { ok: false, error: `${label} contains characters that are not allowed.` };
  if (value.length > TRANSPORT_TEXT_MAX) return { ok: false, error: `${label} can be at most ${TRANSPORT_TEXT_MAX} characters.` };
  return { ok: true, value };
}
