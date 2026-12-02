/**
 * AI Provider Abstraction Layer
 * Gemini behind a single interface, retry logic, and monitoring
 */

import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { getAIConfig } from '../config/constants';
import { thinkingLevelFor, getExtractionThinkingLevel } from '../config/ai-models';
import { notifyAdminWarning } from '../utils/error-notifier';
import { captureError } from '../lib/error-capture';
import { withGeminiRetry } from './gemini-retry';

// Lazy initialization of API clients to avoid build-time errors
let gemini: GoogleGenAI | null = null;

/**
 * generateContent options for the media pipelines (voice, image, forwarded text and
 * corrections), spread into the request. Applies the model's declared default
 * thinking level - see getExtractionThinkingLevel - and is empty for models that
 * declare none.
 */
export function extractionConfig(modelId: string): { config?: { thinkingConfig: { thinkingLevel: ThinkingLevel } } } {
  const level = getExtractionThinkingLevel(modelId);
  return level ? { config: { thinkingConfig: { thinkingLevel: ThinkingLevel[level] } } } : {};
}

export const getGemini = () => {
  if (!gemini) {
    gemini = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || '' });
  }
  return gemini;
};

/**
 * Extra request options. Every model in the catalog is Gemini.
 */
export interface AICompletionOptions {
  /** JSON Schema the answer must follow. Also sets responseMimeType to application/json. */
  responseJsonSchema?: object;
}

/**
 * Result from AI completion request
 */
export interface AICompletionResult {
  text: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    thinkingTokens?: number;
  };
  stopReason: string;
  model: string;
  responseModel?: string;
  durationMs: number;
  thinkingLevel?: string;
}

/**
 * Send alert to admin about token ceiling hit
 */
async function alertTokenCeiling(
  model: string,
  outputTokens: number,
  maxTokens: number
): Promise<void> {
  await notifyAdminWarning(
    'AI Token Ceiling Hit',
    `Model: ${model}\nOutput tokens: ${outputTokens}/${maxTokens}\n\nThe AI response was truncated. Consider increasing AI_MAX_TOKENS.`
  );
}

/**
 * Call Gemini API with a prompt
 */
async function callGemini(prompt: string, modelId?: string, options: AICompletionOptions = {}): Promise<AICompletionResult> {
  const config = getAIConfig(modelId);

  // The model's own level, not the API default - see thinkingLevelFor().
  const thinkingLevel = thinkingLevelFor(config.MODEL_CONFIG);

  const response = await getGemini().models.generateContent({
    model: config.MODEL_CONFIG.modelId,
    contents: prompt,
    // No timeout of our own: the call runs to Gemini's limit (gemini-retry.ts).
    config: {
      ...(thinkingLevel && {
        thinkingConfig: { thinkingLevel: ThinkingLevel[thinkingLevel as keyof typeof ThinkingLevel] },
      }),
      ...(options.responseJsonSchema && {
        responseMimeType: 'application/json',
        responseJsonSchema: options.responseJsonSchema,
      }),
    },
  });
  const text = response.text ?? '';

  // Check if response was truncated
  const finishReason = response.candidates?.[0]?.finishReason || 'STOP';
  const finishReasonStr = String(finishReason);

  if (finishReasonStr.includes('MAX_TOKENS') || finishReasonStr === 'OTHER') {
    const outputTokens = response.usageMetadata?.candidatesTokenCount || 0;
    console.warn('⚠️ WARNING: Gemini response may have been truncated!');
    console.warn(`Used ${outputTokens}/${config.MAX_TOKENS} output tokens`);

    // Send alert to admin (non-blocking)
    alertTokenCeiling(
      config.MODEL_CONFIG.displayName,
      outputTokens,
      config.MAX_TOKENS
    ).catch(err => captureError(err, 'ai-token-ceiling-alert', {}, 'warning'));
  }

  return {
    text,
    usage: {
      inputTokens: response.usageMetadata?.promptTokenCount || 0,
      outputTokens: response.usageMetadata?.candidatesTokenCount || 0,
      thinkingTokens: (response.usageMetadata as Record<string, number> | undefined)?.thoughtsTokenCount || undefined,
    },
    stopReason: finishReasonStr,
    model: config.MODEL_CONFIG.displayName,
    responseModel: (response as unknown as Record<string, unknown>).modelVersion as string | undefined,
    durationMs: 0,
    thinkingLevel: thinkingLevel || undefined,
  };
}

/**
 * Generate an AI completion, retried by the one Gemini policy (src/services/gemini-retry.ts): an overload, a server
 * error or no answer is tried again with growing waits; a refusal fails at once.
 *
 * @param prompt - The prompt to send to the AI
 * @param modelId - Optional catalog key; defaults to AI_MODEL (the live eval's --model passes one)
 * @param options - Optional request options (JSON mode)
 * @returns AI completion result with text and usage statistics
 * @throws The last error once the policy gives up (its .status kept for downstream detection)
 */
export async function generateAICompletion(prompt: string, modelId?: string, options?: AICompletionOptions): Promise<AICompletionResult> {
  let attempt = 0;
  try {
    return await withGeminiRetry('[ai]', async () => {
      attempt++;
      const startMs = Date.now();
      const result = await callGemini(prompt, modelId, options);
      result.durationMs = Date.now() - startMs;

      console.log('AI Completion Success:', {
        model: result.model,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        stopReason: result.stopReason,
        durationMs: result.durationMs,
        attempt,
      });

      return result;
    });
  } catch (error) {
    console.error(`AI API failed after ${attempt} attempt(s):`, error);
    throw error;
  }
}

export { streamAICompletion } from './streaming/text-stream';
export type { StreamAICompletionOptions } from './streaming/text-stream';
