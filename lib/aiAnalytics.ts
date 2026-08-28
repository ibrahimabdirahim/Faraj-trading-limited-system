import "server-only";
// Faraj AI — Phase 8 (Analytics). The only file that writes to AiUsageLog. Deliberately isolated
// from the actual chat response path: a failure here must never surface to the user or block an
// answer — every call site wraps this in its own try/catch (see app/aiActions.ts) and this file
// never throws outward either, as a second layer of the same guarantee.
import { prisma } from "./db";
import type { AnalyticsIntent } from "./aiIntent";
import type { SectionKey } from "./aiContext";

export async function logAiUsage(input: {
  userId: string;
  intent: AnalyticsIntent;
  module: SectionKey | null;
  inputMethod: "text" | "voice";
  usedLocalOnly: boolean;
  responseMs: number;
  inputTokens?: number;
  outputTokens?: number;
  ok: boolean;
}): Promise<void> {
  try {
    await prisma.aiUsageLog.create({
      data: {
        userId: input.userId,
        intent: input.intent,
        module: input.module,
        inputMethod: input.inputMethod,
        usedLocalOnly: input.usedLocalOnly,
        responseMs: input.responseMs,
        inputTokens: input.inputTokens ?? null,
        outputTokens: input.outputTokens ?? null,
        ok: input.ok,
      },
    });
  } catch {
    // Never let a logging failure break the actual chat response — this is best-effort telemetry.
  }
}

// PLACEHOLDER per-token pricing — I could not confirm exact current Claude Sonnet 5 pricing from
// a reliable source, so these two constants are a stand-in, not a verified figure. Update them
// from Anthropic's current published pricing before trusting estimateCostUsd()'s output for any
// real budgeting decision. The raw token counts logged in AiUsageLog (inputTokens/outputTokens)
// are exact, straight from Anthropic's own API response — only this USD conversion is unverified.
const INPUT_PRICE_PER_MILLION_USD = 3; // TODO: confirm against Anthropic's current pricing page
const OUTPUT_PRICE_PER_MILLION_USD = 15; // TODO: confirm against Anthropic's current pricing page

export function estimateCostUsd(inputTokens: number, outputTokens: number): number {
  return (inputTokens / 1_000_000) * INPUT_PRICE_PER_MILLION_USD + (outputTokens / 1_000_000) * OUTPUT_PRICE_PER_MILLION_USD;
}
