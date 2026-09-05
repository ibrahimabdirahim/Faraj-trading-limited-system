import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";
import { getNotificationHistoryPage } from "@/lib/notifications";
import NotificationHistoryTable from "@/components/layout/NotificationHistoryTable";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

// Every notification a user has ever received (never deleted) — the dropdown in Topbar.tsx only
// ever shows the latest 20, so this is the "history" side of that pattern (Phase 2 Item 7).
// No module permission gate: notifications belong to the signed-in user, same as the dropdown.
export default async function NotificationsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const { items } = await getNotificationHistoryPage(user.id, 0, PAGE_SIZE);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">Notifications</div>
          <div className="page-sub">Your complete notification history, newest first</div>
        </div>
      </div>
      <NotificationHistoryTable initialItems={items} />
    </>
  );
}
