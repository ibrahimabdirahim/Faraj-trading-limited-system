"use client";
import { useState } from "react";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

// Row actions for the Saved Statements list — View navigates to the locked snapshot's own page;
// PDF/Excel download directly from the row (same POST-and-blob-download pattern as
// StatementExportButtons, just keyed by savedStatementId instead of live filters); Print
// navigates to the view page with ?autoprint=1, which triggers window.print() on load — there is
// no separate print route for Statement of Account (unlike the older Reports Center), so this
// reuses the same on-screen, already print-styled markup.
export default function SavedStatementRowActions({ id, kind }: { id: string; kind: "supplier" | "branch" }) {
  const [busy, setBusy] = useState<"pdf" | "excel" | null>(null);

  async function download(format: "pdf" | "excel") {
    setBusy(format);
    try {
      const res = await fetch("/api/statement/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, format, savedStatementId: id }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast("Export failed", body.error ?? "Something went wrong. Please try again.", "err");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${kind === "supplier" ? "supplier-statement" : "branch-statement"}.${format === "excel" ? "xlsx" : "pdf"}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Export failed", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      <Link href={`/reports/statement-history/${id}`} className="icon-btn" title="View" aria-label="View"><Icon name="eye" size={15} /></Link>
      <button type="button" className="icon-btn" title="Download PDF" aria-label="Download PDF" disabled={busy !== null} onClick={() => download("pdf")}><Icon name="file" size={15} /></button>
      <button type="button" className="icon-btn" title="Download Excel" aria-label="Download Excel" disabled={busy !== null} onClick={() => download("excel")}><Icon name="file" size={15} /></button>
      <Link href={`/reports/statement-history/${id}?autoprint=1`} className="icon-btn" title="Print" aria-label="Print"><Icon name="printer" size={15} /></Link>
    </div>
  );
}
