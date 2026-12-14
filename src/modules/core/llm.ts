import { anthropic } from "@ai-sdk/anthropic";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModelV1 } from "ai";
import { generateObject } from "ai";
import type { z } from "zod";

export type LlmPart = { type: "text"; text: string } | { type: "file"; data: Uint8Array; mimeType: string };

export interface Llm {
  /** Zod şemasına uyan yapılandırılmış çıktı. Şemaya uymazsa hata fırlatır; çağıran ayrıca doğrular. */
  generate<T>(args: { schema: z.ZodType<T, z.ZodTypeDef, unknown>; system: string; parts: LlmPart[]; model: "fast" | "smart" }): Promise<T>;
}

const MODELS = {
  fast: process.env.AI_MODEL_FAST ?? "claude-haiku-5-5", // kural cümleleri
  smart: process.env.AI_MODEL_SMART ?? "claude-sonnet-5-5", // PDF belge okuma
};

/**
 * Özel (self-hosted) model: LLM_BASE_URL (vLLM / Ollama / llama.cpp, OpenAI uyumlu uç) tanımlıysa
 * HİÇBİR istek Anthropic'e gitmez; model adları AI_MODEL_* ile verilir. Yönetici bilinçli olarak
 * ayarlamadıkça dış sağlayıcı kullanılmaz (LLM_BASE_URL boşsa varsayılan Claude).
 */
export const privateLlmEnabled = () => !!process.env.LLM_BASE_URL;
export const aiConfigured = () => privateLlmEnabled() || !!process.env.ANTHROPIC_API_KEY;
export function languageModel(name: string): LanguageModelV1 {
  if (!privateLlmEnabled()) return anthropic(name);
  return createOpenAICompatible({ name: "private", baseURL: process.env.LLM_BASE_URL!, apiKey: process.env.LLM_API_KEY })(name);
}

/** Vercel AI SDK üzerinden Claude (veya özel model). temperature 0: çıkarımda tekrarlanabilirlik. */
export class AnthropicLlm implements Llm {
  async generate<T>(a: { schema: z.ZodType<T, z.ZodTypeDef, unknown>; system: string; parts: LlmPart[]; model: "fast" | "smart" }): Promise<T> {
    const { object } = await generateObject({
      model: languageModel(MODELS[a.model]),
      schema: a.schema,
      system: a.system,
      temperature: 0,
      messages: [{ role: "user", content: a.parts }],
    });
    return object as T;
  }
}
