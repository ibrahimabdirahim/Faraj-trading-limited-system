"use client";
import { useEffect, useRef } from "react";
import { isFutureDateError } from "@/lib/futureDateMessage";

// The future-date error, shown directly under the transaction-date field it is about
// (2026-10-05 FUTURE TRANSACTION DATE POLICY). Each form passes its ordinary `error` state: this
// renders only when that error is the server's future-date message, and brings itself into view —
// on a long form the Save button is far below the date field. The form's own error line near the
// Save button is left as it is. Presentation only: the server decides, this never validates,
// and the chosen date is never changed here.
export default function DateFieldError({ error }: { error: string | null | undefined }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const show = isFutureDateError(error);
  useEffect(() => {
    if (show) ref.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [show, error]);
  if (!show) return null;
  return <p ref={ref} role="alert" className="date-field-error">{error}</p>;
}
