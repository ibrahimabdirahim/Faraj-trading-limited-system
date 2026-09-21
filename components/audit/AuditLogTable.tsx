"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import type { SortDir } from "@/lib/useSortableRows";
import { useEffect, useRef, useState } from "react";
import Icon from "@/components/shared/Icon";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import EntityFilter from "@/components/shared/EntityFilter";
import StatusBadge from "@/components/shared/StatusBadge";
import Pagination from "@/components/shared/Pagination";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { toast } from "@/lib/toast";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import { getAuditLogPage, getAuditLogExportRows, type AuditLogRow } from "@/app/actions";
import { formatLocalDate, formatLocalTime } from "@/lib/timezone";

const ACTION_TONE: Record<string, "approved" | "pending" | "blocked" | "missing"> = {
  create: "approved", approve: "approved", confirm: "approved",
  update: "pending", edit: "pending", submit: "pending", unapprove: "pending",
  delete: "blocked", reject: "blocked", cancel: "blocked",
};

const FILTER_DEFAULTS = { q: "", userId: "all", action: "all", entity: "all", from: "", to: "" };

export default function AuditLogTable({
  initialItems, initialHasMore, users, actionOptions, entityOptions, tz,
}: {
  initialItems: AuditLogRow[]; initialHasMore: boolean;
  users: { id: string; name: string }[]; actionOptions: string[]; entityOptions: string[];
  tz: string;
}) {
  const [{ q, userId, action, entity, from, to }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);
  const [items, setItems] = useState(initialItems);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [loading, setLoading] = useState(false);
  const isFirstRun = useRef(true);
  // Sorting is done by the SERVER (this list is filtered and paged in the database) — a header
  // click re-queries page 1 in the new order, exactly like changing a filter. null = the default
  // order (newest first). First click ascending, next descending.
  const [sort, setSort] = useState<{ key: string; dir: SortDir } | null>(null);
  const onSort = (key: string) => setSort((prev) => (prev?.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  const h = makeSortableHeader(sort?.key ?? null, sort?.dir ?? "asc", onSort);

  const currentFilters = {
    search: q || undefined, userId: userId !== "all" ? userId : undefined,
    action: action !== "all" ? action : undefined, entity: entity !== "all" ? entity : undefined,
    from: from || undefined, to: to || undefined,
  };

  // Re-fetch from the start whenever a filter changes — this table can have thousands of rows,
  // so filtering happens server-side (unlike the smaller lists elsewhere in the app that filter
  // client-side over an already-fully-loaded array).
  useEffect(() => {
    if (isFirstRun.current) { isFirstRun.current = false; return; }
    let cancelled = false;
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const page = await getAuditLogPage(0, currentFilters, sort);
        if (!cancelled) { setItems(page.items); setHasMore(page.hasMore); }
      } catch (err) {
        if (isNextRedirectError(err)) throw err;
        if (!isStaleActionError(err)) toast("Could not load audit log", "Something went wrong. Please try again.", "err");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, userId, action, entity, from, to, sort]);

  async function loadMore() {
    setLoading(true);
    try {
      const page = await getAuditLogPage(items.length, currentFilters, sort);
      setItems((prev) => [...prev, ...page.items]);
      setHasMore(page.hasMore);
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not load more", "Something went wrong. Please try again.", "err");
    } finally {
      setLoading(false);
    }
  }

  const active = !!(q || userId !== "all" || action !== "all" || entity !== "all" || from || to);
  const exportColumns = ["Date", "Time", "Actor", "Role", "Action", "Entity", "Detail", "Target User", "Branch", "IP Address"];
  const toExportRow = (r: AuditLogRow) => [formatLocalDate(r.createdAt, tz), formatLocalTime(r.createdAt, tz, { withZone: true }), r.actorName, r.role || "—", r.action, r.entity || "—", r.detail, r.targetUserName || "—", r.branchName || "—", r.ipAddress || "—"];
  // Never exports just `items` (whatever's currently loaded/paginated) — fetchRows re-queries the
  // complete filtered dataset fresh, on every export click, so CSV/Excel/PDF always match the
  // real total, not just the page(s) loaded so far. See ExportToolbar's own comment on `fetchRows`.
  const exportRows = items.map(toExportRow);
  const fetchAllRows = () => getAuditLogExportRows(currentFilters).then((rows) => rows.map(toExportRow));

  return (
    <>
      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ minWidth: 220 }}>
            <label className="field-label">Search</label>
            <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Detail or entity…" />
          </div>
          <div className="fg" style={{ minWidth: 160 }}>
            <label className="field-label">Actor</label>
            <EntityFilter value={userId} onChange={(v) => setFilter("userId", v)} allLabel="Anyone" options={users.map((u) => ({ value: u.id, label: u.name }))} />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">Action</label>
            <EntityFilter value={action} onChange={(v) => setFilter("action", v)} allLabel="Any action" options={actionOptions.map((a) => ({ value: a, label: a.charAt(0).toUpperCase() + a.slice(1) }))} />
          </div>
          <div className="fg" style={{ minWidth: 160 }}>
            <label className="field-label">Entity</label>
            <EntityFilter value={entity} onChange={(v) => setFilter("entity", v)} allLabel="Any entity" options={entityOptions.map((e) => ({ value: e, label: e }))} />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">From</label>
            <input type="date" className="field" value={from} max={to || undefined} onChange={(e) => setFilter("from", e.target.value)} />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">To</label>
            <input type="date" className="field" value={to} min={from || undefined} onChange={(e) => setFilter("to", e.target.value)} />
          </div>
          {active && <button className="btn" onClick={resetFilters}><Icon name="x" size={14} className="ico" />Reset filters</button>}
          {items.length > 0 && <ExportToolbar filename="audit-log" title="Audit Log" columns={exportColumns} rows={exportRows} fetchRows={fetchAllRows} />}
        </div>
      </div>

      {items.length === 0 ? (
        <EmptyState icon="history" title={loading ? "Loading…" : "No audit log entries match these filters"} />
      ) : (
        <div className={`card table-wrap${loading ? " loading" : ""}`}>
          <table>
            <thead><tr>{h("When", "when")}{h("Actor", "actor")}{h("Role", "role")}{h("Action", "action")}{h("Entity", "entity")}{h("Detail", "detail")}{h("Branch", "branch")}{h("IP", "ip")}</tr></thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id}>
                  <td className="t-sub" style={{ whiteSpace: "nowrap" }}>{formatLocalDate(r.createdAt, tz)}<div className="t-sub" style={{ fontSize: 10.5 }}>{formatLocalTime(r.createdAt, tz, { withZone: true })}</div></td>
                  <td className="t-name">{r.actorName}{r.targetUserName && <div className="t-sub">→ {r.targetUserName}</div>}</td>
                  <td className="t-sub">{r.role || "—"}</td>
                  <td><StatusBadge status={r.action} tone={ACTION_TONE[r.action] ?? "missing"} label={r.action.charAt(0).toUpperCase() + r.action.slice(1)} /></td>
                  <td className="t-sub">{r.entity || "—"}</td>
                  <td className="t-sub audit-detail-cell">{r.detail}</td>
                  <td className="t-sub">{r.branchName || "—"}</td>
                  <td className="t-sub" style={{ fontFamily: "var(--mono)", fontSize: 11 }}>{r.ipAddress || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} />
    </>
  );
}
