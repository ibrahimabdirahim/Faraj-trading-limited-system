"use client";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { getUserActivityExport } from "@/app/usageActions";

export default function UserActivityExport({ userId, userName }: { userId: string; userName: string }) {
  return <ExportToolbar filename="user-activity" title={`User Activity — ${userName}`} columns={["Date and time", "Activity", "Entity", "Branch", "Details"]} rows={[]} fetchRows={() => getUserActivityExport(userId)} formats={["csv", "excel", "pdf"]} />;
}
