"use client";
import { useEffect, useState, type SetStateAction } from "react";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import { toast } from "@/lib/toast";

// Generalizes the "Load more" pagination pattern already hand-written identically in
// PurchasesTable/PaymentsTable/GoodsReceivedTable (each fetches `{items, hasMore}` from a
// Server Action keyed by the current row count, appends, and repeats) into one reusable hook.
//
// `filters` (optional) — the table's currently ACTIVE filters, or null/undefined when none is set.
// The table's own client-side filter only ever sees rows already loaded into the browser, so once
// a list is longer than one page a search would silently miss every older record. While filters
// are active AND unloaded rows still exist, this hook therefore fetches the matching rows from the
// server (the same filter definition each table's totals/export already use) and pages through
// THOSE with "Load more". A list that is already fully loaded never makes the extra request —
// client-side filtering over the complete set is already complete.
export function useLoadMore<T, F = Record<string, string | undefined>>({
  initialItems, pageSize, fetchPage, filters,
}: {
  initialItems: T[];
  pageSize: number;
  fetchPage: (offset: number, filters?: F) => Promise<{ items: T[]; hasMore: boolean }>;
  filters?: F | null;
}) {
  const [items, setItems] = useState(initialItems);
  const [hasMore, setHasMore] = useState(initialItems.length >= pageSize);
  const [loading, setLoading] = useState(false);
  // Server-matched rows for the active filters (see `filters` above); null = none fetched.
  const [matched, setMatched] = useState<{ key: string; items: T[]; hasMore: boolean } | null>(null);
  // Tracks which `initialItems` reference `items`/`hasMore` were last derived from — the
  // render-time "adjust state on prop change" pattern (not an effect: setState during render,
  // when the prop actually changed, bails out and re-renders immediately with no flicker,
  // and avoids a cascading-render effect the project's lint rules reject). Without this,
  // `router.refresh()` after a create/edit/approve/delete re-renders the Server Component
  // parent with fresh `initialItems`, but this hook's own state — seeded once on mount —
  // would otherwise never pick it up, silently making the refresh a no-op for the visible
  // list. Any in-progress "Load more" pagination resets to the fresh page 1, which is the
  // correct behavior after a mutation, not a bug to work around.
  const [syncedFrom, setSyncedFrom] = useState(initialItems);
  if (syncedFrom !== initialItems) {
    setSyncedFrom(initialItems);
    setItems(initialItems);
    setHasMore(initialItems.length >= pageSize);
    setMatched(null);
  }

  const filterKey = filters ? JSON.stringify(filters) : "";
  const needsServerSearch = !!filterKey && hasMore;
  useEffect(() => {
    if (!needsServerSearch) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const page = await fetchPage(0, filters ?? undefined);
        if (!cancelled) setMatched({ key: filterKey, items: page.items, hasMore: page.hasMore });
      } catch (err) {
        if (isNextRedirectError(err)) throw err;
        if (isStaleActionError(err)) return reloadForStaleAction();
      }
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
    // `filters` is represented by filterKey; syncedFrom re-runs the search after a refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsServerSearch, filterKey, syncedFrom]);
  // Until the server answers for THESE filters, keep showing the loaded rows (the previous
  // behaviour) rather than an empty table.
  const serverMatched = needsServerSearch && matched?.key === filterKey ? matched : null;

  async function loadMore() {
    setLoading(true);
    try {
      if (serverMatched) {
        const page = await fetchPage(serverMatched.items.length, filters ?? undefined);
        setMatched((prev) => (prev && prev.key === serverMatched.key ? { ...prev, items: [...prev.items, ...page.items], hasMore: page.hasMore } : prev));
        return;
      }
      const page = await fetchPage(items.length);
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

  // A row removed/edited in place by the table must change in whichever list is on screen.
  function setVisibleItems(action: SetStateAction<T[]>) {
    const apply = (prev: T[]) => (typeof action === "function" ? (action as (p: T[]) => T[])(prev) : action);
    setItems(apply);
    setMatched((prev) => (prev ? { ...prev, items: apply(prev.items) } : prev));
  }

  return { items: serverMatched ? serverMatched.items : items, setItems: setVisibleItems, hasMore: serverMatched ? serverMatched.hasMore : hasMore, loading, loadMore };
}
