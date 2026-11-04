// Pure classification of the DEPLOYED git commit, for the read-only production reconciliation (scripts/reconcileGeneralReport.ts). No imports, no `server-only`, no database.
// Render exposes the deployed commit as RENDER_GIT_COMMIT (full SHA, build and runtime). The two lists below were derived from git history: the commits that contain the historical-rate valuation
// (lib/rateResolution.ts, getExpenseEndingBalanceBreakdown, getTransportOutstandingHistorical) and the most recent commits before it (which do not). Any other SHA is "unknown" — never "older".
export const CALC_PRESENT_COMMITS = ["9e99356", "857e4e2", "2ae7f4b"];
export const CALC_ABSENT_COMMITS = ["506d58a", "39be7ae", "5e0f0b2", "0004d27", "f2cf27d", "dc3a90a", "82da437", "99f41c7", "f4864f2", "73029c3", "4e7358a", "9b88447"];

export type DeployVerdict = "current" | "older" | "unknown-commit" | "no-metadata";
export type DeployVerification = { sha: string | null; verdict: DeployVerdict; message: string };

const matches = (sha: string, list: string[]) => list.some((c) => sha.toLowerCase().startsWith(c));

export function classifyDeployedCommit(sha: string | null | undefined): DeployVerification {
  const s = (sha ?? "").trim();
  if (!/^[0-9a-f]{7,40}$/i.test(s)) return { sha: null, verdict: "no-metadata", message: "no deployment metadata (RENDER_GIT_COMMIT is not set) — the deployed commit cannot be established from this shell" };
  if (matches(s, CALC_PRESENT_COMMITS)) return { sha: s, verdict: "current", message: `deployed commit ${s.slice(0, 7)} contains the historical-rate General Report valuation` };
  if (matches(s, CALC_ABSENT_COMMITS)) return { sha: s, verdict: "older", message: `deployed commit ${s.slice(0, 7)} PREDATES the historical-rate General Report valuation` };
  return { sha: s, verdict: "unknown-commit", message: `deployed commit ${s.slice(0, 7)} is not in the known list — it cannot be classified as older or newer from the SHA alone` };
}
