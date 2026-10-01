// Client-side helpers shared across the Reports workspace (toolbar, full-page preview, All
// Reports history) — kept in one place so every download/print/share entry point stays in sync
// rather than drifting apart.
import { toast } from "@/lib/toast";

// myBranches is a plain string ("1" or "") rather than boolean so this type stays a flat
// Record<string,string> — ReportWorkspaceClient passes it straight into the generateReport
// Server Action, which builds a URLSearchParams from it exactly like every other field.
export type ReportFilterState = { from: string; to: string; branchId: string; myBranches: string; supplierId: string; declarerId: string; customerId: string; status: string; currency: string; includeInactive: string; view?: string };

export function toQueryString(filters?: ReportFilterState): string {
  if (!filters) return "";
  const p = new URLSearchParams();
  if (filters.from) p.set("from", filters.from);
  if (filters.to) p.set("to", filters.to);
  if (filters.branchId) p.set("branchId", filters.branchId);
  if (filters.myBranches) p.set("myBranches", filters.myBranches);
  if (filters.supplierId) p.set("supplierId", filters.supplierId);
  if (filters.declarerId) p.set("declarerId", filters.declarerId);
  if (filters.customerId) p.set("customerId", filters.customerId);
  if (filters.status) p.set("status", filters.status);
  if (filters.currency) p.set("currency", filters.currency);
  if (filters.includeInactive) p.set("includeInactive", filters.includeInactive);
  if (filters.view) p.set("view", filters.view);
  const s = p.toString();
  return s ? `?${s}` : "";
}

function filenameFromHeader(contentDisposition: string | null, fallback: string): string {
  const match = contentDisposition?.match(/filename="?([^"]+)"?/);
  return match?.[1] ?? fallback;
}

const EXT: Record<"excel" | "pdf" | "csv", string> = { excel: "xlsx", pdf: "pdf", csv: "csv" };
const LABEL: Record<"excel" | "pdf" | "csv", string> = { excel: "Excel", pdf: "PDF", csv: "CSV" };

// Fetches the file ourselves instead of just pointing an <a download> at the API route — that
// older approach couldn't tell a real file apart from a failed request (e.g. an expired
// session), so the browser would happily "download" the JSON error body as a fake report.
// A historyId re-downloads the exact locked snapshot from Report History instead of
// recomputing against live (possibly since-changed) data — the filters argument is ignored
// when it's present.
export async function downloadReport(opts: { slug: string; kind: "excel" | "pdf" | "csv"; filters?: ReportFilterState; historyId?: string; title: string }): Promise<void> {
  const { slug, kind, filters, historyId, title } = opts;
  try {
    const qs = historyId ? `?historyId=${encodeURIComponent(historyId)}` : toQueryString(filters);
    const res = await fetch(`/api/reports/${slug}/${kind}${qs}`);
    if (res.status === 401) {
      toast("Session expired", "Please sign in again to download this report.", "err");
      window.location.href = "/os";
      return;
    }
    if (!res.ok) {
      toast("Download failed", "Could not generate the file. Please try again.", "err");
      return;
    }
    const blob = await res.blob();
    const filename = filenameFromHeader(res.headers.get("Content-Disposition"), `${slug}-report.${EXT[kind]}`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast(title, `Downloaded ${LABEL[kind]}`);
  } catch {
    toast("Download failed", "A network error occurred. Please try again.", "err");
  }
}

export function printReportUrl(slug: string, opts: { filters?: ReportFilterState; historyId?: string }): string {
  const qs = opts.historyId ? `?historyId=${encodeURIComponent(opts.historyId)}` : toQueryString(opts.filters);
  return `/print/${slug}${qs}`;
}

// Share = copy a link back into this app (still requires being signed in, like everything
// else here) plus the native share sheet where the browser supports it. There's no
// email/external delivery — that's the separate, deliberately-disabled "Email Report" button.
export async function shareReport(historyId: string, title: string): Promise<void> {
  const url = `${window.location.origin}/reports/history/${historyId}`;
  if (navigator.share) {
    try {
      await navigator.share({ title, url });
      return;
    } catch {
      // user cancelled the share sheet — fall through to clipboard copy below is unnecessary,
      // just stop silently rather than double-prompting.
      return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast("Link copied", "Share this link with anyone signed in to Faraj OS.");
  } catch {
    toast("Could not copy link", "Your browser blocked clipboard access.", "err");
  }
}
