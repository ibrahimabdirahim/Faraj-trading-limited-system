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
