// Single source of truth for a task category's icon/color identity — mirrors
// goalCategoryMeta.ts's exact shape (minus autoTrackable, a Goal-only concept). Reused by
// TasksBoard, TaskCategoryPanel, CreateTaskWizard, and the task detail page, so a category's
// look is defined exactly once.
import {
  ClipboardList, Wallet, Handshake, Package, Building2, Truck, Users, Settings, Target, FileText, Bell,
  type LucideIcon,
} from "lucide-react";
import type { TaskCategory } from "@/lib/taskTypes";

export type TaskCategoryMeta = {
  label: string;
  icon: LucideIcon;
  color: string; // CSS var(), e.g. "var(--good)"
  softColor: string; // CSS var(), e.g. "var(--good-soft)"
  description: string;
};

// Color tokens: every one reused from what the Goals redesign already added — zero new tokens
// needed here. "Business Goals" is a pure classification tag, independent of a task's own
// `goalId` "Related Business Goal" link (see its description below) — the two are unrelated
// fields that happen to share a name.
export const TASK_CATEGORY_META: Record<TaskCategory, TaskCategoryMeta> = {
  reports: {
    label: "Reports", icon: ClipboardList, color: "var(--info)", softColor: "var(--info-soft)",
    description: "Daily report follow-ups and submission tracking",
  },
  finance: {
    label: "Finance", icon: Wallet, color: "var(--good)", softColor: "var(--good-soft)",
    description: "Cash, payments, and other financial follow-ups",
  },
  suppliers: {
    label: "Suppliers", icon: Handshake, color: "var(--brand)", softColor: "var(--brand-soft)",
    description: "Supplier payments, purchases, and relationship follow-ups",
  },
  inventory: {
    label: "Inventory", icon: Package, color: "var(--chart-4)", softColor: "var(--amber-soft)",
    description: "Stock checks, restocking, and warehouse follow-ups",
  },
  branches: {
    label: "Branches", icon: Building2, color: "var(--cdf)", softColor: "var(--cdf-soft)",
    description: "Branch performance and operational follow-ups",
  },
  distribution: {
    label: "Distribution", icon: Truck, color: "var(--cyan)", softColor: "var(--cyan-soft)",
    description: "Product distribution and delivery follow-ups",
  },
  staff: {
    label: "Staff", icon: Users, color: "var(--gold)", softColor: "var(--gold-soft)",
    description: "Team and staffing follow-ups",
  },
  operations: {
    label: "Operations", icon: Settings, color: "var(--slate)", softColor: "var(--slate-soft)",
    description: "General operational and process follow-ups",
  },
  "business-goals": {
    label: "Business Goals", icon: Target, color: "var(--chart-7)", softColor: "var(--surface-2)",
    description: "A classification tag for strategy-related work — independent of linking a specific goal below",
  },
  general: {
    label: "General", icon: FileText, color: "var(--muted)", softColor: "var(--surface-2)",
    description: "Anything that doesn't fit a more specific category",
  },
  "custom-reminder": {
    label: "Custom Reminder", icon: Bell, color: "var(--warn)", softColor: "var(--warn-soft)",
    description: "A personal or business reminder, lighter than a full task",
  },
};

// Display/selection order for the create wizard's category grid and the category filter panel.
export const SELECTABLE_TASK_CATEGORIES: TaskCategory[] = [
  "reports", "finance", "suppliers", "inventory", "branches",
  "distribution", "staff", "operations", "business-goals", "general", "custom-reminder",
];
