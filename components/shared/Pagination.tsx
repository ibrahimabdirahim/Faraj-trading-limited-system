// Pairs with lib/useLoadMore.ts's `useLoadMore` hook — the "Load more" button markup already
// used identically in PurchasesTable/PaymentsTable/GoodsReceivedTable, extracted so every table
// adopting pagination renders the same button in the same place.
export default function Pagination({ hasMore, loading, onLoadMore }: { hasMore: boolean; loading: boolean; onLoadMore: () => void }) {
  if (!hasMore) return null;
  return (
    <div style={{ display: "flex", justifyContent: "center", marginTop: 14 }}>
      <button className="btn" disabled={loading} onClick={onLoadMore}>{loading ? "Loading…" : "Load more"}</button>
    </div>
  );
}
