"use client";
import { useState } from "react";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import type { UsedFilters } from "./StatementWorkspace";

// Print/Download PDF/Download Excel for the WHOLE statement ledger — one continuous table
// covering every entity shown on screen (or just the one entity, when a specific
// supplier/branch was picked), never a per-entity button. Print uses the browser's own print
// dialog against the on-screen markup (same as everywhere else in the app); PDF/Excel post to
// app/api/statement/export, which never trusts client-supplied figures for a financial document —
// either the exact filters already used to generate the on-screen view (re-derived server-side
// via getSupplierStatement/getAllSuppliersStatement/getBranchStatement/getAllBranchesStatement),
// or, when viewing a saved statement (savedStatementId set), the locked snapshot itself.
export default function StatementExportButtons({ kind, usedFilters, savedStatementId }: { kind: "supplier" | "branch" | "declarer" | "customer"; usedFilters: UsedFilters; savedStatementId?: string }) {
  const [busy, setBusy] = useState<"pdf" | "excel" | "csv" | null>(null);

  async function download(format: "pdf" | "excel" | "csv") {
    setBusy(format);
    try {
      const res = await fetch("/api/statement/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(savedStatementId ? { kind, format, savedStatementId } : { kind, format, ...usedFilters }),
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
      const ext = format === "excel" ? "xlsx" : format === "csv" ? "csv" : "pdf";
      a.download = `${kind}-statement${!savedStatementId && usedFilters.view === "summary" ? "-summary" : ""}.${ext}`;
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
    <div className="statement-actions no-print">
      <button type="button" className="btn" onClick={() => window.print()}><Icon name="file" size={14} className="ico" />Print</button>
      {/* PDF/Excel/CSV all post to app/api/statement/export, which re-derives the SAME
          getXStatement/getAllXsStatement + buildCrossCurrencyLedgerRows data every kind's
          on-screen table already renders from (2026-09-14 — extended to cover declarer/customer,
          previously Supplier/Branch-only). One data source, four presentations — never a second
          calculation for the export. */}
      <button type="button" className="btn" disabled={busy !== null} onClick={() => download("pdf")}>
        <Icon name="file" size={14} className="ico" />{busy === "pdf" ? "Preparing…" : "PDF"}
      </button>
      <button type="button" className="btn" disabled={busy !== null} onClick={() => download("excel")}>
        <Icon name="file" size={14} className="ico" />{busy === "excel" ? "Preparing…" : "Excel"}
      </button>
      <button type="button" className="btn" disabled={busy !== null} onClick={() => download("csv")}>
        <Icon name="file" size={14} className="ico" />{busy === "csv" ? "Preparing…" : "CSV"}
      </button>
    </div>
  );
}
