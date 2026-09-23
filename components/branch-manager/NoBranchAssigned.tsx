import EmptyState from "@/components/shared/EmptyState";

// Shown on every /branch-manager/* page when the authenticated user is not assigned to exactly
// one branch (none, several, or "all branches"). Never guesses a branch.
export function NoBranchAssigned() {
  return <EmptyState icon="branch" title="No branch assigned" description="Your account is not assigned to exactly one branch. Ask an administrator to assign your branch under User Management." />;
}
