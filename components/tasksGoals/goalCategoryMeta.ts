// Single source of truth for a goal category's icon/color identity — kept separate from
// lib/goalTypes.ts (which stays React-free) since lucide-react icon components are a UI concern.
// Reused by GoalsBoard, GoalCategoryPanel, CreateGoalWizard, and the goal detail page, so a
// category's look is defined exactly once.
import {
  DollarSign, Building2, TrendingDown, TrendingUp, Package, Handshake, Users, Truck, Settings, Target, Archive,
  type LucideIcon,
} from "lucide-react";
import type { GoalCategory, LegacyGoalCategory } from "@/lib/goalTypes";

export type GoalCategoryMeta = {
  label: string;
  icon: LucideIcon;
  color: string; // CSS var(), e.g. "var(--good)"
  softColor: string; // CSS var(), e.g. "var(--good-soft)"
  description: string;
  autoTrackable: boolean; // whether "Sync from live data" can ever apply to this category
  legacy?: true; // recognized for display only — never offered when creating/editing a goal
};

// Color tokens: reused wherever an existing one already fits (see app/globals.css); --gold,
// --cyan, --slate, and --amber-soft are new tokens added specifically for this palette (Team
// Performance and Distribution Growth had no existing match at all; Operational deliberately
// does NOT reuse --muted/--surface-2, which already reads as "disabled" everywhere else in the
// app — a real category needs its own color, not the inactive one).
export const GOAL_CATEGORY_META: Record<GoalCategory | LegacyGoalCategory, GoalCategoryMeta> = {
  "cash-collection": {
    label: "Cash Collection", icon: DollarSign, color: "var(--good)", softColor: "var(--good-soft)",
    description: "Increase cash collection", autoTrackable: true,
  },
  "branch-expansion": {
    label: "Branch Expansion", icon: Building2, color: "var(--info)", softColor: "var(--info-soft)",
    description: "Open new branches or expand into new locations", autoTrackable: true,
  },
  "debt-reduction": {
    label: "Debt Reduction", icon: TrendingDown, color: "var(--warn)", softColor: "var(--warn-soft)",
    description: "Reduce supplier debt, outstanding balances, or company liabilities", autoTrackable: true,
  },
  "revenue-growth": {
    label: "Revenue Growth", icon: TrendingUp, color: "var(--cdf)", softColor: "var(--cdf-soft)",
    description: "Increase sales or company revenue", autoTrackable: false,
  },
  "inventory-improvement": {
    label: "Inventory Improvement", icon: Package, color: "var(--chart-4)", softColor: "var(--amber-soft)",
    description: "Improve stock levels, reduce stock-outs, reduce dead stock", autoTrackable: false,
  },
  "supplier-management": {
    label: "Supplier Management", icon: Handshake, color: "var(--brand)", softColor: "var(--brand-soft)",
    description: "Improve supplier relationships and reduce unpaid balances", autoTrackable: false,
  },
  "team-performance": {
    label: "Team Performance", icon: Users, color: "var(--gold)", softColor: "var(--gold-soft)",
    description: "Improve employee productivity and operational performance", autoTrackable: false,
  },
  "distribution-growth": {
    label: "Distribution Growth", icon: Truck, color: "var(--cyan)", softColor: "var(--cyan-soft)",
    description: "Increase product distribution and delivery coverage", autoTrackable: false,
  },
  "operational-improvement": {
    label: "Operational Improvement", icon: Settings, color: "var(--slate)", softColor: "var(--slate-soft)",
    description: "Reduce costs, delays, errors, and improve business processes", autoTrackable: false,
  },
  custom: {
    label: "Custom Goal", icon: Target, color: "var(--chart-7)", softColor: "var(--surface-2)",
    description: "Any strategic business objective", autoTrackable: false,
  },
  // Legacy — never selectable in the create/edit wizard's category grid.
  financial: { label: "Financial (legacy)", icon: Archive, color: "var(--muted)", softColor: "var(--surface-2)", description: "A financial goal created before the category redesign", autoTrackable: false, legacy: true },
  sales: { label: "Sales (legacy)", icon: Archive, color: "var(--muted)", softColor: "var(--surface-2)", description: "A sales goal created before the category redesign", autoTrackable: false, legacy: true },
  "branch-performance": { label: "Branch Performance (legacy)", icon: Archive, color: "var(--muted)", softColor: "var(--surface-2)", description: "A branch-performance goal created before the category redesign", autoTrackable: false, legacy: true },
};

// The 10 real categories, in the exact order they should appear in the create wizard's grid and
// the category filter panel — excludes legacy entries entirely.
export const SELECTABLE_GOAL_CATEGORIES: GoalCategory[] = [
  "cash-collection", "branch-expansion", "debt-reduction", "revenue-growth", "inventory-improvement",
  "supplier-management", "team-performance", "distribution-growth", "operational-improvement", "custom",
];
