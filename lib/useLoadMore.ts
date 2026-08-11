"use client";
import { useState } from "react";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import { toast } from "@/lib/toast";

// Generalizes the "Load more" pagination pattern already hand-written identically in
// PurchasesTable/PaymentsTable/GoodsReceivedTable (each fetches `{items, hasMore}` from a
// Server Action keyed by the current row count, appends, and repeats) into one reusable hook.
export function useLoadMore<T>({
  initialItems, pageSize, fetchPage,
}: {
  initialItems: T[];
  pageSize: number;
  fetchPage: (offset: number) => Promise<{ items: T[]; hasMore: boolean }>;
}) {
  const [items, setItems] = useState(initialItems);
  const [hasMore, setHasMore] = useState(initialItems.length >= pageSize);
  const [loading, setLoading] = useState(false);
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
  }

  async function loadMore() {
    setLoading(true);
    try {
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

  return { items, setItems, hasMore, loading, loadMore };
}
