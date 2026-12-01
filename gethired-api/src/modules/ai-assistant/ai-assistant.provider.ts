import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import { env } from "@/config/env";

export const GEMINI_FALLBACK_MODELS = [
  "gemini-2.5-flash",
  "gemini-2.0-flash",
] as const;

export const GROQ_FALLBACK_MODELS = [
  "openai/gpt-oss-20b",
  "llama-3.3-70b-versatile",
  "openai/gpt-oss-120b",
] as const;

export interface ResolvedAIProvider {
  provider: "google" | "groq" | "openai" | "fallback";
  modelName: string;
  model: LanguageModel | null;
  fallbackModels?: Array<{ provider: "google" | "groq" | "openai"; modelName: string; model: LanguageModel }>;
}

export function resolveAIProvider(override?: {
  provider?: "google" | "gemini" | "groq" | "openai" | "auto";
  modelOverride?: LanguageModel;
}): ResolvedAIProvider {
  if (override?.modelOverride) {
    return { provider: "openai", modelName: "custom-injected", model: override.modelOverride };
  }

  const preferred = (override?.provider || env.aiProvider || "auto").toLowerCase();

  const tryGoogle = (): ResolvedAIProvider | null => {
    if (!env.geminiApiKey) return null;
    const google = createGoogleGenerativeAI({ apiKey: env.geminiApiKey });
    const primaryName = env.geminiModel || "gemini-3.6-flash";
    const fallbackModels = GEMINI_FALLBACK_MODELS.filter((m) => m !== primaryName).map((name) => ({
      provider: "google" as const,
      modelName: name,
      model: google(name),
    }));
    return {
      provider: "google",
      modelName: primaryName,
      model: google(primaryName),
      fallbackModels,
    };
  };

  const tryGroq = (): ResolvedAIProvider | null => {
    if (!env.groqApiKey) return null;
    const groq = createGroq({ apiKey: env.groqApiKey });
    const primaryName = env.groqModel || "openai/gpt-oss-20b";
    const fallbackModels = GROQ_FALLBACK_MODELS.filter((m) => m !== primaryName).map((name) => ({
      provider: "groq" as const,
      modelName: name,
      model: groq(name) as unknown as LanguageModel,
    }));
    return {
      provider: "groq",
      modelName: primaryName,
      model: groq(primaryName) as unknown as LanguageModel,
      fallbackModels,
    };
  };

  const tryOpenAI = (): ResolvedAIProvider | null => {
    if (!env.openaiApiKey) return null;
    const openai = createOpenAI({ apiKey: env.openaiApiKey });
    return {
      provider: "openai",
      modelName: env.openaiModel,
      model: openai(env.openaiModel),
    };
  };

  if (preferred === "groq") {
    return tryGroq() ?? { provider: "fallback", modelName: "deterministic-fallback", model: null };
  }
  if (preferred === "google" || preferred === "gemini") {
    return tryGoogle() ?? { provider: "fallback", modelName: "deterministic-fallback", model: null };
  }
  if (preferred === "openai") {
    return tryOpenAI() ?? { provider: "fallback", modelName: "deterministic-fallback", model: null };
  }

  // `auto` mode: prioritize configured providers and chain cross-provider fallbacks
  const ordered = [tryGroq(), tryGoogle(), tryOpenAI()].filter(Boolean) as ResolvedAIProvider[];
  if (ordered.length === 0) {
    return { provider: "fallback", modelName: "deterministic-fallback", model: null };
  }

  const primary = ordered[0];
  const extraFallbacks = ordered.slice(1).flatMap((p) => [
    ...(p.model ? [{ provider: p.provider as "google" | "groq" | "openai", modelName: p.modelName, model: p.model }] : []),
    ...(p.fallbackModels || []),
  ]);

  return {
    ...primary,
    fallbackModels: [...(primary.fallbackModels || []), ...extraFallbacks],
  };
}
