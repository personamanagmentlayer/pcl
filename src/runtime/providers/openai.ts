// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - OpenAI Provider
// GPT/ChatGPT integration for persona execution
// ═══════════════════════════════════════════════════════════════════════════════

import OpenAI from 'openai';
import type {
  AIProvider,
  ProviderCapabilities,
  GenerationRequest,
  GenerationResponse,
  GenerationChunk,
  Tool,
  ToolCall,
} from './index';
import {
  historyRole,
  ModelNotOwnedError,
  ownedModels,
  providerOwnsModel,
  requestOptions,
} from './index';

// ─────────────────────────────────────────────────────────────────────────────
// OpenAI Provider Configuration
// ─────────────────────────────────────────────────────────────────────────────

export interface OpenAIProviderConfig {
  /** API key for OpenAI */
  apiKey: string;

  /** Default model to use */
  defaultModel?: string;

  /** Organization ID (optional) */
  organization?: string;

  /** Base URL (for custom endpoints) */
  baseURL?: string;

  /** Max retries on rate limit */
  maxRetries?: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// OpenAI Provider Implementation
// ─────────────────────────────────────────────────────────────────────────────

export class OpenAIProvider implements AIProvider {
  readonly name = 'openai';

  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    toolCalling: true,
    vision: true,
    maxTokens: 4096,
    maxContextWindow: 128_000, // GPT-4 Turbo context window
    models: [
      'gpt-4-turbo-preview',
      'gpt-4-0125-preview',
      'gpt-4-1106-preview',
      'gpt-4',
      'gpt-4-0613',
      'gpt-3.5-turbo',
      'gpt-3.5-turbo-0125',
      'gpt-3.5-turbo-1106',
    ],
    // Declared as a scheme, not from the list above: that list stops three
    // model generations back, and a vendor's naming outlives its catalogue.
    //
    // The reasoning-model family is matched with a boundary rather than as a
    // bare prefix. `o1`, `o3`, `o4` as prefixes owned `o1anything` and
    // `o4-whatever` — no collision with another shipped provider today, but a
    // namespace that claims arbitrary strings is one cross-claim away from
    // sending someone else's model id here.
    modelNamespace: ownedModels(
      'OpenAI model ids (gpt-*, o1/o3/o4 and -suffixed, chatgpt-*, text-embedding-*)',
      (model) => {
        const id = model.toLowerCase();
        return (
          id.startsWith('gpt-') ||
          id.startsWith('chatgpt-') ||
          id.startsWith('text-embedding-') ||
          /^o[134](?:-|$)/.test(id)
        );
      }
    ),
  };

  private client: OpenAI;
  private defaultModel: string;

  constructor(config: OpenAIProviderConfig) {
    this.client = new OpenAI({
      apiKey: config.apiKey,
      organization: config.organization,
      baseURL: config.baseURL,
      maxRetries: config.maxRetries ?? 2,
    });

    this.defaultModel = config.defaultModel || 'gpt-4-turbo-preview';
  }

  /**
   * Generate a complete response
   */
  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    const messages = this.buildMessages(request);
    const tools = request.tools ? this.convertTools(request.tools) : undefined;

    try {
      const response = await this.client.chat.completions.create(
        {
          model: request.model || this.defaultModel,
          messages,
          max_tokens: request.maxTokens,
          temperature: request.temperature,
          top_p: request.topP,
          frequency_penalty: request.frequencyPenalty,
          presence_penalty: request.presencePenalty,
          stop: request.stopSequences as string[] | undefined,
          tools: tools as OpenAI.Chat.ChatCompletionTool[] | undefined,
        },
        ...requestOptions(request)
      );

      return this.parseResponse(response);
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`OpenAI API error: ${error.message}`, { cause: error });
      }
      throw error;
    }
  }

  /**
   * Stream response chunks
   */
  async *streamResponse(
    request: GenerationRequest
  ): AsyncIterable<GenerationChunk> {
    const messages = this.buildMessages(request);
    const tools = request.tools ? this.convertTools(request.tools) : undefined;

    try {
      const stream = await this.client.chat.completions.create(
        {
          model: request.model || this.defaultModel,
          messages,
          max_tokens: request.maxTokens,
          temperature: request.temperature,
          top_p: request.topP,
          frequency_penalty: request.frequencyPenalty,
          presence_penalty: request.presencePenalty,
          stop: request.stopSequences as string[] | undefined,
          tools: tools as OpenAI.Chat.ChatCompletionTool[] | undefined,
          stream: true,
          // Usage arrives in a final chunk without choices.
          stream_options: { include_usage: true },
        },
        ...requestOptions(request)
      );

      let finish: GenerationChunk['finishReason'] | null = null;
      let completed = false;

      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta;
        const finishReason = chunk.choices[0]?.finish_reason;

        if (delta?.content) {
          yield {
            content: delta.content,
            done: false,
          };
        }

        if (finishReason) {
          finish = this.mapFinishReason(finishReason);
        }

        if (finish && chunk.usage) {
          yield {
            content: '',
            done: true,
            finishReason: finish,
            usage: {
              promptTokens: chunk.usage.prompt_tokens,
              completionTokens: chunk.usage.completion_tokens,
              totalTokens: chunk.usage.total_tokens,
              cacheReadTokens:
                chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
            },
          };
          completed = true;
        }
      }

      if (finish && !completed) {
        yield { content: '', done: true, finishReason: finish };
      }
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`OpenAI streaming error: ${error.message}`, {
          cause: error,
        });
      }
      throw error;
    }
  }

  /**
   * Count tokens using tiktoken (approximate)
   */
  countTokens(text: string): number {
    // GPT uses ~4 characters per token on average
    // For exact counts, use the tiktoken library
    return Math.ceil(text.length / 4);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Private Helper Methods
  // ───────────────────────────────────────────────────────────────────────────

  private buildMessages(
    request: GenerationRequest
  ): OpenAI.Chat.ChatCompletionMessageParam[] {
    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [];

    // Add system prompt if present
    if (request.systemPrompt) {
      messages.push({
        role: 'system',
        content: request.systemPrompt,
      });
    }

    // Add conversation history
    for (const msg of request.history ?? []) {
      messages.push({
        role: historyRole(msg, request.metadata?.persona),
        content: msg.content,
      });
    }

    // Add current prompt
    messages.push({
      role: 'user',
      content: request.prompt,
    });

    return messages;
  }

  private convertTools(
    tools: readonly Tool[]
  ): OpenAI.Chat.ChatCompletionTool[] {
    return tools.map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));
  }

  private parseResponse(
    response: OpenAI.Chat.ChatCompletion
  ): GenerationResponse {
    const choice = response.choices[0];
    if (!choice) {
      throw new Error('No response from OpenAI');
    }

    // Extract content
    const content = choice.message.content || '';

    // Extract tool calls
    const toolCalls: ToolCall[] = [];
    if (choice.message.tool_calls) {
      for (const toolCall of choice.message.tool_calls) {
        if (toolCall.type === 'function') {
          toolCalls.push({
            name: toolCall.function.name,
            arguments: JSON.parse(toolCall.function.arguments),
            id: toolCall.id,
          });
        }
      }
    }

    // Map finish reason
    const finishReason = this.mapFinishReason(choice.finish_reason);

    // Extract token usage; prompt_tokens includes the cached prefix
    const usage = {
      promptTokens: response.usage?.prompt_tokens || 0,
      completionTokens: response.usage?.completion_tokens || 0,
      totalTokens: response.usage?.total_tokens || 0,
      cacheReadTokens:
        response.usage?.prompt_tokens_details?.cached_tokens ?? 0,
    };

    return {
      content,
      finishReason,
      usage,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      metadata: {
        provider: 'openai',
        model: response.model,
        finishReason: choice.finish_reason,
        id: response.id,
      },
    };
  }

  private mapFinishReason(
    reason: string | null
  ): GenerationResponse['finishReason'] {
    switch (reason) {
      case 'stop':
        return 'stop';
      case 'length':
        return 'length';
      case 'tool_calls':
      case 'function_call':
        return 'tool_use';
      case 'content_filter':
        return 'error';
      default:
        return 'stop';
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Configuration Methods
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * Update the default model
   */
  setDefaultModel(model: string): void {
    // Checked against the **namespace**, not against `capabilities.models`.
    //
    // That list stops at `gpt-4-turbo-preview`, three model generations back,
    // so this method refused `gpt-4o-mini` — a model the provider serves — while
    // the constructor's `defaultModel` was never checked at all. One path
    // validated against a stale catalogue and the other not validated: the
    // catalogue is a catalogue, and the naming scheme is what is stable.
    if (!providerOwnsModel(this, model)) {
      throw new ModelNotOwnedError(
        this.name,
        model,
        this.capabilities.modelNamespace?.kind === 'owned'
          ? this.capabilities.modelNamespace.describe
          : 'no declared namespace',
        'setDefaultModel refused it.'
      );
    }
    this.defaultModel = model;
  }

  /**
   * Get the current default model
   */
  getDefaultModel(): string {
    return this.defaultModel;
  }
}
