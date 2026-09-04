import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";

// Faraj AI — provider abstraction. The ONLY file that knows which LLM vendor (Anthropic or
// Google Gemini) is actually being called and which SDK-specific shapes/field names each one
// uses. lib/ai.ts (the layer above this) never imports either vendor SDK directly — it only
// calls chat() below and reads the same normalized response shape regardless of which provider
// answered, so every prompt, business rule, and JSON-parsing contract in lib/ai.ts stays
// completely untouched by which vendor is active.
//
// Selected via AI_PROVIDER ("anthropic" | "gemini"), defaulting to "anthropic" so existing
// deployments that don't set this var keep their exact current behavior. Switching providers
// later is a config change only — never a Faraj AI code change.

export type ProviderName = "anthropic" | "gemini";

// Mirrors what lib/ai.ts already consumed from Anthropic's own response shape (res.content /
// res.stop_reason / res.usage) — kept byte-compatible on purpose so lib/ai.ts's existing
// extraction, safeParse, and truncation-detection logic needed zero changes.
export type ProviderTextBlock = { type: "text"; text: string };
export type ProviderUsage = { input_tokens: number | null; output_tokens: number | null };
export type ProviderChatResponse = {
  content: ProviderTextBlock[];
  stop_reason: string | null;
  usage: ProviderUsage | undefined;
};

// The app's own plain conversational-turn shape (already what ConversationTurn in lib/ai.ts
// looked like) — mapped to whichever vendor-specific role/content shape internally, so lib/ai.ts
// never has to know Gemini expects "model" where Anthropic expects "assistant".
export type ProviderMessage = { role: "user" | "assistant"; content: string };

export interface AiProvider {
  readonly name: ProviderName;
  isConfigured(): boolean;
  chat(opts: { system: string; messages: ProviderMessage[]; maxTokens: number }): Promise<ProviderChatResponse>;
}

// Preserves the exact model this app already used before Gemini existed — not read from an env
// var, since nothing before this task made the Anthropic model configurable and instruction #9
// only requires Anthropic support to remain intact, not to gain new configurability it never had.
const ANTHROPIC_MODEL = "claude-sonnet-5";

class AnthropicProvider implements AiProvider {
  readonly name = "anthropic" as const;

  private client(): Anthropic | null {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return null;
    return new Anthropic({ apiKey });
  }

  isConfigured(): boolean {
    return !!process.env.ANTHROPIC_API_KEY;
  }

  async chat(opts: { system: string; messages: ProviderMessage[]; maxTokens: number }): Promise<ProviderChatResponse> {
    const anthropic = this.client();
    if (!anthropic) throw new Error("Anthropic provider is not configured");
    const res = await anthropic.messages.create({
      model: ANTHROPIC_MODEL,
      max_tokens: opts.maxTokens,
      system: opts.system,
      messages: opts.messages.map((m) => ({ role: m.role, content: m.content })),
    });
    const content = res.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => ({ type: "text" as const, text: b.text }));
    return {
      content,
      stop_reason: res.stop_reason,
      usage: res.usage ? { input_tokens: res.usage.input_tokens, output_tokens: res.usage.output_tokens } : undefined,
    };
  }
}

// Free-tier-eligible, current (non-deprecated, non-preview) Flash model as of this integration —
// confirmed against Google's own published model list. Always overridable via GEMINI_MODEL so
// this default is never a hard lock-in as Google's model lineup moves on.
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash";

class GeminiProvider implements AiProvider {
  readonly name = "gemini" as const;

  private client(): GoogleGenAI | null {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return null;
    return new GoogleGenAI({ apiKey });
  }

  isConfigured(): boolean {
    return !!process.env.GEMINI_API_KEY;
  }

  async chat(opts: { system: string; messages: ProviderMessage[]; maxTokens: number }): Promise<ProviderChatResponse> {
    const ai = this.client();
    if (!ai) throw new Error("Gemini provider is not configured");
    const model = process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;

    const res = await ai.models.generateContent({
      model,
      // Gemini has no separate "assistant" role — the model's own prior turns are role "model".
      contents: opts.messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
      config: {
        systemInstruction: opts.system,
        maxOutputTokens: opts.maxTokens,
        // Gemini 3.x models think by default, and thinking tokens are drawn from the SAME
        // maxOutputTokens budget as the visible answer — found via live testing: an unconfigured
        // call to gemini-3.5-flash silently burned ~90 of a 100-token budget on invisible
        // "thoughtsTokenCount" before writing a single character of the actual JSON answer, so
        // every one of this app's already-tuned budgets (200/500/2000/2400) would truncate almost
        // every real response. Disabled outright: Faraj AI's prompts are structured business
        // Q&A/JSON-schema tasks, not the kind of open-ended reasoning thinking mode is for, and
        // gemini-3.5-flash fully honors 0 (confirmed live: 0 thoughtsTokenCount, finishReason
        // "STOP", complete output) — this is what keeps the existing per-function token budgets
        // meaningful without having to re-tune every one of them for a second, invisible cost.
        thinkingConfig: { thinkingBudget: 0 },
      },
    });

    const candidate = res.candidates?.[0];
    const text = candidate?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    const finishReason = candidate?.finishReason ?? null;
    // Normalized to Anthropic's own "max_tokens" value so parseFailureMessage() in lib/ai.ts (a
    // single, provider-agnostic check) keeps distinguishing "truncated" from "malformed" for
    // Gemini too, with zero changes to that function.
    const stopReason = finishReason === "MAX_TOKENS" ? "max_tokens" : finishReason;

    // Per explicit instruction: if Gemini omits a token count, store null — never fabricate 0.
    const inputTokens = typeof res.usageMetadata?.promptTokenCount === "number" ? res.usageMetadata.promptTokenCount : null;
    const outputTokens = typeof res.usageMetadata?.candidatesTokenCount === "number" ? res.usageMetadata.candidatesTokenCount : null;

    return {
      content: text ? [{ type: "text", text }] : [],
      stop_reason: stopReason,
      usage: res.usageMetadata ? { input_tokens: inputTokens, output_tokens: outputTokens } : undefined,
    };
  }
}

const anthropicProvider = new AnthropicProvider();
const geminiProvider = new GeminiProvider();

// AI_PROVIDER selects which vendor is active; unset/unrecognized values default to "anthropic" so
// every existing deployment (none of which set this var before today) keeps behaving exactly as
// it did before Gemini support existed.
export function getActiveProvider(): AiProvider {
  const selected = (process.env.AI_PROVIDER || "anthropic").trim().toLowerCase();
  return selected === "gemini" ? geminiProvider : anthropicProvider;
}
