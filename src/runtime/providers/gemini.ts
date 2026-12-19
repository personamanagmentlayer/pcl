// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Google Gemini Provider
// Google's Gemini AI models with multimodal capabilities
// ═══════════════════════════════════════════════════════════════════════════════

import {
  GoogleGenerativeAI,
  type Content,
  type FunctionDeclarationSchema,
  type GenerateContentRequest,
  type GenerateContentResponse,
  type GenerativeModel,
  type SingleRequestOptions,
  type Tool as GeminiTool,
} from '@google/generative-ai';
import type {
  AIProvider,
  ProviderCapabilities,
  GenerationRequest,
  GenerationResponse,
  GenerationChunk,
  FinishReason,
  TokenUsage,
  Tool,
  ToolCall,
} from './index';
import { historyRole, modelsNamed } from './index';
import { providerError, validatedBaseUrl } from './request-helpers';
import { imageTokens, validateImages } from './images';
import {
  confidenceFromMeanLogprob,
  MEAN_TOKEN_PROBABILITY,
  stampConfidence,
  UNMEASURED_CONFIDENCE_ESTIMATE,
} from './confidence';

// ─────────────────────────────────────────────────────────────────────────────
// Gemini Provider Configuration
// ─────────────────────────────────────────────────────────────────────────────

export interface GeminiProviderConfig {
  /** Google AI API key (get from https://aistudio.google.com/app/apikey) */
  apiKey: string;

  /** Default model to use */
  defaultModel?: string;

  /**
   * Base URL of the Generative Language API, handed to the SDK as its
   * `RequestOptions.baseUrl` (a proxy, a regional endpoint, a test server).
   */
  baseUrl?: string;
}

/**
 * The default model.
 *
 * The 1.5 family this provider used to default to was retired by Google in
 * 2025 — to our knowledge, unverifiable from this host, which has no route to
 * the API. A default pointing at a retired model fails every call that does
 * not name one, so the default is the current generally-available Flash.
 */
const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

/**
 * The finish reasons of a usable candidate — an **allow-list**. Every other
 * one (SAFETY, RECITATION, BLOCKLIST, PROHIBITED_CONTENT, SPII,
 * MALFORMED_FUNCTION_CALL, OTHER, FINISH_REASON_UNSPECIFIED, and whatever
 * Google adds next, IMAGE_SAFETY included) is reported as `'error'`, which
 * the runtime refuses (with the raw reason as `metadata.stopReason`) after
 * recording the cost — never as an empty success. A deny-list let an unknown
 * reason through as `stop`.
 */
const USABLE_FINISH_REASONS: ReadonlySet<string> = new Set([
  'STOP',
  'MAX_TOKENS',
]);

/** What one response (or one stream chunk) carried, read from its first candidate. */
interface ReadCandidate {
  readonly text: string;
  readonly calls: readonly { name: string; args: object }[];
  /** Gemini's own finish reason, or why there is no usable candidate. */
  readonly rawReason: string | undefined;
  readonly blocked: boolean;
  /** Whether the response carried a candidate at all. */
  readonly answered: boolean;
  /**
   * The candidate's `avgLogprobs` when the API returned one — the mean
   * log-probability of its tokens (ADR-052). Read, never requested.
   */
  readonly avgLogprobs?: unknown;
}

// ─────────────────────────────────────────────────────────────────────────────
// Gemini Provider
// ─────────────────────────────────────────────────────────────────────────────

export class GeminiProvider implements AIProvider {
  readonly name = 'gemini';

  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    toolCalling: true,
    vision: true, // Gemini supports multimodal input
    maxTokens: 8192,
    maxContextWindow: 1_000_000, // 1M tokens for Pro/Flash
    models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'],
    modelNamespace: modelsNamed(
      'Google model ids (gemini-*, models/gemini-*)',
      'gemini-',
      'models/gemini-'
    ),
    // `Candidate.avgLogprobs` (typed by @google/generative-ai 0.24.1) is the
    // mean log-probability of the candidate's tokens: when a buffered answer
    // carries it, its confidence is measured from it. It is read, never
    // requested — `responseLogprobs` is not sent, because not every model
    // accepts it — so an answer without it carries the estimate. A streamed
    // answer always carries the estimate: what `avgLogprobs` covers on a
    // stream chunk (that chunk, or the answer so far) is not documented in
    // the SDK, and a measurement of the wrong span would be invented.
    confidence: {
      measured: MEAN_TOKEN_PROBABILITY,
      estimate: UNMEASURED_CONFIDENCE_ESTIMATE,
    },
  };

  private readonly client: GoogleGenerativeAI;
  private readonly config: GeminiProviderConfig;

  constructor(config: GeminiProviderConfig) {
    if (!config.apiKey) {
      throw new Error('Gemini API key is required');
    }

    this.config = {
      ...config,
      defaultModel: config.defaultModel || DEFAULT_GEMINI_MODEL,
      // The key travels to it: https, or http on loopback, checked now.
      ...(config.baseUrl
        ? { baseUrl: validatedBaseUrl('Gemini', config.baseUrl) }
        : {}),
    };

    this.client = new GoogleGenerativeAI(config.apiKey);
  }

  /**
   * Generate a complete response
   */
  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    validateImages(request.images);
    const modelName = this.modelName(request.model);
    const model = this.getModel(modelName, request);

    try {
      const result = await model.generateContent(
        this.buildRequest(request),
        ...this.requestOptions(request)
      );

      const response = result.response;
      const read = this.unanswered(this.readCandidate(response));
      const toolCalls = this.toToolCalls(read.calls);

      return {
        content: read.text,
        finishReason: this.finishReasonOf(read),
        usage: this.extractUsage(response, request, read.text),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        confidence: stampConfidence(
          this.name,
          this.capabilities.confidence,
          read.blocked ? null : confidenceFromMeanLogprob(read.avgLogprobs)
        ),
        metadata: {
          model: modelName,
          candidateCount: response.candidates?.length ?? 0,
          ...(read.rawReason !== undefined
            ? { stopReason: read.rawReason }
            : {}),
        },
      };
    } catch (error) {
      throw providerError(
        `Gemini generation failed: ${(error as Error).message}`,
        error
      );
    }
  }

  /**
   * Stream response chunks: content deltas with `done: false`, then exactly
   * one final chunk carrying the real finish reason and the usage the last
   * chunk reported.
   */
  async *streamResponse(
    request: GenerationRequest
  ): AsyncIterable<GenerationChunk> {
    validateImages(request.images);
    const model = this.getModel(this.modelName(request.model), request);

    try {
      const result = await model.generateContentStream(
        this.buildRequest(request),
        ...this.requestOptions(request)
      );

      let last: ReadCandidate | undefined;
      let answered = false;
      let usageMetadata: GenerateContentResponse['usageMetadata'];
      let text = '';
      const calls: { name: string; args: object }[] = [];

      for await (const chunk of result.stream) {
        const read = this.readCandidate(chunk);
        if (chunk.usageMetadata) usageMetadata = chunk.usageMetadata;
        calls.push(...read.calls);
        answered ||= read.answered;
        if (read.rawReason !== undefined || read.blocked) last = read;
        if (read.text.length > 0) {
          text += read.text;
          yield { content: read.text, done: false };
        }
      }

      const final = this.unanswered({
        text,
        calls,
        rawReason: last?.rawReason,
        blocked: last?.blocked ?? false,
        answered,
      });
      yield {
        content: '',
        done: true,
        finishReason: this.finishReasonOf(final),
        usage: this.extractUsage({ usageMetadata }, request, text),
        confidence: stampConfidence(
          this.name,
          this.capabilities.confidence,
          null
        ),
      };
    } catch (error) {
      throw providerError(
        `Gemini streaming failed: ${(error as Error).message}`,
        error
      );
    }
  }

  /**
   * Count tokens in text (approximate)
   */
  countTokens(text: string): number {
    // Gemini uses ~4 characters per token on average
    // This is an approximation - for exact count, use model.countTokens()
    return Math.ceil(text.length / 4);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Private Methods
  // ───────────────────────────────────────────────────────────────────────────

  private modelName(requested?: string): string {
    return requested || this.config.defaultModel || DEFAULT_GEMINI_MODEL;
  }

  /**
   * The persona's instructions travel as Gemini's `systemInstruction`, never
   * inside the user turn: prefixed to the prompt, they would sit in the same
   * message as untrusted input and be indistinguishable from it.
   */
  private getModel(model: string, request: GenerationRequest): GenerativeModel {
    return this.client.getGenerativeModel(
      {
        model,
        ...(request.systemPrompt
          ? { systemInstruction: request.systemPrompt }
          : {}),
      },
      ...(this.config.baseUrl ? [{ baseUrl: this.config.baseUrl }] : [])
    );
  }

  /** The cancellation signal when there is one, no options argument otherwise. */
  private requestOptions(
    request: GenerationRequest
  ): [] | [SingleRequestOptions] {
    return request.signal ? [{ signal: request.signal }] : [];
  }

  private buildRequest(request: GenerationRequest): GenerateContentRequest {
    return {
      contents: this.buildContents(request),
      generationConfig: {
        temperature: request.temperature ?? 0.7,
        maxOutputTokens: request.maxTokens ?? 2048,
        topP: request.topP,
        stopSequences: request.stopSequences as string[] | undefined,
      },
      ...(request.tools && request.tools.length > 0
        ? { tools: this.convertTools(request.tools) }
        : {}),
    };
  }

  private buildContents(request: GenerationRequest): Content[] {
    const contents: Content[] = [];

    for (const msg of request.history ?? []) {
      contents.push({
        role:
          historyRole(msg, request.metadata?.persona) === 'assistant'
            ? 'model'
            : 'user',
        parts: [{ text: msg.content }],
      });
    }

    // Images (ADR-063) as inline data parts, in order, before the prompt.
    contents.push({
      role: 'user',
      parts: [
        ...(request.images ?? []).map((image) => ({
          inlineData: { mimeType: image.mediaType, data: image.data },
        })),
        { text: request.prompt },
      ],
    });
    return contents;
  }

  /**
   * The runtime's tools as Gemini function declarations.
   *
   * `Tool.parameters` is the host's JSON Schema object; the SDK types its
   * parameters as an OpenAPI 3.0 subset whose `type` enum has the same string
   * values (`SchemaType.OBJECT === 'object'`). The cast is that equivalence:
   * a schema keyword the service does not accept is refused by the API with an
   * error, not dropped silently here.
   */
  private convertTools(tools: readonly Tool[]): GeminiTool[] {
    return [
      {
        functionDeclarations: tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters as unknown as FunctionDeclarationSchema,
        })),
      },
    ];
  }

  /**
   * Reads the first candidate's parts directly rather than through the SDK's
   * `text()`, which throws on a blocked candidate and folds function calls
   * away. A prompt blocked before any candidate is reported as blocked, with
   * its reason.
   */
  private readCandidate(response: GenerateContentResponse): ReadCandidate {
    const candidate = response.candidates?.[0];
    if (!candidate) {
      const blockReason = response.promptFeedback?.blockReason;
      return {
        text: '',
        calls: [],
        rawReason: blockReason ? `PROMPT_BLOCKED:${blockReason}` : undefined,
        blocked: blockReason !== undefined,
        answered: false,
      };
    }

    let text = '';
    const calls: { name: string; args: object }[] = [];
    for (const part of candidate.content?.parts ?? []) {
      if (typeof part.text === 'string') text += part.text;
      if (part.functionCall) calls.push(part.functionCall);
    }
    return {
      text,
      calls,
      rawReason: candidate.finishReason,
      blocked:
        candidate.finishReason !== undefined &&
        !USABLE_FINISH_REASONS.has(candidate.finishReason),
      answered: true,
      avgLogprobs: candidate.avgLogprobs,
    };
  }

  /**
   * Gemini 0.24 returns no identifier for a function call, so one is
   * synthesized from the call's name and its position in the answer:
   * deterministic for a given answer, unique within it.
   */
  private toToolCalls(
    calls: readonly { name: string; args: object }[]
  ): ToolCall[] {
    return calls.map((call, index) => {
      // Absent arguments are an empty object (a call with no parameters);
      // anything else that is not an object is refused, not coerced.
      const args: unknown = call.args ?? {};
      if (args === null || typeof args !== 'object' || Array.isArray(args)) {
        throw new Error(
          `Tool call "${call.name}" carried arguments that are not an object`
        );
      }
      return {
        id: `${call.name}-${index}`,
        name: call.name,
        arguments: args as Record<string, unknown>,
      };
    });
  }

  /**
   * A response with no candidate and no block reason answered nothing: it is
   * a failure, reported as one, never an empty success.
   */
  private unanswered(read: ReadCandidate): ReadCandidate {
    return read.answered || read.blocked
      ? read
      : { ...read, rawReason: 'NO_CANDIDATE', blocked: true };
  }

  private finishReasonOf(read: ReadCandidate): FinishReason {
    if (read.blocked) return 'error';
    if (read.rawReason === 'MAX_TOKENS') return 'length';
    if (read.rawReason === 'STOP') {
      return read.calls.length > 0 ? 'tool_use' : 'stop';
    }
    // No finish reason at all: an answer (or a stream) that never said it
    // was complete cannot be told apart from a truncated one.
    return 'error';
  }

  private extractUsage(
    response: Pick<GenerateContentResponse, 'usageMetadata'>,
    request: GenerationRequest,
    responseText: string
  ): TokenUsage {
    const usageMetadata = response.usageMetadata;

    if (usageMetadata) {
      return {
        promptTokens: usageMetadata.promptTokenCount || 0,
        completionTokens: usageMetadata.candidatesTokenCount || 0,
        totalTokens: usageMetadata.totalTokenCount || 0,
        ...(usageMetadata.cachedContentTokenCount !== undefined
          ? { cacheReadTokens: usageMetadata.cachedContentTokenCount }
          : {}),
      };
    }

    // Without usage metadata, both sides are approximated from their text.
    const promptText = [
      request.systemPrompt ?? '',
      ...(request.history ?? []).map((msg) => msg.content),
      request.prompt,
    ]
      .filter((part) => part.length > 0)
      .join(' ');
    const promptTokens =
      this.countTokens(promptText) + imageTokens(request.images);
    const completionTokens = this.countTokens(responseText);
    return {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
    };
  }
}
