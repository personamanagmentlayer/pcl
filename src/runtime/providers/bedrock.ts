// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - AWS Bedrock Provider
// AWS Bedrock foundation models through the Converse API
// ═══════════════════════════════════════════════════════════════════════════════
//
// One request shape for every vendor Bedrock serves.
//
// This provider used to speak `InvokeModel`, whose body is the vendor's own
// format: it built a Claude, a Titan or a Llama-2 payload by prefix-matching
// the model id, and parsed the answer the same way. Three defects followed from
// that, all invisible until a request was sent:
//
//   - A cross-region inference profile (`us.anthropic.claude-…`, the form
//     current Claude models require) matched no parser prefix, so a successful
//     call came back as `''` with finishReason `error`.
//   - Every vendor the model namespace owns but no branch knew (`mistral.`,
//     `cohere.`, `deepseek.`, `openai.`, `meta.llama3…`) was sent a Claude body.
//   - `toolCalling: true` was declared and `request.tools` never sent.
//
// The Converse API (`ConverseCommand` / `ConverseStreamCommand`) takes the same
// messages, system blocks, inference configuration and tool configuration for
// every model, and answers with the same content blocks, stop reason and
// usage. The vendor formats are AWS's concern, not this file's.

import {
  BedrockRuntimeClient,
  ConverseCommand,
  ConverseStreamCommand,
  type ContentBlock,
  type ConverseRequest,
  type ConverseCommandOutput,
  type ConverseStreamOutput,
  type InferenceConfiguration,
  type Message as ConverseMessage,
  type TokenUsage as ConverseTokenUsage,
  type ToolConfiguration,
} from '@aws-sdk/client-bedrock-runtime';
import type {
  AIProvider,
  ProviderCapabilities,
  GenerationRequest,
  GenerationResponse,
  GenerationChunk,
  FinishReason,
  TokenUsage,
  ToolCall,
} from './index';
import { historyRole, ownedModels } from './index';
import { rejectsSamplingParameters } from './anthropic-models';
import { providerError } from './request-helpers';
import { validateImages, type ImageMediaType } from './images';
import { stampConfidence, UNMEASURED_CONFIDENCE_ESTIMATE } from './confidence';

// ─────────────────────────────────────────────────────────────────────────────
// AWS Bedrock Provider Configuration
// ─────────────────────────────────────────────────────────────────────────────

export interface BedrockProviderConfig {
  /** AWS region (e.g., 'us-east-1') */
  region: string;

  /** AWS access key ID (optional, can use environment variables or IAM roles) */
  accessKeyId?: string;

  /** AWS secret access key (optional, can use environment variables or IAM roles) */
  secretAccessKey?: string;

  /** Default model to use */
  defaultModel?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// AWS Bedrock Provider
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Cross-region inference profile prefixes.
 *
 * A region prefix is only a prefix: it must have a vendor segment behind it, or
 * it is not a model id at all.
 */
const BEDROCK_REGIONS: ReadonlySet<string> = new Set([
  'us',
  // AWS GovCloud carries its own inference-profile prefix. Cheap to include,
  // and fail-closed if it turns out unused.
  'us-gov',
  'eu',
  'apac',
  'global',
]);

/**
 * Model providers Bedrock serves, as the first segment of a model id.
 *
 * A closed list of **vendors**, not of models: vendors change on the scale of
 * years. Add one here when AWS adds one; a missing vendor fails closed, as a
 * refused id rather than a call to the wrong place.
 */
const BEDROCK_VENDORS: ReadonlySet<string> = new Set([
  'ai21',
  'amazon',
  'anthropic',
  'cohere',
  'deepseek',
  'luma',
  'meta',
  'mistral',
  'openai',
  'qwen',
  'stability',
  'twelvelabs',
  'writer',
]);

/**
 * Whether `model` is shaped like a Bedrock model id.
 *
 * `<vendor>.<model>` or `<region>.<vendor>.<model>`, and the part after the
 * vendor must be non-empty: `us.` and `anthropic.` name nothing.
 */
function isBedrockModelId(model: string): boolean {
  const segments = model.toLowerCase().split('.');
  const withoutRegion =
    segments.length > 2 && BEDROCK_REGIONS.has(segments[0]!)
      ? segments.slice(1)
      : segments;

  const [vendor, ...rest] = withoutRegion;
  if (vendor === undefined || !BEDROCK_VENDORS.has(vendor)) return false;
  return rest.join('.').length > 0;
}

/**
 * The shape of an AWS region name: a partition-and-area prefix, one or more
 * lowercase words, a number — `us-east-1`, `eu-central-2`, `us-gov-west-1`,
 * `us-iso-east-1`, `cn-northwest-1`, `eusc-de-east-1`.
 *
 * The region becomes part of the endpoint host name the SDK builds, so it is
 * checked before the client exists: `us-east-1.example.com/` is refused here
 * rather than handed to a URL builder.
 */
const AWS_REGION = /^[a-z]{2,4}(?:-[a-z]+)+-\d{1,2}$/;

/** Used when neither the request nor the configuration names a model. */
const DEFAULT_BEDROCK_MODEL = 'anthropic.claude-3-haiku-20240307-v1:0';

/**
 * Output cap when the request sets none — the provider's declared
 * `capabilities.maxTokens`. Kept from the InvokeModel implementation, which
 * always sent one: some vendors behind Bedrock require it.
 */
const DEFAULT_MAX_TOKENS = 4096;

export class BedrockProvider implements AIProvider {
  readonly name = 'bedrock';

  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    // Sent as a Converse `toolConfig`; whether a given model accepts tools is
    // the model's answer to give (Bedrock refuses the request otherwise).
    toolCalling: true,
    vision: true, // Claude 3 on Bedrock supports vision
    maxTokens: DEFAULT_MAX_TOKENS, // Varies by model
    maxContextWindow: 200_000, // Claude 3 on Bedrock supports 200K
    models: [
      'anthropic.claude-3-sonnet-20240229-v1:0',
      'anthropic.claude-3-haiku-20240307-v1:0',
      'anthropic.claude-3-opus-20240229-v1:0',
      'anthropic.claude-v2:1',
      'amazon.titan-text-express-v1',
      'meta.llama2-70b-chat-v1',
    ],
    // Structural, and **anchored on the vendor segment**.
    //
    // A Bedrock id is `<vendor>.<model>`, optionally prefixed by a cross-region
    // inference profile (`us.anthropic.…`). Neither form is the vendor's own id:
    // `claude-haiku-4-5` is not a Bedrock model.
    //
    // Two shapes were wrong before this one, and both were caught by a matrix
    // rather than by reading:
    //
    //   - A **flat prefix list** mixing regions and vendors claimed `us.` with
    //     no vendor behind it, so a hand-written `us.claude-haiku-4-5` passed
    //     the guard and reached the vendor as an unknown model — the exact
    //     failure this guard exists to pre-empt, on the provider whose ids are
    //     hardest to write by hand. It also owned no `global.…` profile and no
    //     `openai.`/`deepseek.`/`qwen.`/`writer.`/`stability.` model, refusing
    //     six classes of legitimate id.
    //   - A **purely structural** `<segment>.<segment>` predicate claimed
    //     `gpt-3.5-turbo` and `gemini-1.5-pro`, because vendor ids carry version
    //     dots. In a chain `[Bedrock, OpenAI]` both members would then own
    //     `gpt-3.5-turbo`, so the intersection would too, and a plain OpenAI id
    //     could be sent to Bedrock. A worse hole than the one being fixed.
    //
    // So the vendor segment is a closed list on purpose — that is not the
    // catalogue pathology `ModelNamespace` argues against, because it enumerates
    // **vendors**, which change on the scale of years, not **models**, which
    // change on the scale of weeks. `gpt-3` is not a vendor, which is precisely
    // why this form cannot cross-claim where the structural one did.
    modelNamespace: ownedModels(
      'Bedrock model ids: <vendor>.<model>, optionally prefixed by a region profile (us|eu|apac|global)',
      isBedrockModelId
    ),
    // The Converse API returns no token log-probabilities (no such field in
    // @aws-sdk/client-bedrock-runtime 3.1019.0, read 2026-12-17), so nothing
    // is measured: every answer carries the declared estimate (ADR-052).
    confidence: { measured: null, estimate: UNMEASURED_CONFIDENCE_ESTIMATE },
  };

  private readonly client: BedrockRuntimeClient;
  private readonly config: BedrockProviderConfig;

  /** The declared estimate: Converse measures nothing (ADR-052). */
  private confidence() {
    return stampConfidence(this.name, this.capabilities.confidence, null);
  }

  constructor(config: BedrockProviderConfig) {
    if (!config.region) {
      throw new Error('AWS Bedrock region is required');
    }
    if (!AWS_REGION.test(config.region)) {
      // The value is not echoed: it came from configuration and is not ours
      // to print.
      throw new Error(
        'AWS Bedrock region is not an AWS region name (expected e.g. us-east-1)'
      );
    }

    this.config = {
      ...config,
      defaultModel: config.defaultModel || DEFAULT_BEDROCK_MODEL,
    };

    this.client = new BedrockRuntimeClient({
      region: config.region,
      credentials:
        config.accessKeyId && config.secretAccessKey
          ? {
              accessKeyId: config.accessKeyId,
              secretAccessKey: config.secretAccessKey,
            }
          : undefined,
    });
  }

  /**
   * Generate a complete response
   */
  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    validateImages(request.images);
    const modelId = this.modelFor(request);
    const input: ConverseRequest = {
      ...this.buildConverseInput(request, modelId),
      ...this.toolConfigFor(request),
    };

    let response: ConverseCommandOutput;
    try {
      response = await this.client.send(
        new ConverseCommand(input),
        ...this.sendOptions(request)
      );
    } catch (error) {
      throw providerError(
        `AWS Bedrock generation failed: ${(error as Error).message}`,
        error
      );
    }

    // An answer with no message is not an empty answer: it is no answer, and
    // returning '' would hand the caller a success that never happened.
    const message = response.output?.message;
    if (!message) {
      throw new Error(
        'AWS Bedrock generation failed: the response carried no output message'
      );
    }

    const { content, toolCalls } = readContent(message.content ?? []);
    const finishReason = mapStopReason(response.stopReason);

    return {
      content,
      finishReason,
      usage: mapUsage(response.usage),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      confidence: this.confidence(),
      metadata: {
        model: modelId,
        requestId: response.$metadata?.requestId,
        stopReason: response.stopReason,
      },
    };
  }

  /**
   * Stream response chunks.
   *
   * Text only. A request offering tools is refused rather than streamed: the
   * runtime streams a persona only when it declares no capability (a persona
   * that declares one is buffered through `generateWithCapabilities`, which
   * calls {@link generateResponse}), and a `GenerationChunk` has no field to
   * carry a tool call — accepting the tools here would offer something the
   * stream could not hand back.
   */
  async *streamResponse(
    request: GenerationRequest
  ): AsyncIterable<GenerationChunk> {
    if (request.tools && request.tools.length > 0) {
      throw new Error(
        'AWS Bedrock streaming failed: tools cannot be streamed — a streamed chunk has no field for a tool call; use generateResponse'
      );
    }
    validateImages(request.images);
    const modelId = this.modelFor(request);
    const input = this.buildConverseInput(request, modelId);

    try {
      const response = await this.client.send(
        new ConverseStreamCommand(input),
        ...this.sendOptions(request)
      );
      if (!response.stream) {
        throw new Error('No response stream from Bedrock');
      }

      let stopReason: string | undefined;
      let stopped = false;
      let usage: TokenUsage | undefined;

      for await (const event of response.stream as AsyncIterable<ConverseStreamOutput>) {
        const text = event.contentBlockDelta?.delta?.text;
        if (text) {
          yield { content: text, done: false };
        } else if (event.messageStop) {
          stopped = true;
          stopReason = event.messageStop.stopReason;
        } else if (event.metadata) {
          usage = mapUsage(event.metadata.usage);
        } else {
          const failure = streamFailure(event);
          if (failure) throw new Error(failure);
        }
      }

      // A stream that ends without telling why it ended may have been cut
      // short: closing it as a normal stop would turn a truncation into an
      // answer.
      if (!stopped) {
        throw new Error('the stream ended without a messageStop event');
      }

      yield {
        content: '',
        done: true,
        finishReason: mapStopReason(stopReason),
        ...(usage ? { usage } : {}),
        confidence: this.confidence(),
      };
    } catch (error) {
      throw providerError(
        `AWS Bedrock streaming failed: ${(error as Error).message}`,
        error
      );
    }
  }

  /**
   * Count tokens in text (approximate)
   */
  countTokens(text: string): number {
    // Approximation varies by model
    // Claude uses ~4 characters per token
    return Math.ceil(text.length / 4);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Private Methods
  // ───────────────────────────────────────────────────────────────────────────

  private modelFor(request: GenerationRequest): string {
    return request.model || this.config.defaultModel || DEFAULT_BEDROCK_MODEL;
  }

  /** The cancellation signal, when there is one; no options argument otherwise. */
  private sendOptions(
    request: GenerationRequest
  ): [] | [{ abortSignal: AbortSignal }] {
    return request.signal ? [{ abortSignal: request.signal }] : [];
  }

  private buildConverseInput(
    request: GenerationRequest,
    modelId: string
  ): ConverseRequest {
    const inferenceConfig: InferenceConfiguration = {
      maxTokens: request.maxTokens || DEFAULT_MAX_TOKENS,
    };
    // Some models refuse sampling parameters outright (HTTP 400); for every
    // other one, sampling is sent only when the request sets it — the model's
    // own default is not this provider's to replace.
    if (!rejectsSamplingParameters(modelId)) {
      if (request.temperature !== undefined) {
        inferenceConfig.temperature = request.temperature;
      }
      if (request.topP !== undefined) inferenceConfig.topP = request.topP;
    }
    if (request.stopSequences && request.stopSequences.length > 0) {
      inferenceConfig.stopSequences = [...request.stopSequences];
    }

    return {
      modelId,
      messages: buildMessages(request),
      ...(request.systemPrompt
        ? { system: [{ text: request.systemPrompt }] }
        : {}),
      inferenceConfig,
    };
  }

  private toolConfigFor(
    request: GenerationRequest
  ): { toolConfig: ToolConfiguration } | Record<string, never> {
    if (!request.tools || request.tools.length === 0) return {};
    return {
      toolConfig: {
        tools: request.tools.map((tool) => ({
          toolSpec: {
            name: tool.name,
            description: tool.description,
            inputSchema: {
              json: tool.parameters as unknown as Record<string, never>,
            },
          },
        })),
      },
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Converse mapping
// ─────────────────────────────────────────────────────────────────────────────

/**
 * History, then the prompt, as Converse messages.
 *
 * Consecutive turns of the same role are merged into one message with one text
 * block each. The SDK's types do not state the alternation rule; the merge is
 * defensive, and loses nothing — each turn stays its own content block, in
 * order. The prompt is always the last user turn.
 */
function buildMessages(request: GenerationRequest): ConverseMessage[] {
  const persona = request.metadata?.persona;
  const turns: { role: 'user' | 'assistant'; content: ContentBlock[] }[] = [
    ...(request.history ?? []).map((msg) => ({
      role: historyRole(msg, persona),
      content: [{ text: msg.content }] as ContentBlock[],
    })),
    // Images (ADR-063) as raw-byte image blocks, in order, before the prompt.
    {
      role: 'user' as const,
      content: [
        ...(request.images ?? []).map(
          (image): ContentBlock => ({
            image: {
              format: CONVERSE_IMAGE_FORMAT[image.mediaType],
              source: { bytes: Buffer.from(image.data, 'base64') },
            },
          })
        ),
        { text: request.prompt },
      ],
    },
  ];

  const messages: { role: 'user' | 'assistant'; content: ContentBlock[] }[] =
    [];
  for (const turn of turns) {
    const last = messages[messages.length - 1];
    if (last && last.role === turn.role) {
      last.content.push(...turn.content);
    } else {
      messages.push({ role: turn.role, content: [...turn.content] });
    }
  }
  return messages;
}

/** The Converse `ImageFormat` of each accepted media type. */
const CONVERSE_IMAGE_FORMAT: Readonly<
  Record<ImageMediaType, 'png' | 'jpeg' | 'webp'>
> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/webp': 'webp',
};

/** Text blocks joined in order; tool-use blocks as tool calls. */
function readContent(blocks: readonly ContentBlock[]): {
  content: string;
  toolCalls: ToolCall[];
} {
  let content = '';
  const toolCalls: ToolCall[] = [];
  for (const block of blocks) {
    if (typeof block.text === 'string') {
      content += block.text;
    } else if (block.toolUse) {
      const { toolUseId, name, input } = block.toolUse;
      if (!toolUseId || !name) {
        throw new Error(
          'AWS Bedrock generation failed: a toolUse block carried no id or name'
        );
      }
      // Refused, not coerced to `{}`: a capability with no required field
      // would otherwise run on arguments the model never gave (ADR-013).
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error(
          `AWS Bedrock generation failed: tool call "${name}" carried arguments that are not an object`
        );
      }
      toolCalls.push({
        id: toolUseId,
        name,
        arguments: input as Record<string, unknown>,
      });
    }
  }
  return { content, toolCalls };
}

/**
 * Converse stop reasons, as the SDK's `StopReason` enumerates them.
 *
 * A reason not listed here — one AWS adds later, or none at all — is mapped to
 * `error`, not to `stop`: the runtime fails a persona on `error` and names the
 * raw reason (`metadata.stopReason`), so an unknown ending is seen, never
 * passed off as a complete answer.
 */
function mapStopReason(reason: string | undefined): FinishReason {
  switch (reason) {
    case 'end_turn':
    case 'stop_sequence':
      return 'stop';
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'length';
    case 'tool_use':
      return 'tool_use';
    case 'guardrail_intervened':
    case 'content_filtered':
    case 'malformed_model_output':
    case 'malformed_tool_use':
      return 'error';
    default:
      return 'error';
  }
}

function mapUsage(usage: ConverseTokenUsage | undefined): TokenUsage {
  const promptTokens = usage?.inputTokens ?? 0;
  const completionTokens = usage?.outputTokens ?? 0;
  return {
    promptTokens,
    completionTokens,
    totalTokens: usage?.totalTokens ?? promptTokens + completionTokens,
    ...(usage?.cacheReadInputTokens !== undefined
      ? { cacheReadTokens: usage.cacheReadInputTokens }
      : {}),
    ...(usage?.cacheWriteInputTokens !== undefined
      ? { cacheWriteTokens: usage.cacheWriteInputTokens }
      : {}),
  };
}

/** The exception a stream event carries, if it is one. */
function streamFailure(event: ConverseStreamOutput): string | null {
  const failure =
    event.internalServerException ??
    event.modelStreamErrorException ??
    event.validationException ??
    event.throttlingException ??
    event.serviceUnavailableException;
  if (!failure) return null;
  return failure.message ?? 'the stream reported an exception';
}
