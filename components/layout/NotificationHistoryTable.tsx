"use client";
import { useRouter } from "next/navigation";
import EmptyState from "@/components/shared/EmptyState";
import Pagination from "@/components/shared/Pagination";
import { useLoadMore } from "@/lib/useLoadMore";
import { getNotificationHistoryPageAction, markNotificationRead, markAllNotificationsRead } from "@/app/actions";
import { timeAgo } from "@/lib/format";

export type NotificationHistoryRow = {
  id: string; type: string; title: string; body: string;
  href: string | null; readAt: Date | string | null; createdAt: Date | string;
};

const PAGE_SIZE = 50;

export default function NotificationHistoryTable({ initialItems }: {
  initialItems: NotificationHistoryRow[];
}) {
  const router = useRouter();
  const { items, setItems, hasMore, loading, loadMore } = useLoadMore<NotificationHistoryRow>({
    initialItems, pageSize: PAGE_SIZE, fetchPage: getNotificationHistoryPageAction,
  });

  const unreadCount = items.filter((n) => !n.readAt).length;

  async function onItemClick(n: NotificationHistoryRow) {
    if (!n.readAt) {
      await markNotificationRead(n.id);
      setItems((prev) => prev.map((i) => (i.id === n.id ? { ...i, readAt: new Date() } : i)));
    }
    if (n.href) router.push(n.href);
  }

  async function onMarkAllRead() {
    await markAllNotificationsRead();
    setItems((prev) => prev.map((i) => (i.readAt ? i : { ...i, readAt: new Date() })));
  }

  if (items.length === 0) {
    return <EmptyState icon="bell" title="No notifications yet" description="You'll see updates here as they happen." />;
  }

  return (
    <>
      {unreadCount > 0 && (
        <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
          <button className="btn" onClick={onMarkAllRead}>Mark all read</button>
        </div>
      )}
      <div className="card" style={{ padding: 0 }}>
        {items.map((n, i) => (
          <button
            key={n.id}
            onClick={() => onItemClick(n)}
            style={{
              display: "block", width: "100%", textAlign: "left", padding: "12px 16px",
              background: "none", border: "none", borderBottom: i < items.length - 1 ? "1px solid var(--border)" : "none",
              cursor: "pointer", opacity: n.readAt ? 0.65 : 1,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
              <span style={{ fontWeight: n.readAt ? 500 : 700, fontSize: 13.5 }}>{n.title}</span>
              <span className="t-sub" style={{ whiteSpace: "nowrap", fontSize: 11.5 }}>{timeAgo(new Date(n.createdAt))}</span>
            </div>
            {n.body && <div className="t-sub" style={{ fontSize: 12.5, marginTop: 3 }}>{n.body}</div>}
          </button>
        ))}
      </div>
      <Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} />
    </>
  );
}
