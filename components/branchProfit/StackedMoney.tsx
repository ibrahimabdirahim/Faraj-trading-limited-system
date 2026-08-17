"use client";
import { fmt } from "@/lib/format";

// Same 4-tier thresholds as ReportPreview.tsx's scoreColor — reused here so a branch's Score
// reads the same everywhere it appears in the app.
export function scoreColor(score: number): string {
  if (score >= 85) return "var(--good)";
  if (score >= 65) return "var(--info)";
  if (score >= 40) return "var(--warn)";
  return "var(--crit)";
}

// Shared cell shape for Opening Balance / Monthly Profit/Loss / Balance After — CDF and USD
// stacked in one cell (never blended into a single number), each colored by its OWN sign
// independently (never the whole cell one color), negative shown in red exactly like every
// other money figure in this app. `signed` prefixes a "+" on a non-negative amount, for the
// columns that are explicitly a delta (Monthly Profit/Loss) rather than a balance.
export function StackedMoney({ cdf, usd, signed = false }: { cdf: number; usd: number; signed?: boolean }) {
  const prefix = (n: number) => (signed && n >= 0 ? "+" : "");
  return (
    <div style={{ lineHeight: 1.5 }}>
      <div style={{ color: cdf < 0 ? "var(--crit)" : undefined }}><b>{prefix(cdf)}{fmt(cdf)} CDF</b></div>
      <div style={{ color: usd < 0 ? "var(--crit)" : undefined }}><b>{prefix(usd)}${fmt(usd)}</b></div>
    </div>
  );
}
